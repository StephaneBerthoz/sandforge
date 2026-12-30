import { describe, it, expect } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { OwnWriteLedger, RealtimeApplier, type ApplyPlan, type OrgReader } from './RealtimeApplier';
import type { ChangeEvent } from './changeEvent';
import type { OperationOutcome } from '../sync/DataSync';

/*
 * The changes of a calendar. The source publishes a change of an event and one
 * of each copy it keeps in the calendars of the users the event invites; the
 * target makes its own copies from the event's relations.
 */

const EVENT = '00U000000000001AAA';
const COPY = '00U000000000002AAA';
const SERIES = '00U000000000003AAA';

const FIELDS = [
  { name: 'Id' },
  { name: 'Subject', createable: true, updateable: true },
  { name: 'Key__c', createable: true, updateable: true },
  { name: 'IsChild' },
  { name: 'IsRecurrence', createable: true },
  { name: 'Recurrence2PatternText', createable: true },
  { name: 'LastModifiedDate' },
].map((field) => ({ type: 'string', createable: false, updateable: false, ...field }));

type Row = Record<string, unknown>;

/** An org that holds the events `rows`, whose user does not see the fields `hidden`. */
class CalendarOrg implements OrgReader {
  /** How many of its next reads of the flags it refuses. */
  refusals = 0;

  constructor(
    readonly rows: Row[],
    private readonly hidden: readonly string[] = [],
  ) {}

  async query(soql: string): Promise<Row[]> {
    const read = /^SELECT (.+) FROM (?:Event|Task) WHERE (\w+) IN \((.*)\)(?: LIMIT \d+)?$/.exec(
      soql,
    );
    if (!read) throw new Error(`unexpected query: ${soql}`);
    const [, select, by, list] = read;
    const unseen = this.hidden.find((name) => select.split(', ').includes(name));
    if (unseen) throw new Error(`INVALID_FIELD: ${unseen}`);
    if (this.refusals > 0 && select.includes('IsRecurrence')) {
      this.refusals -= 1;
      throw new Error('UNABLE_TO_LOCK_ROW: try again');
    }
    const values = list.split(', ').map((value) => value.replace(/^'|'$/g, ''));
    return this.rows
      .filter((row) => values.includes(String(row[by])))
      .map((row) =>
        select === 'FIELDS(ALL)'
          ? { ...row }
          : Object.fromEntries(select.split(', ').map((name) => [name, row[name] ?? null])),
      );
  }

  async describe() {
    return { fields: FIELDS.filter(({ name }) => !this.hidden.includes(name)) };
  }
}

const row = (Id: string, more: Row = {}): Row => ({
  Id,
  Subject: 'Visit',
  Key__c: 'V-1',
  IsChild: Id === COPY,
  IsRecurrence: Id === SERIES,
  LastModifiedDate: '2026-12-27T09:00:00.000+0000',
  ...more,
});

const change = (
  recordId: string,
  changeType: string,
  values: Row,
  objectApiName = 'Event',
): ChangeEvent => ({
  channel: `/data/${objectApiName}ChangeEvent`,
  replayId: 10,
  objectApiName,
  changeType,
  recordIds: [recordId],
  commitTimestamp: Date.parse('2026-12-27T10:00:00.000Z'),
  commitUser: '005000000000001AAA',
  transactionKey: 'txn',
  changeOrigin: '',
  changedFieldNames: Object.keys(values),
  values,
});

