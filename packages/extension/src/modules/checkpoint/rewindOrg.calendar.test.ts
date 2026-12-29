import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CHILDREN,
  FIELDS,
  RewindTestOrg,
  SINCE,
  STAMP_FIELDS,
  T0,
  account,
  baseRecords,
  clock,
  id,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  writable,
  type Taken,
} from '../../test/rewindTestOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A rewind over events that invite users, and over events and tasks that
 * repeat: the copies the org keeps in the invitees' calendars go, come back
 * and change with their event, and no series is made of its occurrences.
 */

const RELATION = 'EventRelation';
const event = (n: number): string => id('00U', n);
const task = (n: number): string => id('00T', n);
const relation = (n: number): string => id('0RE', n);
const ADA = '005000000000011AAA';
const BEN = '005000000000012AAA';
const PATTERN = 'RRULE:FREQ=DAILY;INTERVAL=1;COUNT=2';

type Row = Record<string, unknown>;
type Answers = Array<{ id?: string; success: boolean }>;
const RECREATE = { request: { acceptRecreate: true, acceptNoUndo: true } };

/** An org that makes the copies of an event with its relations, and the occurrences of a series, as Salesforce does. */
class CalendarRewindOrg extends RewindTestOrg {
  /** The copies of each event, by its id. */
  private readonly copies = new Map<string, string[]>();
  private minted = 100;

  constructor() {
    const series = [writable('IsRecurrence', 'boolean', { updateable: false })];
    super({
      fields: {
        ...FIELDS,
        Event: [
          ...STAMP_FIELDS,
          writable('Subject'),
          writable('WhatId', 'reference', { referenceTo: ['Account'] }),
          { name: 'IsChild', label: 'Is Child', type: 'boolean' },
          ...series,
          writable('Recurrence2PatternText', 'textarea', { updateable: false }),
        ],
        Task: [...STAMP_FIELDS, writable('Subject'), ...series],
        [RELATION]: [
          ...STAMP_FIELDS,
          writable('EventId', 'reference', { referenceTo: ['Event'], updateable: false }),
          writable('RelationId', 'reference', { referenceTo: ['User'], updateable: false }),
        ],
      },
      children: {
        ...CHILDREN,
        Event: [{ childSObject: RELATION, field: 'EventId', cascadeDelete: true }],
      },
    });
    for (const user of [ADA, BEN]) this.add('User', { Id: user, Name: 'Invited' });
  }

  /** Write an event, and its relation to each user of `invited` with the copy the org makes of it. */
  hold(eventId: string, values: Row, invited: readonly string[] = []): void {
    this.add('Event', { Id: eventId, IsChild: false, IsRecurrence: false, ...values });
    for (const user of invited) {
      this.add(RELATION, { Id: relation(++this.minted), EventId: eventId, RelationId: user });
      this.copyOf(eventId);
    }
  }

  copiesOf(eventId: string): readonly string[] {
    return this.copies.get(eventId) ?? [];
  }

  private copyOf(eventId: string): void {
    const [held] = this.all('Event').filter((row) => row.Id === eventId);
    const copy = event(++this.minted);
    this.add('Event', { ...held, Id: copy, IsChild: true });
    this.copies.set(eventId, [...this.copiesOf(eventId), copy]);
  }

  override async create(objectApiName: string, records: Row[]): Promise<unknown> {
    const answers = (await super.create(objectApiName, records)) as Answers;
    records.forEach((record, at) => {
      const made = answers[at].id;
      if (made === undefined) return;
      if (objectApiName === RELATION) this.copyOf(String(record.EventId));
      if (record.IsRecurrence !== true && record.Recurrence2PatternText === undefined) return;
      for (const n of [1, 2]) {
        this.add(objectApiName, {
          Id: (objectApiName === 'Task' ? task : event)(++this.minted),
          Subject: `${String(record.Subject)}, made ${n}`,
        });
      }
    });
    return answers;
  }

  override trash(objectApiName: string, recordId: string, by?: string): void {
    super.trash(objectApiName, recordId, by);
    if (objectApiName !== 'Event') return;
    for (const copy of this.copiesOf(recordId)) super.trash('Event', copy, by);
  }
}

const OBJECTS = ['Account', 'Event', 'Task', RELATION];
const withCalendar = (build: (org: CalendarRewindOrg) => void): Promise<Taken> =>
  taken(
    (org) => {
      baseRecords(org);
      build(org as CalendarRewindOrg);
    },
    new CalendarRewindOrg(),
    OBJECTS,
  );
