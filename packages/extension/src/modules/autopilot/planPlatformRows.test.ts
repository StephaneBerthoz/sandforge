import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiName } from '@sandforge/shared';
import { logger } from '../../logger.js';
import { EMAIL_ORG_ROWS, emailOrg } from '../../test/emailOrg.js';
import { fitConnection, lookupField } from '../../test/fitOrg.js';
import {
  leftToThePlatformByObject,
  leftToThePlatformLines,
  leftToThePlatformOf,
  rowsIn,
  rowsLeftOutOfThePlan,
  rowsNotWritten,
} from './planPlatformRows.js';
import type { FieldDescribeResult, SchemaScanResult } from './SchemaScanner.js';

const RELATION = 'EmailMessageRelation';

/** The rows of a table no run writes, by the condition that tells them, of its first rows up. */
const LEFT: Readonly<Record<string, ReadonlyArray<readonly [condition: string, rows: number]>>> = {
  FeedItem: [
    [`Type = 'TrackedChange'`, 4],
    [`Parent.Type = 'User'`, 3],
  ],
  FeedComment: [
    [`FeedItemId IN (SELECT Id FROM FeedItem WHERE Type = 'TrackedChange')`, 2],
    [`Parent.Type = 'User'`, 1],
  ],
  Event: [
    ['IsChild = true', 2],
    ['IsRecurrence = true', 1],
  ],
  EventRelation: [
    ['IsWhat = true', 3],
    ['Event.IsRecurrence = true', 1],
    [`Relation.Type = 'User'`, 2],
  ],
  Task: [['IsRecurrence = true', 1]],
  TaskRelation: [
    ['IsWhat = true', 3],
    ['Task.IsRecurrence = true', 1],
  ],
};

/**
 * A source that counts them, the last condition of a statement telling which;
 * `answer` says otherwise of one, or throws.
 */
function sourceOf(answer: (soql: string) => number | undefined = () => undefined) {
  const queries: string[] = [];
  return {
    queries,
    query: async (soql: string) => {
      queries.push(soql);
      const [, name] = /FROM (\w+)/.exec(soql) ?? [];
      const said = LEFT[name]?.find(([condition]) => soql.endsWith(`(${condition})`));
      return { records: [], done: true, totalSize: answer(soql) ?? said?.[1] ?? 0 };
    },
  };
}

/** The lookups at a user of the objects that have one they may not leave empty, and a comment's path to it. */
const LOOKUPS: Readonly<Record<string, FieldDescribeResult[]>> = {
  FeedItem: [lookupField('ParentId', ['Account', 'User'], true)],
  FeedComment: [lookupField('ParentId', ['Account', 'User'])],
  EventRelation: [lookupField('RelationId', ['Contact', 'User'])],
};

const describesOf = (names: readonly string[]) =>
  new Map(
    names.map((name) => [name, { fields: LOOKUPS[name] ?? [] }]),
  ) as unknown as SchemaScanResult['objectDescribes'];

/** What the run of a plan of `counts` leaves out, its source answering as `sourceOf` does. */
function leftOutOf(
  counts: Record<string, number>,
  source: Parameters<typeof rowsLeftOutOfThePlan>[0]['source'],
  scan: Partial<SchemaScanResult> = {},
) {
  const objects = Object.keys(counts) as ApiName[];
  return rowsLeftOutOfThePlan(
    { source, targetFields: async () => [] },
    {
      plan: { waves: [{ order: 0, objects, dependsOn: [] }] },
      scan: {
        objectDescribes: describesOf(objects),
        recordCounts: new Map(Object.entries(counts)) as Map<ApiName, number>,
        parentIds: new Map(),
        personAccounts: new Map(),
        scope: {},
        ...scan,
      } as unknown as SchemaScanResult,
      rules: [],
    },
  );
}

const byReason = ({ ofThePlatform }: Awaited<ReturnType<typeof rowsLeftOutOfThePlan>>) =>
  ofThePlatform.map(({ objectApiName, count, why }) => [
    objectApiName,
    count,
    why.through ? `${why.through}: ${why.rows.noun}` : why.rows.noun,
  ]);