function session(input: {
  source: Row[];
  target: Row[];
  key?: 'Id' | 'Key__c';
  hidden?: readonly string[];
  refusals?: number;
  object?: 'Event' | 'Task';
}) {
  const written: Row[] = [];
  const deleted: string[] = [];
  const { key = 'Key__c' } = input;
  const plan: ApplyPlan = {
    objectApiName: input.object ?? 'Event',
    keyField: key,
    keySource: key,
    fieldMappings: [],
    addOnFields: [],
    transformRules: [],
    applyDeletes: true,
  };
  const source = new CalendarOrg(input.source, input.hidden);
  source.refusals = input.refusals ?? 0;
  const applier = new RealtimeApplier(plan, {
    source,
    target: new CalendarOrg(input.target),
    write: async (config: SyncObjectConfig, records: Row[]) => {
      if (config.operation === 'delete') deleted.push(...records.map(({ Id }) => String(Id)));
      else written.push(...records);
      return {
        outcomes: records.map(({ Id }): OperationOutcome => ({
          id: String(Id ?? EVENT),
          success: true,
          errors: [],
        })),
        notes: [],
      };
    },
    conflictStrategy: 'source_wins',
    ownWrites: new OwnWriteLedger(),
  });
  return { applier, written, deleted };
}

describe('RealtimeApplier — the copies of an event in the calendars of its invitees', () => {
  it('writes an event made in the source once, where each copy was written as an event of its own', async () => {
    const { applier, written } = session({ source: [row(EVENT), row(COPY)], target: [] });

    const { results } = await applier.apply([
      change(EVENT, 'CREATE', row(EVENT)),
      change(COPY, 'CREATE', row(COPY)),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }, { outcome: 'event-copy' }]);
    expect(written).toEqual([expect.objectContaining({ Subject: 'Visit', Key__c: 'V-1' })]);
  });

  it('reads in the source whether an update that does not say it is of a copy', async () => {
    const { applier, written } = session({
      source: [row(COPY, { Subject: 'Moved' })],
      target: [row(EVENT)],
    });

    const { results } = await applier.apply([change(COPY, 'UPDATE', { Subject: 'Moved' })]);

    expect(results).toEqual([{ outcome: 'event-copy' }]);
    expect(written).toEqual([]);
  });

  it('knows a copy by the target’s own record where the source does not say', async () => {
    const { applier, written } = session({
      source: [row(COPY)],
      target: [row(COPY)],
      key: 'Id',
      hidden: ['IsChild'],
    });

    const { results } = await applier.apply([change(COPY, 'UPDATE', { Subject: 'Moved' })]);

    expect(results).toEqual([{ outcome: 'event-copy' }]);
    expect(written).toEqual([]);
  });

  it('keeps the event when an invite is taken back, its copy deleted with the key they share', async () => {
    const { applier, deleted } = session({ source: [row(COPY)], target: [row(EVENT)] });

    const { results } = await applier.apply([change(COPY, 'DELETE', {})]);

    expect(results).toEqual([{ outcome: 'event-copy' }]);
    expect(deleted).toEqual([]);
  });

  it('keeps the event where the source hides what tells a series, and shows what tells a copy', async () => {
    const { applier, deleted } = session({
      source: [row(COPY)],
      target: [row(EVENT)],
      hidden: ['IsRecurrence'],
    });

    const { results } = await applier.apply([change(COPY, 'DELETE', {})]);

    expect(results).toEqual([{ outcome: 'event-copy' }]);
    expect(deleted).toEqual([]);
  });

  it('deletes nothing when the source refuses to say what the record was, and says why', async () => {
    const { applier, deleted } = session({
      source: [row(COPY)],
      target: [row(EVENT)],
      refusals: 1,
    });

    const { results } = await applier.apply([change(COPY, 'DELETE', {})]);

    expect(results).toEqual([
      {
        outcome: 'failed',
        error:
          "The source did not say whether this is a copy of an event in an invitee's calendar, " +
          'which shares the key of its event: nothing was written or deleted in the target. ' +
          'UNABLE_TO_LOCK_ROW: try again',
      },
    ]);
    expect(deleted).toEqual([]);

    // Refused once: the next deletion is told, and the event itself goes.
    const next = await applier.apply([change(COPY, 'DELETE', {})]);
    expect(next.results).toEqual([{ outcome: 'event-copy' }]);
  });

  it('writes no event of a copy it cannot tell, where the source hides the flag or refuses it', async () => {
    const made = { Subject: 'Visit', Key__c: 'V-1' };
    for (const how of [{ hidden: ['IsChild'] }, { refusals: 1 }]) {
      const { applier, written } = session({ source: [row(COPY)], target: [], ...how });

      const { results } = await applier.apply([change(COPY, 'CREATE', made)]);

      expect(results).toMatchObject([{ outcome: 'failed' }]);
      expect(written).toEqual([]);
    }
  });

  it('names the field the source hides, which tells a copy', async () => {
    const { applier, deleted } = session({
      source: [row(COPY)],
      target: [row(EVENT)],
      hidden: ['IsChild'],
    });

    const { results } = await applier.apply([change(COPY, 'DELETE', {})]);

    expect(results).toEqual([
      {
        outcome: 'failed',
        error:
          'The user the source is read as does not see Event.IsChild, which tells a copy of an ' +
          "event in an invitee's calendar from the event, and a copy shares the key of its " +
          'event: nothing was written or deleted in the target. Give that user read access to it.',
      },
    ]);
    expect(deleted).toEqual([]);
  });

  it('writes the change of an event that says it is one, whatever the source refuses of the others', async () => {
    const { applier, written } = session({
      source: [row(EVENT), row(COPY)],
      target: [],
      refusals: 1,
    });

    const { results } = await applier.apply([
      change(EVENT, 'CREATE', row(EVENT)),
      change(COPY, 'CREATE', { Subject: 'Visit', Key__c: 'V-1' }),
    ]);

    expect(results).toMatchObject([{ outcome: 'applied' }, { outcome: 'failed' }]);
    expect(written).toHaveLength(1);
  });

  it('deletes the target’s own copy of an invite taken back, found by its Id', async () => {
    const { applier, deleted } = session({ source: [], target: [row(COPY)], key: 'Id' });

    const { results } = await applier.apply([change(COPY, 'DELETE', {})]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(deleted).toEqual([COPY]);
  });
});

