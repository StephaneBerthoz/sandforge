import { describe, expect, it, vi } from 'vitest';
import type { ApiName, AutopilotGraph, ExecutionPlan } from '@sandforge/shared';
import { EMAIL_ORG_ROWS, emailOrg } from '../../test/emailOrg.js';
import { fitConnection } from '../../test/fitOrg.js';
import type { LargeOrg } from '../../test/largeOrg.js';
import {
  relationsLeftOut,
  relationsLeftOutLines,
  relationsNotWritten,
  relationsWithoutAddress,
  withoutRowsNotWritten,
  type PlanEmailRelations,
} from './planEmailRelations.js';

const RELATION = 'EmailMessageRelation';
const OBJECTS = ['Contact', 'EmailMessage', RELATION] as ApiName[];

/** What a run of the emails of the source into `target` leaves out. */
function countOf({
  target = emailOrg({}, ['ToAddress']),
  source = emailOrg(EMAIL_ORG_ROWS),
  objects = OBJECTS,
  parentIds = {},
  copied = EMAIL_ORG_ROWS[RELATION].length,
  cutShort,
  rules = [],
  kept,
}: {
  kept?: ReadonlyArray<Record<string, unknown>>;
  target?: LargeOrg;
  source?: LargeOrg;
  objects?: ApiName[];
  parentIds?: Record<string, string[]>;
  copied?: number;
  cutShort?: Array<{ objectApiName: ApiName; copied: number; total: number }>;
  rules?: PlanEmailRelations['rules'];
} = {}) {
  const read = fitConnection(source);
  const fieldsOf = (org: LargeOrg, name: string) => org.objects.get(name)?.fields ?? [];
  const counted = relationsWithoutAddress(
    { source: read.conn, targetFields: async (name) => fieldsOf(target, name) },
    {
      plan: { waves: [{ order: 0, objects, dependsOn: [] }] },
      scan: {
        objectDescribes: new Map(
          OBJECTS.map((name) => [name, { fields: fieldsOf(source, name) } as never]),
        ),
        recordCounts: new Map(
          objects.map((name) => [name, name === RELATION ? copied : EMAIL_ORG_ROWS[name].length]),
        ),
        parentIds: new Map(Object.entries(parentIds)) as Map<ApiName, string[]>,
        scope: { ...(cutShort ? { cutShort } : {}) } as never,
        ...(kept !== undefined ? { emailRelationsKept: kept } : {}),
      },
      rules,
    },
  );
  return { counted, read };
}