const orgOf = (t: Taken): CalendarRewindOrg => t.org as CalendarRewindOrg;
const goneForGood = (t: Taken, objectApiName: string, recordId: string): void => {
  const along =
    objectApiName === 'Event'
      ? [
          ...orgOf(t).copiesOf(recordId),
          ...t.org
            .all(RELATION)
            .filter((row) => row.EventId === recordId)
            .map((row) => String(row.Id)),
        ]
      : [];
  t.org.trash(objectApiName, recordId);
  for (const each of [recordId, ...along]) t.org.purge(each);
};
const subjects = (t: Taken, objectApiName: string, copies = false): unknown[] =>
  t.org
    .all(objectApiName)
    .filter((row) => (row.IsChild === true) === copies)
    .map((row) => row.Subject)
    .sort();

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

describe('a rewind over an event that invites users', () => {
  const visit = (org: CalendarRewindOrg): void =>
    org.hold(event(1), { Subject: 'Visit', WhatId: account(1) }, [ADA, BEN]);

  it('counts an event written since once, and sends it alone to delete: its copies go with it', async () => {
    const t = await withCalendar(() => undefined);
    clock.now = SINCE;
    visit(orgOf(t));

    const diff = await previewed(t);
    const result = resultOf(await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }));

    expect(diff.objects.find((o) => o.objectApiName === 'Event')?.toDelete.createdSince).toBe(1);
    expect(result.status).toBe('success');
    const deleted = t.org.deletes.filter((call) => call.objectApiName === 'Event');
    expect(deleted.flatMap(({ ids }) => ids)).toEqual([event(1)]);
  });

  it('makes it again once, and lets the org make its copies with its relations', async () => {
    const t = await withCalendar(visit);
    clock.now = SINCE;
    goneForGood(t, 'Event', event(1));

    const diff = await previewed(t);
    const result = resultOf(await rewound(t, diff.previewId, RECREATE));

    expect(diff.objects.find((o) => o.objectApiName === 'Event')?.toRecreate).toBe(1);
    expect(result.recreated).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ objectApiName: 'Event', planned: 1, created: 1, refused: 0 }),
      ]),
    );
    expect(subjects(t, 'Event')).toEqual(['Visit']);
    expect(subjects(t, 'Event', true)).toEqual(['Visit', 'Visit']);
  });

  it('gives its subject back, and writes nothing to its copies', async () => {
    const t = await withCalendar(visit);
    clock.now = SINCE;
    for (const each of [event(1), ...orgOf(t).copiesOf(event(1))]) {
      t.org.edit('Event', each, { Subject: 'Moved' });
    }

    const diff = await previewed(t);
    const result = resultOf(await rewound(t, diff.previewId));

    expect(diff.objects.find((o) => o.objectApiName === 'Event')?.toGiveBack.records).toBe(1);
    expect(result.status).toBe('success');
    expect(subjects(t, 'Event')).toEqual(['Visit']);
  });
});

describe('a rewind over events and tasks that repeat', () => {
  it('makes each occurrence again and no series, which it says is gone for good', async () => {
    const t = await withCalendar((org) => {
      org.hold(event(1), { Subject: 'Series', IsRecurrence: true });
      org.hold(event(2), { Subject: 'Monday' });
      org.hold(event(3), { Subject: 'Lightning', Recurrence2PatternText: PATTERN });
      org.add('Task', { Id: task(1), Subject: 'Series', IsRecurrence: true });
      org.add('Task', { Id: task(2), Subject: 'Call', IsRecurrence: false });
    });
    clock.now = SINCE;
    for (const n of [1, 2, 3]) goneForGood(t, 'Event', event(n));
    for (const n of [1, 2]) goneForGood(t, 'Task', task(n));

    const diff = await previewed(t);
    await rewound(t, diff.previewId, RECREATE);

    expect(
      diff.objects.map(({ objectApiName, toRecreate, cannotUndo }) => [
        objectApiName,
        toRecreate ?? 0,
        cannotUndo,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['Event', 2, [{ reason: 'goneForGood', count: 1 }]],
        ['Task', 1, [{ reason: 'goneForGood', count: 1 }]],
      ]),
    );
    expect(subjects(t, 'Event')).toEqual(['Lightning', 'Monday']);
    expect(subjects(t, 'Task')).toEqual(['Call']);
  });
});
