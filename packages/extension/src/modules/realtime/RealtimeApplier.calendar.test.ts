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

/** An org that holds the events `rows`, its flags unread by a user when `hidden`. */
class CalendarOrg implements OrgReader {
  constructor(
    readonly rows: Row[],
    private readonly hidden = false,
  ) {}

  async query(soql: string): Promise<Row[]> {
    const read = /^SELECT (.+) FROM Event WHERE (\w+) IN \((.*)\)(?: LIMIT \d+)?$/.exec(soql);
    if (!read) throw new Error(`unexpected query: ${soql}`);
    const [, select, by, list] = read;
    if (this.hidden && select.includes('IsChild')) throw new Error('INVALID_FIELD: IsChild');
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
    return { fields: FIELDS };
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

const change = (recordId: string, changeType: string, values: Row): ChangeEvent => ({
  channel: '/data/EventChangeEvent',
  replayId: 10,
  objectApiName: 'Event',
  changeType,
  recordIds: [recordId],
  commitTimestamp: Date.parse('2026-12-27T10:00:00.000Z'),
  commitUser: '005000000000001AAA',
  transactionKey: 'txn',
  changeOrigin: '',
  changedFieldNames: Object.keys(values),
  values,
});

function session(input: { source: Row[]; target: Row[]; key?: 'Id' | 'Key__c'; hidden?: boolean }) {
  const written: Row[] = [];
  const deleted: string[] = [];
  const { key = 'Key__c' } = input;
  const plan: ApplyPlan = {
    objectApiName: 'Event',
    keyField: key,
    keySource: key,
    fieldMappings: [],
    addOnFields: [],
    transformRules: [],
    applyDeletes: true,
  };
  const applier = new RealtimeApplier(plan, {
    source: new CalendarOrg(input.source, input.hidden),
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
      hidden: true,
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

  it('deletes the target’s own copy of an invite taken back, found by its Id', async () => {
    const { applier, deleted } = session({ source: [], target: [row(COPY)], key: 'Id' });

    const { results } = await applier.apply([change(COPY, 'DELETE', {})]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(deleted).toEqual([COPY]);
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
