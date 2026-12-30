import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import {
  CALENDAR,
  CALENDAR_FIELDS,
  CalendarTarget,
  anEventThatInvites,
  everySeries,
  readCalendar,
  type CalendarRow,
} from '../../test/calendarOrg.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  ForgeWriteBoundary,
} from './ForgeExecutor.js';
import { isForgeRunGateError, leftOutLines, writePlanOf } from './ForgeRunGate.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The clone of a calendar. Run for real, the clone of an account with one
 * event that invited two users wrote three events of the same subject: the
 * copies in the calendars of the users went in as events of their own, beside
 * those the platform makes from the invitees.
 */

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 3,
    fieldCount: 4,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 3,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
  };
}

const edge = (sourceObject: string, targetObject: string, required = false): ForgeGraphEdge => ({
  sourceObject,
  targetObject,
  relationshipName: `${sourceObject}To${targetObject}`,
  type: 'lookup',
  ...(required ? { required: true } : {}),
});

const GRAPH: ForgeGraph = {
  nodes: [
    node('Account', 0),
    node('Contact', 1),
    node('Event', 2),
    node('Task', 2),
    node('EventRelation', 3),
  ],
  edges: [
    edge('Account', 'Contact'),
    edge('Account', 'Event'),
    edge('Account', 'Task'),
    edge('Contact', 'Event'),
    edge('Event', 'EventRelation', true),
    edge('Contact', 'EventRelation'),
  ],
  totalRecords: 9,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** The clone of `source`, its records given back to the users the target holds too. */
async function clone(
  source: Record<string, CalendarRow[]>,
  options: ExecuteOptions,
  graph: ForgeGraph = GRAPH,
) {
  const target = new CalendarTarget();
  const tables = { ...source, User: target.tables['User'] };
  const events: ForgeProgressEvent[] = [];
  const read = (org: string, soql: string): CalendarRow[] =>
    readCalendar(org === 'src' ? tables : target.tables, soql);
  const deps: ForgeExecutorDeps = {
    describeFields: async (_org, object) => CALENDAR_FIELDS[object] ?? [],
    queryRecords: async (org, soql) => read(org, soql),
    countRecords: async (org, soql) => read(org, soql).length,
    insertRecords: async (_org, object, rows) => target.insert(object, rows),
    updateRecords: async (_org, _object, rows) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    isObjectCreatable: async () => true,
    runningUser: async () => CALENDAR.owner,
  };
  const summary = await new ForgeExecutor(deps).execute(
    graph,
    'src',
    'tgt',
    (event) => events.push(event),
    { owners: 'same', ...options },
  );
  /** What the run last says of an object. */
  const lastOf = (object: string): string =>
    events.filter((event) => event.objectName === object).at(-1)?.message ?? '';
  return { summary, target, events, lastOf };
}

/** The graph of a clone that does not take the relations of its events. */
const WITHOUT_RELATIONS: ForgeGraph = {
  ...GRAPH,
  nodes: GRAPH.nodes.map((each) =>
    each.objectApiName === 'EventRelation' ? { ...each, included: false } : each,
  ),
};

/** The ways a clone goes: from a record, of whole tables, and page by page. */
const WAYS: Array<[string, ExecuteOptions]> = [
  ['of a record', { rootRecordId: CALENDAR.account, rootObjectApiName: 'Account' }],
  ['of whole tables, read whole', {}],
  ['of whole tables, read page by page', { stream: {} }],
  [
    'of the records of a query',
    { roots: { objectApiName: 'Account', ids: [CALENDAR.account], cap: 10 } },
  ],
];

const COPIES =
  "2 copies in invitees' calendars left out: the platform makes one for each user invited in the target";
const NOBODY_INVITED =
  "2 copies in invitees' calendars left out, and the run invites no user in the target: it ";
/** What the run says of the copies when it invites nobody, by why. */
const BECAUSE = {
  owners:
    'gives its records to the user it writes as. To invite them, clone with --owners same, and ' +
    '--owner-map for one the target lacks',
  relations: 'does not take EventRelation. To invite them, add EventRelation to its objects',
  ownersAndRelations:
    'does not take EventRelation, and gives its records to the user it writes as. To invite ' +
    'them, add EventRelation and clone with --owners same, and --owner-map for one the target ' +
    'lacks',
} as const;
const ONE_SERIES =
  '1 series left out: the platform would make its occurrences a second time, and each one read is ' +
  'written as an event of its own';

describe('ForgeExecutor, an event that invites users', () => {
  it.each(WAYS)('writes it once in a clone %s, and says the copies it leaves', async (_, way) => {
    const { summary, target, lastOf } = await clone(anEventThatInvites(), way);

    expect(target.sent['Event']).toHaveLength(1);
    expect(target.called('Event', 'Visit')).toHaveLength(1);
    // The platform made the copies again, one for each user invited.
    expect(target.copies().map((copy) => copy['OwnerId'])).toEqual([CALENDAR.ada, CALENDAR.ben]);
    expect(target.sent['EventRelation'].map((row) => row['RelationId'])).toEqual([
      expect.stringMatching(/^003T/),
      CALENDAR.ada,
      CALENDAR.ben,
    ]);
    expect(lastOf('Event')).toBe(`Completed Event: 1 succeeded, 0 failed, ${COPIES}`);
    expect(summary.failedCount).toBe(0);
  });

  it.each(WAYS)('says so in the dry run of a clone %s', async (_, way) => {
    const { summary, target, events } = await clone(anEventThatInvites(), { ...way, dryRun: true });

    expect(target.sent).toEqual({});
    expect(events.map(({ message }) => message).join('\n')).toContain(COPIES);
    // The account, the contacts, the event and its three relations.
    expect(summary.wouldInsertCount).toBe(7);
  });

  /** Under each choice of owners, with the relations and without: why nobody is invited, if so. */
  const CHOICES: Array<[string, ExecuteOptions, ForgeGraph, ForgeGraph, boolean]> = WAYS.flatMap(
    ([name, way], index) =>
      // Of a record or of a query, the records go to the user it writes as
      // unless asked otherwise. Whole tables carry ids as they are read.
      ([undefined, 'me', 'same'] as const).flatMap(
        (owners): Array<[string, ExecuteOptions, ForgeGraph, ForgeGraph, boolean]> => [
          [
            `${name}, owners ${owners ?? 'by default'}`,
            { ...way, owners },
            GRAPH,
            WITHOUT_RELATIONS,
            owners === 'same' || index === 1 || index === 2,
          ],
        ],
      ),
  );

  it.each(CHOICES)(
    'says the platform makes the copies when it does, and never otherwise: %s',
    async (_, way, whole, without, namesUsers) => {
      for (const graph of [whole, without]) {
        const { target, lastOf } = await clone(anEventThatInvites(), way, graph);
        const dry = await clone(anEventThatInvites(), { ...way, dryRun: true }, graph);

        const relations = graph === whole;
        const made = relations && namesUsers;
        const why = relations ? 'owners' : namesUsers ? 'relations' : 'ownersAndRelations';
        const said = made ? COPIES : NOBODY_INVITED + BECAUSE[why];
        expect(target.copies()).toHaveLength(made ? 2 : 0);
        expect(lastOf('Event')).toBe(`Completed Event: 1 succeeded, 0 failed, ${said}`);
        expect(dry.events.map(({ message }) => message).join('\n')).toContain(said);
      }
    },
  );

  it('says at the gate that nobody is invited, of whole tables without the relations', async () => {
    let shown: ForgeWriteBoundary | undefined;
    await clone(
      anEventThatInvites(),
      {
        stream: {},
        dryRun: true,
        beforeWrite: async (boundary) => {
          shown = boundary;
          return undefined;
        },
      },
      WITHOUT_RELATIONS,
    );

    const { leftOut } = writePlanOf(shown?.objects ?? []);
    expect(leftOut?.eventCopies).toEqual([
      { objectApiName: 'Event', rows: 2, invitesNobody: 'relations' },
    ]);
    expect(leftOutLines(leftOut)).toContain(
      '  not counted: Event, 2 record(s), copies of an event in the calendars of the users it ' +
        `invites, and the run invites no user in the target: it ${BECAUSE.relations}`,
    );
  });

  it('writes it once when the clone leaves the flag that tells a copy out of the rows', async () => {
    const { target } = await clone(anEventThatInvites(), {
      ...WAYS[0][1],
      fieldExclusions: { Event: ['IsChild', 'IsRecurrence'] },
    });

    expect(target.called('Event', 'Visit')).toHaveLength(1);
  });

  it('counts the copies out of what the gate shows, before a row is read', async () => {
    let shown: ForgeWriteBoundary | undefined;
    await clone(anEventThatInvites(), {
      stream: {},
      dryRun: true,
      beforeWrite: async (boundary) => {
        shown = boundary;
        return undefined;
      },
    });

    const plan = writePlanOf(shown?.objects ?? []);
    expect(plan.objects.find(({ objectApiName }) => objectApiName === 'Event')?.rows).toBe(1);
    expect(plan.leftOut?.eventCopies).toEqual([{ objectApiName: 'Event', rows: 2 }]);
    expect(leftOutLines(plan.leftOut)).toContain(
      '  not counted: Event, 2 record(s), copies of an event in the calendars of the users it ' +
        'invites: the platform makes one for each user invited in the target',
    );
  });
});

describe('ForgeExecutor, a series of events or of tasks', () => {
  it.each(WAYS)('writes each occurrence once in a clone %s', async (_, way) => {
    const { summary, target, lastOf } = await clone(everySeries(), way);

    const days = ['2026-03-02', '2026-03-03', '2026-03-04'];
    const datesOf = (rows: CalendarRow[], field: string): string[] =>
      rows.map((row) => String(row[field]).slice(0, 10));
    expect(datesOf(target.called('Event', 'Classic'), 'StartDateTime')).toEqual(days);
    expect(datesOf(target.called('Event', 'Lightning'), 'StartDateTime')).toEqual(days);
    expect(datesOf(target.called('Task', 'Call'), 'ActivityDate')).toEqual(days);
    // Each as it was: the first call is done, and the others are to make.
    expect(target.called('Task', 'Call').map((row) => row['Status'])).toEqual([
      'Completed',
      'Not Started',
      'Not Started',
    ]);
    expect(lastOf('Event')).toBe(`Completed Event: 6 succeeded, 0 failed, ${ONE_SERIES}`);
    expect(lastOf('Task')).toBe(
      `Completed Task: 3 succeeded, 0 failed, ${ONE_SERIES.replace('an event', 'a task')}`,
    );
    // The relation of the occurrence goes in; that of the series has no event to be on.
    expect(target.sent['EventRelation']).toHaveLength(1);
    expect(summary.failedCount).toBe(0);
  });

  it('counts the series, and what hangs from one, out of what the gate shows', async () => {
    let shown: ForgeWriteBoundary | undefined;
    await clone(everySeries(), {
      stream: {},
      dryRun: true,
      beforeWrite: async (boundary) => {
        shown = boundary;
        return undefined;
      },
    });

    const plan = writePlanOf(shown?.objects ?? []);
    expect(
      Object.fromEntries(plan.objects.map(({ objectApiName, rows }) => [objectApiName, rows])),
    ).toMatchObject({ Event: 6, Task: 3 });
    expect(plan.leftOut?.series).toEqual(
      expect.arrayContaining([
        { objectApiName: 'Event', rows: 1 },
        { objectApiName: 'Task', rows: 1 },
      ]),
    );
    expect(leftOutLines(plan.leftOut)).toContain(
      '  not counted: Task, 1 record(s), the row of a series: the platform would make its ' +
        'occurrences a second time, and the run writes each one it reads as a task of its own',
    );
  });
});

describe('ForgeExecutor, a clone started from a row of a calendar no run writes', () => {
  const COPY = '00U000000000010AAA';
  const OTHER_COPY = '00U000000000011AAA';
  const SERIES = '00U000000000100AAA';
  const OCCURRENCE = '00U000000000101AAA';
  /** A clone started from one event by its id, and from several a query chose. */
  const byRecord = (id: string): ExecuteOptions => ({
    rootRecordId: id,
    rootObjectApiName: 'Event',
  });
  const byQuery = (...ids: string[]): ExecuteOptions => ({
    roots: { objectApiName: 'Event', ids, query: { where: "Subject = 'Visit'" }, cap: 10 },
  });
  const byRecords = (...ids: string[]): ExecuteOptions => ({
    roots: { objectApiName: 'Event', ids, cap: 10 },
  });
  /** What a clone refused at its gate says and answers; nothing when it is not refused. */
  async function refusalOf(source: Record<string, CalendarRow[]>, options: ExecuteOptions) {
    const asked = vi.fn(async () => undefined);
    try {
      await clone(source, { ...options, beforeWrite: asked });
      return undefined;
    } catch (error: unknown) {
      if (!isForgeRunGateError(error)) throw error;
      return { message: error.message, stop: error.stop, asked };
    }
  }

  const FROM_COPIES: Array<[string, ExecuteOptions, string]> = [
    ['one, by its id', byRecord(COPY), "is a copy in an invitee's calendar"],
    ['one, by a query', byQuery(COPY), "is a copy in an invitee's calendar"],
    ['two, by a query', byQuery(COPY, OTHER_COPY), "are copies in invitees' calendars"],
    ['two, by their ids', byRecords(COPY, OTHER_COPY), "are copies in invitees' calendars"],
  ];

  it.each(FROM_COPIES)(
    'refuses a clone of copies alone before the write, and in the dry run: %s',
    async (_, options, what) => {
      for (const dryRun of [false, true]) {
        const refused = await refusalOf(anEventThatInvites(), { ...options, dryRun });

        expect(refused?.stop).toEqual({
          code: 'NO_ROOTS',
          roots: expect.objectContaining({ objectApiName: 'Event', notCloned: 'copy' }),
        });
        expect(refused?.message).toContain(what);
        expect(refused?.message).toMatch(
          /the rows? of the same subject and start with IsChild = false/,
        );
        expect(refused?.message).toContain('Nothing was written.');
        // The write was never asked.
        expect(refused?.asked).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ['by a query', byQuery(CALENDAR.event, COPY, OTHER_COPY)],
    ['by their ids', byRecords(CALENDAR.event, COPY, OTHER_COPY)],
  ])('writes the event, and names the copies it did not clone, %s', async (_, options) => {
    for (const dryRun of [false, true]) {
      const { summary, target } = await clone(anEventThatInvites(), { ...options, dryRun });

      expect(target.sent['Event'] ?? []).toHaveLength(dryRun ? 0 : 1);
      expect(summary.roots).toMatchObject({
        asked: 3,
        read: 3,
        written: 1,
        notCloned: [
          { id: COPY, why: 'copy' },
          { id: OTHER_COPY, why: 'copy' },
        ],
        // The target refused none, and the run set none aside.
        failed: [],
      });
      expect(summary.failedCount).toBe(0);
    }
  });

  it.each([
    ['by its id', byRecord(SERIES)],
    ['by a query', byQuery(SERIES)],
  ])('refuses a clone of the row of a series alone, %s', async (_, options) => {
    const refused = await refusalOf(everySeries(), options);

    expect(refused?.stop?.roots?.notCloned).toBe('series');
    expect(refused?.message).toContain('the rows whose RecurrenceActivityId names it');
  });

  it('writes the occurrence a query chose with its series, and names the series', async () => {
    const { summary, target } = await clone(everySeries(), byQuery(SERIES, OCCURRENCE));

    expect(target.called('Event', 'Classic')).toHaveLength(1);
    expect(summary.roots).toMatchObject({
      written: 1,
      notCloned: [{ id: SERIES, why: 'series' }],
      failed: [],
    });
  });
});