const idsOf = (count: number): string[] =>
  Array.from({ length: count }, (_, n) => `0D5${String(n + 1).padStart(15, '0')}`);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('rowsLeftOutOfThePlan', () => {
  it('counts, of every object, the rows its run leaves to the platform, a request a reason', async () => {
    const source = sourceOf();

    const leftOut = await leftOutOf(
      {
        Account: 9,
        FeedItem: 9,
        FeedComment: 9,
        Event: 9,
        EventRelation: 9,
        Task: 9,
        TaskRelation: 9,
      },
      source,
    );

    expect(byReason(leftOut)).toEqual([
      ['FeedItem', 4, 'tracked change'],
      ['FeedItem', 3, 'ParentId: user'],
      ['FeedComment', 2, 'FeedItemId: tracked change'],
      ['FeedComment', 1, 'FeedItemId.ParentId: user'],
      ['Event', 2, "copy in an invitee's calendar"],
      ['Event', 1, 'series'],
      ['EventRelation', 3, 'what relation'],
      ['EventRelation', 1, 'EventId: series'],
      ['EventRelation', 2, 'RelationId: user'],
      ['Task', 1, 'series'],
      ['TaskRelation', 3, 'what relation'],
      ['TaskRelation', 1, 'TaskId: series'],
    ]);
    expect(leftOut).toMatchObject({ platformRequests: 12, requests: 0, count: 0 });
    // Each of those the reasons before it left: no row is counted out twice.
    expect(source.queries.filter((soql) => soql.includes('FROM EventRelation'))).toEqual([
      'SELECT COUNT() FROM EventRelation WHERE (IsWhat = true)',
      'SELECT COUNT() FROM EventRelation WHERE (IsWhat != true) AND (Event.IsRecurrence = true)',
      'SELECT COUNT() FROM EventRelation WHERE (IsWhat != true) AND (Event.IsRecurrence = false) ' +
        `AND (Relation.Type = 'User')`,
    ]);
  });

  it('counts out what hangs from an object only where the plan copies that one', async () => {
    const source = sourceOf();

    const leftOut = await leftOutOf({ FeedComment: 9, TaskRelation: 9, Task: 0 }, source);

    expect(byReason(leftOut)).toEqual([['TaskRelation', 3, 'what relation']]);
    expect(source.queries).toEqual(['SELECT COUNT() FROM TaskRelation WHERE (IsWhat = true)']);
  });

  it('counts out a record that names a user where the source requires the lookup and the plan may fill it, and no other', async () => {
    const source = sourceOf(() => 1);
    const owned = [
      lookupField('OwnerId', ['Account', 'User'], true),
      lookupField('Approver__c', ['Account', 'User']),
      lookupField('Agent__c', ['User'], true),
    ];
    const objectDescribes = new Map([
      ['Account', { fields: [] }],
      ['Visit__c', { fields: owned }],
    ]) as unknown as SchemaScanResult['objectDescribes'];

    // An owner is the target's to give, an optional lookup goes in empty, and a
    // field that names users alone is said with what the target requires.
    const counts = { Account: 1, Visit__c: 3 };
    expect((await leftOutOf(counts, source, { objectDescribes })).ofThePlatform).toEqual([]);
    expect(source.queries).toEqual([]);

    owned.push(lookupField('Guest__c', ['Account', 'User'], true));
    expect(byReason(await leftOutOf(counts, source, { objectDescribes }))).toEqual([
      ['Visit__c', 1, 'Guest__c: user'],
    ]);
  });

  it('counts, of an object read by id, those of its ids alone, and asks for none where its table holds none', async () => {
    const ids = idsOf(201);
    const parentIds = new Map([['FeedItem', ids]]) as Map<ApiName, string[]>;
    const source = sourceOf((soql) =>
      soql.includes('Id IN (') ? (soql.includes(ids[200]) ? 1 : 2) : undefined,
    );

    const leftOut = await leftOutOf({ FeedItem: 201 }, source, { parentIds });

    expect(byReason(leftOut)).toEqual([['FeedItem', 3, 'tracked change']]);
    expect(leftOut.platformRequests).toBe(3);
    expect(source.queries[2]).toBe(
      `SELECT COUNT() FROM FeedItem WHERE (Id IN ('${ids[200]}')) AND (Type = 'TrackedChange')`,
    );

    const none = sourceOf(() => 0);
    expect((await leftOutOf({ FeedItem: 201 }, none, { parentIds })).ofThePlatform).toEqual([]);
    expect(none.queries).toHaveLength(1);
  });

  it('counts, of a table cut to its first records, those up to the last the run copies', async () => {
    const ids = idsOf(3);
    const queries: string[] = [];
    const source = {
      query: async (soql: string) => {
        queries.push(soql);
        if (!soql.startsWith('SELECT COUNT()')) {
          return { records: ids.map((Id) => ({ Id })), done: true };
        }
        return { records: [], done: true, totalSize: soql.includes('Id <=') ? 1 : 4 };
      },
    };

    const leftOut = await leftOutOf({ FeedItem: 3 }, source, {
      scope: { cutShort: [{ objectApiName: 'FeedItem', copied: 3, total: 90 }] },
    } as unknown as Partial<SchemaScanResult>);

    expect(byReason(leftOut)).toEqual([['FeedItem', 1, 'tracked change']]);
    expect(queries.at(-1)).toBe(
      `SELECT COUNT() FROM FeedItem WHERE (Id <= '${ids[2]}') AND (Type = 'TrackedChange')`,
    );
  });

  it('leaves among the records to write those the source will not count, and says so in the log', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const source = sourceOf((soql) => {
      if (soql.endsWith('(IsWhat = true)')) throw new Error('QUERY_TIMEOUT');
      return undefined;
    });

    const leftOut = await leftOutOf({ Task: 9, TaskRelation: 9 }, source);

    expect(byReason(leftOut)).toEqual([
      ['Task', 1, 'series'],
      ['TaskRelation', 1, 'TaskId: series'],
    ]);
    // The rows of the reason refused are not told apart from the others.
    expect(source.queries.at(-1)).toBe(
      'SELECT COUNT() FROM TaskRelation WHERE (Task.IsRecurrence = true)',
    );
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ objectApiName: 'TaskRelation', error: 'QUERY_TIMEOUT' }),
    );
  });

  it('counts out no more of an object than its plan copies, whatever was added since its scan', async () => {
    const source = sourceOf();

    const leftOut = await leftOutOf({ Event: 2 }, source);

    expect(byReason(leftOut)).toEqual([['Event', 2, "copy in an invitee's calendar"]]);
    expect(rowsNotWritten(leftOut)).toEqual(new Map([['Event', 2]]));
  });

  describe('of the relations of emails', () => {
    const counts = { Contact: 1, EmailMessage: 2, [RELATION]: 5 };
    const org = emailOrg(EMAIL_ORG_ROWS);
    const describes = (hidden?: string) =>
      new Map(
        Object.keys(counts).map((name) => [
          name,
          {
            fields: (org.objects.get(name)?.fields ?? []).filter((field) => field.name !== hidden),
          },
        ]),
      ) as unknown as SchemaScanResult['objectDescribes'];

    it('counts those by address alone, beside those it ties to nobody', async () => {
      const { conn, calls } = fitConnection(emailOrg(EMAIL_ORG_ROWS));

      const leftOut = await leftOutOf(counts, conn, { objectDescribes: describes() });

      expect(byReason(leftOut)).toEqual([[RELATION, 2, 'email relation']]);
      expect(calls.queries).toEqual([`SELECT COUNT() FROM ${RELATION} WHERE (RelationId = null)`]);
    });

    it('counts those of the rows a fit kept without asking for them', async () => {
      const { conn, calls } = fitConnection(emailOrg(EMAIL_ORG_ROWS));

      const leftOut = await leftOutOf({ ...counts, [RELATION]: 3 }, conn, {
        objectDescribes: describes(),
        emailRelationsKept: EMAIL_ORG_ROWS[RELATION].slice(0, 3),
      });

      expect(byReason(leftOut)).toEqual([[RELATION, 1, 'email relation']]);
      expect(calls.queries).toEqual([]);
    });

    it('counts them all where the source hides whom each names, as its run leaves them all', async () => {
      const { conn, calls } = fitConnection(emailOrg(EMAIL_ORG_ROWS));

      const leftOut = await leftOutOf(counts, conn, { objectDescribes: describes('RelationId') });

      expect(byReason(leftOut)).toEqual([[RELATION, 5, 'email relation']]);
      expect(calls.queries).toEqual([]);
    });

    it('says no more of them that may be tied to nobody than are to be written', async () => {
      const { conn } = fitConnection(emailOrg(EMAIL_ORG_ROWS));
      const refusing = {
        ...conn,
        query: async (soql: string) => {
          if (/^SELECT Id, RelationId/.test(soql)) throw new Error('QUERY_TIMEOUT');
          return conn.query(soql);
        },
      };
      const withoutContacts = { EmailMessage: 2, [RELATION]: 5 };

      const leftOut = await leftOutOf(withoutContacts, refusing, { objectDescribes: describes() });

      expect(leftOut.mayBeUntied).toBe(3);
      expect(rowsIn(rowsNotWritten(leftOut))).toBe(2);
    });
  });
});

