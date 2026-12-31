import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../logger.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import {
  countOut,
  leftAtTheGateWords,
  platformRowsOfTheTables,
  rowsAskedAbout,
  type OrgsAtTheGate,
  type RunCountingTables,
  type TableAtTheGate,
} from './platformRowsAtTheGate.js';

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
  type: 'string',
  ...more,
});

const FIELDS: Record<string, string[]> = {
  EmailMessage: ['FromAddress', 'ToAddress', 'CcAddress', 'BccAddress'],
  EmailMessageRelation: ['EmailMessageId', 'RelationId', 'RelationType', 'RelationAddress'],
};

const table = (
  objectApiName: string,
  rows: number,
  more: Partial<TableAtTheGate> = {},
): TableAtTheGate => ({ objectApiName, counted: { rows }, ...more });

/**
 * What a gate counts of `objects` once the source answered `answers`, each by
 * a part of the statement it answers, and the statements it was asked.
 */
async function counted(
  objects: TableAtTheGate[],
  answers: ReadonlyArray<readonly [asked: string, rows: number | Error]>,
  {
    config = {},
    readInPart = [],
    ...run
  }: Partial<Omit<RunCountingTables, 'config'>> & {
    config?: Partial<RunCountingTables['config']>;
    readInPart?: string[];
  } = {},
) {
  const asked: string[] = [];
  const orgs: OrgsAtTheGate = {
    describeFields: async (_org, name) => (FIELDS[name] ?? []).map((each) => field(each)),
    countRecords: async (org, soql) => {
      expect(org).toBe('src');
      asked.push(soql);
      const [, rows] = answers.find(([part]) => soql.includes(part)) ?? ['', 0];
      if (rows instanceof Error) throw rows;
      return rows;
    },
  };
  const requests = await platformRowsOfTheTables(
    objects,
    new Set(readInPart),
    {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      ...run,
      config: { fieldExclusions: {}, fieldMappings: {}, ...config },
    },
    orgs,
  );
  return { objects, asked, requests };
}