describe('relationsWithoutAddress', () => {
  it('counts, in one request, the relations of a list the target closes, those tied to nobody aside', async () => {
    const { counted, read } = countOf();

    // The fifth names nobody: Salesforce writes such a relation with its email.
    expect(await counted).toEqual({ count: 2, requests: 1, lists: ['ToAddress'] });
    expect(read.calls.queries).toEqual([
      `SELECT COUNT() FROM ${RELATION} WHERE (RelationId != null) AND (RelationType IN ('ToAddress'))`,
    ]);
  });

  it('counts those of a list the source hides from its user', async () => {
    const source = emailOrg(EMAIL_ORG_ROWS);
    const email = source.objects.get('EmailMessage');
    if (email) email.fields = email.fields.filter(({ name }) => name !== 'CcAddress');

    expect(await countOf({ source, target: emailOrg() }).counted).toEqual({
      count: 1,
      requests: 1,
      lists: ['CcAddress'],
    });
  });

  it('counts those of a list the anonymization empties', async () => {
    const rule = { objectApiName: 'EmailMessage', fieldApiName: 'CcAddress' } as const;

    expect(
      await countOf({ target: emailOrg(), rules: [{ ...rule, method: 'nullify' } as never] })
        .counted,
    ).toEqual({ count: 1, requests: 1, lists: ['CcAddress'] });
    // One another writes over goes in with an address, which the run gives the relation.
    expect(
      await countOf({ target: emailOrg(), rules: [{ ...rule, method: 'fake' } as never] }).counted,
    ).toEqual({ count: 0, requests: 0, lists: [] });
  });

  it('counts, of a table cut to its first records by Id, those the run copies', async () => {
    const { counted } = countOf({
      copied: 3,
      cutShort: [{ objectApiName: RELATION as ApiName, copied: 3, total: 5 }],
    });

    expect(await counted).toEqual({ count: 1, requests: 1, lists: ['ToAddress'] });
  });

  it('counts, of a fitted plan, those among the records it keeps', async () => {
    const kept = EMAIL_ORG_ROWS[RELATION].slice(2).map(({ Id }) => String(Id));
    const { counted } = countOf({ copied: kept.length, parentIds: { [RELATION]: kept } });

    expect(await counted).toEqual({ count: 1, requests: 1, lists: ['ToAddress'] });
  });

  it('takes what a fit counted of the rows it kept, asking the source nothing', async () => {
    const { counted, read } = countOf({ kept: EMAIL_ORG_ROWS[RELATION].slice(1, 4) });

    expect(await counted).toEqual({ count: 2, requests: 0, lists: ['ToAddress'] });
    expect(read.calls.queries).toEqual([]);
  });

  it.each([
    ['the target takes every list', { target: emailOrg() }],
    ['the plan copies no email', { objects: ['Contact', RELATION] as ApiName[] }],
    ['the plan copies no relation', { copied: 0 }],
  ])('asks the source nothing where %s', async (_why, of) => {
    const { counted, read } = countOf(of);

    expect(await counted).toEqual({ count: 0, requests: 0, lists: [] });
    expect(read.calls.queries).toEqual([]);
  });

  it('asks nothing where the source hides whom a relation names: Salesforce writes each', async () => {
    const source = emailOrg(EMAIL_ORG_ROWS);
    const relation = source.objects.get(RELATION);
    if (relation) relation.fields = relation.fields.filter(({ name }) => name !== 'RelationId');

    expect(await countOf({ source }).counted).toEqual({ count: 0, requests: 0, lists: [] });
  });

  it('takes none off the plan where the source refuses the count, and says why', async () => {
    const { counted, read } = countOf();
    read.conn.query = async () => {
      throw new Error('QUERY_TIMEOUT');
    };

    // The query is asked once the target has described the emails.
    expect(await counted).toEqual({
      count: 0,
      requests: 1,
      lists: ['ToAddress'],
      unread: 'QUERY_TIMEOUT',
    });
  });
});