describe('what a plan says of them', () => {
  const series = { noun: 'series', plural: 'series', repeats: 'an event of its own' };
  const leftOut = {
    count: 1,
    tiedToNobody: new Set(['0CZ000000000001AAA']),
    ofThePlatform: [
      { objectApiName: RELATION, why: { rows: { noun: 'email relation' } }, count: 3 },
      { objectApiName: 'Event', why: { rows: { noun: 'copy' } }, count: 2 },
      { objectApiName: 'Event', why: { rows: series }, count: 1 },
    ],
  };

  it('adds up, per object, all that its run does not write', () => {
    const notWritten = rowsNotWritten(leftOut);

    expect([...notWritten]).toEqual([
      [RELATION, 5],
      ['Event', 3],
    ]);
    expect(rowsIn(notWritten)).toBe(8);
    expect(rowsNotWritten({ count: 0, tiedToNobody: new Set(), ofThePlatform: [] }).size).toBe(0);
  });

  it('gives the panel as many of each object, and the command line a line a reason', () => {
    expect(leftToThePlatformByObject(leftOut)).toEqual([
      { objectApiName: RELATION, rows: 3 },
      { objectApiName: 'Event', rows: 3 },
    ]);
    expect(leftToThePlatformLines(leftOut)[0]).toBe(
      `  not counted: ${RELATION}, 3 email relations left out: the platform writes them itself`,
    );
    expect(leftToThePlatformLines(leftOut)).toHaveLength(3);
    expect(leftToThePlatformOf(leftOut)?.map(({ rows }) => rows)).toEqual([3, 2, 1]);
    expect(leftToThePlatformOf({ ofThePlatform: [] })).toBeUndefined();
  });
});