describe('RealtimeApplier — a series of tasks', () => {
  it('creates no task it cannot tell from the row of a series, and still writes one the target holds', async () => {
    const task = '00T000000000001AAA';
    const other = '00T000000000002AAA';
    const { applier, written } = session({
      object: 'Task',
      source: [row(task), row(other)],
      target: [row(task)],
      refusals: 1,
    });

    const { results } = await applier.apply([
      change(task, 'UPDATE', { Subject: 'Called', Key__c: 'V-1' }, 'Task'),
      change(other, 'CREATE', { Subject: 'Call', Key__c: 'V-2' }, 'Task'),
    ]);

    expect(results).toEqual([
      { outcome: 'applied' },
      {
        outcome: 'failed',
        error:
          'The source did not say whether this is the row of a whole series, which makes its ' +
          'occurrences again: it was not created in the target. UNABLE_TO_LOCK_ROW: try again',
      },
    ]);
    expect(written.map(({ Subject }) => Subject)).toEqual(['Called']);
  });
});

describe('RealtimeApplier — a series of events', () => {
  it('writes each occurrence, and not the row that would make them all again', async () => {
    const { applier, written } = session({ source: [row(SERIES)], target: [] });

    const { results } = await applier.apply([
      change(SERIES, 'CREATE', row(SERIES)),
      change(EVENT, 'CREATE', row(EVENT, { Key__c: 'V-2' })),
    ]);

    expect(results).toEqual([{ outcome: 'series' }, { outcome: 'applied' }]);
    expect(written.map(({ Key__c }) => Key__c)).toEqual(['V-2']);
  });

  it('writes an event of a series made in Lightning Experience without the pattern', async () => {
    const event = row(EVENT, { Recurrence2PatternText: 'RRULE:FREQ=DAILY;COUNT=10' });
    const { applier, written } = session({ source: [event], target: [] });

    await applier.apply([change(EVENT, 'CREATE', event)]);

    expect(written).toHaveLength(1);
    expect(written[0]).not.toHaveProperty('Recurrence2PatternText');
  });
});