describe('relationsLeftOut', () => {
  const LEE = '003000000000002AAA';
  const USERS = ['005000000000001AAA', '005000000000002AAA'];
  const of = (n: number, to: string, type = 'CcAddress') => ({
    Id: `0CZ00000000000${n}AAA`,
    EmailMessageId: '02s000000000001AAA',
    RelationId: to,
    RelationType: type,
    RelationAddress: 'lee@example.com',
    RelationObjectType: to.startsWith('005') ? 'User' : 'Contact',
  });
  /** Beside the five: a relation to a second contact, and three to two users, one of them of a closed list. */
  const ROWS = [
    ...EMAIL_ORG_ROWS[RELATION],
    of(6, LEE),
    of(7, USERS[0]),
    of(8, USERS[1]),
    of(9, USERS[1], 'ToAddress'),
  ];

  /** What a run of `objects` leaves out, into a target that holds the people of `held`. */
  function leftOut({
    objects = OBJECTS,
    parentIds = {},
    cutShort,
    held = [USERS[0]],
    closed = [],
    copied = ROWS.length,
    personAccounts = 0,
    kept,
    refused,
  }: {
    objects?: string[];
    parentIds?: Record<string, string[]>;
    cutShort?: Array<{ objectApiName: ApiName; copied: number; total: number }>;
    held?: string[];
    closed?: string[];
    copied?: number;
    personAccounts?: number;
    kept?: ReadonlyArray<Record<string, unknown>>;
    refused?: RegExp;
  } = {}) {
    const source = emailOrg({
      ...EMAIL_ORG_ROWS,
      Contact: [...EMAIL_ORG_ROWS['Contact'], { Id: LEE, Name: 'Lee' }],
      [RELATION]: ROWS,
    });
    const relation = source.objects.get(RELATION);
    if (relation) {
      relation.fields = relation.fields.flatMap((field) =>
        field.name === 'RelationId'
          ? [
              { ...field, referenceTo: ['Contact', 'Lead', 'User'] },
              { ...field, name: 'RelationObjectType', type: 'picklist', referenceTo: [] },
            ]
          : [field],
      );
    }
    const read = fitConnection(source);
    const answered = read.conn.query;
    read.conn.query = async (soql: string) => {
      if (refused?.test(soql)) throw new Error('QUERY_TIMEOUT');
      return answered(soql);
    };
    const asked: string[] = [];
    const counted = relationsLeftOut(
      {
        source: read.conn,
        targetFields: async (name) => emailOrg({}, closed).objects.get(name)?.fields ?? [],
        queryTarget: async (soql) => {
          asked.push(soql);
          return held.filter((id) => soql.includes(`'${id}'`)).map((Id) => ({ Id }));
        },
      },
      {
        plan: { waves: [{ order: 0, objects: objects as ApiName[], dependsOn: [] }] },
        scan: {
          objectDescribes: new Map(
            OBJECTS.map((name) => [
              name,
              { fields: source.objects.get(name)?.fields ?? [] } as never,
            ]),
          ),
          recordCounts: new Map(
            objects.map((name) => [
              name as ApiName,
              name === RELATION
                ? copied
                : (cutShort?.find(({ objectApiName }) => objectApiName === name)?.copied ?? 2),
            ]),
          ),
          personAccounts: new Map([['Account' as ApiName, personAccounts]]),
          parentIds: new Map(Object.entries(parentIds)) as Map<ApiName, string[]>,
          scope: { ...(cutShort ? { cutShort } : {}) } as never,
          ...(kept ? { emailRelationsKept: kept } : {}),
        },
        rules: [],
      },
    );
    return { counted, queries: read.calls.queries, asked };
  }

  it('finds, reading those of nobody the plan copies whole alone, the ones the target holds nobody for', async () => {
    const { counted, queries, asked } = leftOut();

    // Two of the second user, whom the target does not hold.
    expect(await counted).toEqual({
      count: 0,
      requests: 1,
      lists: [],
      tiedToNobody: new Set([ROWS[7].Id, ROWS[8].Id]),
    });
    expect(queries).toEqual([
      `SELECT Id, RelationId, RelationType FROM ${RELATION} WHERE (RelationId != null) AND ` +
        "(RelationObjectType NOT IN ('Contact')) ORDER BY Id",
    ]);
    expect(asked).toEqual([`SELECT Id FROM User WHERE Id IN ('${USERS[0]}', '${USERS[1]}')`]);
  });

  it('counts once one of a list its email goes in without, whoever it names', async () => {
    const left = await leftOut({ closed: ['ToAddress'] }).counted;

    expect(left).toMatchObject({ count: 3, tiedToNobody: new Set([ROWS[7].Id]) });
    expect(relationsNotWritten(left)).toBe(4);
  });

  it('finds those of a contact the plan does not copy: none of them, or not that one', async () => {
    const contacts = ROWS.filter(({ RelationId }) => String(RelationId).startsWith('003'));

    const none = await leftOut({ objects: ['EmailMessage', RELATION], held: USERS }).counted;
    expect(none.tiedToNobody).toEqual(new Set(contacts.map(({ Id }) => Id)));

    const kim = String(EMAIL_ORG_ROWS['Contact'][0]['Id']);
    const one = await leftOut({ parentIds: { Contact: [kim] }, held: USERS }).counted;
    expect(one.tiedToNobody).toEqual(new Set([ROWS[5].Id]));
    // Its first contact by Id alone is copied.
    const cut = await leftOut({
      cutShort: [{ objectApiName: 'Contact' as ApiName, copied: 1, total: 2 }],
      held: USERS,
    }).counted;
    expect(cut.tiedToNobody).toEqual(new Set([ROWS[5].Id]));
  });

  it('asks the source nothing of the rows a fit kept', async () => {
    const { counted, queries } = leftOut({ kept: ROWS.slice(6), copied: 3 });

    expect(await counted).toMatchObject({
      requests: 0,
      tiedToNobody: new Set([ROWS[7].Id, ROWS[8].Id]),
    });
    expect(queries).toEqual([]);
  });

  it('counts at most those of contacts a person account of the plan may bring', async () => {
    const objects = ['EmailMessage', RELATION];
    const left = await leftOut({ objects, held: USERS, personAccounts: 1 }).counted;

    expect(left).toMatchObject({ tiedToNobody: new Set(), mayBeUntied: 4 });
    expect(relationsNotWritten(left)).toBe(0);
  });

  it('counts all of them, and says how many may be left out, where the source refuses the read', async () => {
    const left = await leftOut({ refused: /RelationObjectType/ }).counted;

    expect(left).toMatchObject({ tiedToNobody: new Set(), mayBeUntied: ROWS.length });
  });

  it('asks neither org where the plan copies whole everybody a relation can name', async () => {
    const { counted, read } = countOf({ target: emailOrg() });
    await counted;
    const target = vi.fn(async () => []);

    const left = await relationsLeftOut(
      { source: read.conn, targetFields: async () => [], queryTarget: target },
      {
        plan: { waves: [{ order: 0, objects: OBJECTS, dependsOn: [] }] },
        scan: {
          objectDescribes: new Map(
            OBJECTS.map((name) => [
              name,
              { fields: emailOrg().objects.get(name)?.fields ?? [] } as never,
            ]),
          ),
          recordCounts: new Map(OBJECTS.map((name) => [name, 5])),
          personAccounts: new Map(),
          parentIds: new Map(),
          scope: {} as never,
        },
        rules: [],
      },
    );

    expect(left).toEqual({ count: 0, requests: 0, lists: [], tiedToNobody: new Set() });
    expect([read.calls.queries, target.mock.calls]).toEqual([[], []]);
  });
});