describe('the rows a clone leaves to the platform, at its gate', () => {
  afterEach(() => vi.restoreAllMocks());

  it('are, of tables counted before they are read, those the platform writes itself', async () => {
    const { objects, asked, requests } = await counted(
      [table('Case', 9), table('FeedItem', 12), table('TaskRelation', 5)],
      [
        ["Type = 'TrackedChange'", 7],
        ['IsWhat = true', 3],
      ],
    );

    expect(objects).toEqual([
      table('Case', 9),
      table('FeedItem', 5, { leftOut: { leftToThePlatform: [{ rows: 7 }] } }),
      table('TaskRelation', 2, { leftOut: { leftToThePlatform: [{ rows: 3 }] } }),
    ]);
    expect(asked).toEqual([
      "SELECT COUNT() FROM FeedItem WHERE Type = 'TrackedChange'",
      'SELECT COUNT() FROM TaskRelation WHERE IsWhat = true',
    ]);
    expect(requests).toBe(2);
  });

  it('are, with the tracked changes, the comments on them, where the run copies both', async () => {
    const answers = [
      ["Type = 'TrackedChange')", 2],
      ["Type = 'TrackedChange'", 7],
    ] as const;
    const { objects, asked } = await counted(
      [table('FeedItem', 12), table('FeedComment', 5)],
      answers,
    );
    const alone = await counted([table('FeedComment', 5)], answers);

    expect(objects[1]).toEqual(
      table('FeedComment', 3, {
        leftOut: { leftToThePlatform: [{ rows: 2, through: 'FeedItemId' }] },
      }),
    );
    expect(asked[1]).toBe(
      'SELECT COUNT() FROM FeedComment WHERE ' +
        "FeedItemId IN (SELECT Id FROM FeedItem WHERE Type = 'TrackedChange')",
    );
    expect(alone.objects).toEqual([table('FeedComment', 5)]);
    expect(alone.requests).toBe(0);
  });

  it('are counted as the run reads the table: under its filter, and past the record a run before it stopped at', async () => {
    const lastId = '0D5000000000001AAA';
    const { asked } = await counted([table('FeedItem', 12)], [], {
      config: {
        objectSoqlFilters: { FeedItem: "CreatedDate = TODAY OR Type = 'TextPost'" },
        stream: { resumeAfter: new Map([['FeedItem', { lastId }]]) },
      },
    });

    expect(asked).toEqual([
      "SELECT COUNT() FROM FeedItem WHERE (CreatedDate = TODAY OR Type = 'TextPost') AND " +
        `Id > '${lastId}' AND Type = 'TrackedChange'`,
    ]);
  });

  it('are, of a sample, counted among the ids of its plan, in lists the source takes', async () => {
    const ids = new Set(
      Array.from({ length: 401 }, (_, n) => `0D5${String(n).padStart(12, '0')}AAA`),
    );
    const { objects, asked, requests } = await counted(
      [table('FeedItem', 401)],
      [["Type = 'TrackedChange'", 2]],
      { sample: { drawn: new Set(['FeedItem']), ids: new Map([['FeedItem', ids]]) } },
    );

    expect(requests).toBe(2);
    expect(asked.map((soql) => soql.match(/0D5/g)?.length)).toEqual([400, 1]);
    expect(objects[0].counted.rows).toBe(397);
  });

  it('are none of an object the run reads part of, whose rows are not known yet, and are asked of none left', async () => {
    const { objects, requests } = await counted(
      [table('FeedItem', 12), table('EmailMessageRelation', 0)],
      [["Type = 'TrackedChange'", 7]],
      { readInPart: ['FeedItem'] },
    );

    expect(objects).toEqual([table('FeedItem', 12), table('EmailMessageRelation', 0)]);
    expect(requests).toBe(0);
  });

  it('are never more than the gate has left once it held some back, which may be the same', async () => {
    const held = { leftOut: { withoutParent: 4, outsideFilter: 1 } };
    const { objects } = await counted(
      [table('FeedItem', 12, held)],
      [["Type = 'TrackedChange'", 7]],
    );

    expect(objects).toEqual([
      table('FeedItem', 10, {
        leftOut: { withoutParent: 4, outsideFilter: 1, leftToThePlatform: [{ rows: 2 }] },
      }),
    ]);
  });

  it('stay counted when the source does not say how many, and the log says so', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { objects } = await counted(
      [table('FeedItem', 12)],
      [["Type = 'TrackedChange'", new Error('QUERY_TIMEOUT: too long')]],
    );

    expect(objects).toEqual([table('FeedItem', 12)]);
    expect(warn.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringContaining('the FeedItem records the platform writes itself could not be'),
    ]);
  });

  it('are, of the relations of emails, those of a list their email goes in without, apart, and those of people the run does not copy, counted in', async () => {
    const { objects, asked } = await counted(
      [table('Contact', 3), table('EmailMessage', 4), table('EmailMessageRelation', 20)],
      [
        ['RelationId = null', 9],
        ["RelationType IN ('CcAddress')", 4],
        ["RelationObjectType NOT IN ('Contact')", 2],
      ],
      { config: { fieldExclusions: { EmailMessage: ['CcAddress'] } } },
    );

    expect(objects[2]).toEqual(
      table('EmailMessageRelation', 7, {
        leftOut: { leftToThePlatform: [{ rows: 9 }, { rows: 4, untied: 'address' }] },
        mayBeByThePlatform: { rows: 2 },
      }),
    );
    expect(asked).toEqual([
      'SELECT COUNT() FROM EmailMessageRelation WHERE RelationId = null',
      "SELECT COUNT() FROM EmailMessageRelation WHERE RelationId != null AND RelationType IN ('CcAddress')",
      "SELECT COUNT() FROM EmailMessageRelation WHERE RelationId != null AND RelationObjectType NOT IN ('Contact') AND RelationType NOT IN ('CcAddress')",
    ]);
  });

  it('are every relation of an email, asked nothing of, when the run leaves out whom they are tied to', async () => {
    const { objects, requests } = await counted(
      [table('EmailMessage', 4), table('EmailMessageRelation', 20)],
      [],
      { config: { fieldExclusions: { EmailMessageRelation: ['RelationId'] } } },
    );

    expect(objects[1].counted.rows).toBe(0);
    expect(objects[1].leftOut).toEqual({ leftToThePlatform: [{ rows: 20 }] });
    expect(requests).toBe(0);
  });

  it('are said by what they are, and by what a relation of an email lacked to be tied', () => {
    const said = (objectApiName: string, rows: number, untied?: 'address' | 'target') =>
      leftAtTheGateWords({ objectApiName, rows, ...(untied ? { untied } : {}) });

    expect(said('FeedItem', 7)).toBe('7 tracked changes left out: the platform writes them itself');
    expect(said('EmailMessageRelation', 3)).toBe(
      "3 email relations left out: the platform writes them itself, from the email's addresses",
    );
    expect(
      leftAtTheGateWords({ objectApiName: 'FeedComment', rows: 2, through: 'FeedItemId' }),
    ).toBe('2 left out: FeedItemId names a tracked change, which the platform writes itself');
    expect(said('EmailMessageRelation', 2, 'target')).toContain('no match was found in the target');
    expect(said('EmailMessageRelation', 2, 'address')).toContain('does not hold their address');
  });

  it('are asked about with those the run writes, when it has them in hand', () => {
    const [sent, left] = [{ Id: 'a' }, { Id: 'b' }];

    expect(
      rowsAskedAbout({
        rows: [sent],
        leftOut: { leftToThePlatform: [{ rows: 1, untied: 'target', read: [left] }, { rows: 3 }] },
      }),
    ).toEqual([sent, left]);
    expect(rowsAskedAbout({ rows: [sent] })).toEqual([sent]);
  });
});

describe('the rows the platform writes with a record of the run', () => {
  it('are taken off what a gate counts and said beside those it told before, never past what is left', () => {
    const roles = table('OpportunityContactRole', 5, { leftOut: { byThePlatform: 1 } });

    countOut(roles, 0);
    expect(roles).toEqual(table('OpportunityContactRole', 5, { leftOut: { byThePlatform: 1 } }));
    countOut(roles, 2);
    expect(roles).toEqual(table('OpportunityContactRole', 3, { leftOut: { byThePlatform: 3 } }));
    countOut(roles, 9);
    expect(roles).toEqual(table('OpportunityContactRole', 0, { leftOut: { byThePlatform: 6 } }));
  });
});