describe('withoutRowsNotWritten', () => {
  const plan = { totalRecords: 8, waves: [] } as unknown as ExecutionPlan;
  const graph = {
    nodes: [
      { objectApiName: 'EmailMessage', recordCount: 2 },
      { objectApiName: RELATION, recordCount: 5 },
    ],
    edges: [],
    cycles: [],
    stats: { totalRecords: 8 },
  } as unknown as AutopilotGraph;

  it('takes them off the plan, their object and the total of the graph', () => {
    const said = withoutRowsNotWritten({ plan, graph }, new Map([[RELATION, 2]]));

    expect(said.plan.totalRecords).toBe(6);
    expect(said.graph.stats.totalRecords).toBe(6);
    expect(said.graph.nodes.map(({ recordCount }) => recordCount)).toEqual([2, 3]);
    // The plan the run holds is as it was.
    expect([plan.totalRecords, graph.nodes[1].recordCount]).toEqual([8, 5]);
  });

  it('gives back the same plan and graph where none is left out', () => {
    expect(withoutRowsNotWritten({ plan, graph }, new Map())).toEqual({ plan, graph });
  });
});

describe('relationsLeftOutLines', () => {
  it('says how many and how to have them, why they were not counted, or nothing', () => {
    expect(relationsLeftOutLines({ count: 0 })).toEqual([]);
    expect(relationsLeftOutLines({ count: 1 })).toEqual([
      expect.stringContaining('  1 email relation not written: its email in the target does not'),
    ]);
    expect(relationsLeftOutLines({ count: 0, unread: 'QUERY_TIMEOUT' })).toEqual([
      expect.stringContaining('could not be counted (QUERY_TIMEOUT)'),
    ]);
    expect(relationsLeftOutLines({ count: 0, tiedToNobody: new Set(['a', 'b']) })).toEqual([
      expect.stringMatching(/^ {2}2 email relations .*no match/),
    ]);
    expect(relationsLeftOutLines({ count: 0, mayBeUntied: 7 })).toEqual([
      '  of them, up to 7 EmailMessageRelation record(s) tied to a contact, a lead or a user the ' +
        'run may not copy: one with no match in the target is not sent',
    ]);
  });
});
