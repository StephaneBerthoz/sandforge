import { describe, expect, it } from 'vitest';
import type { ApiName, AutopilotGraph, ExecutionPlan } from '@sandforge/shared';
import { EMAIL_ORG_ROWS, emailOrg } from '../../test/emailOrg.js';
import { fitConnection } from '../../test/fitOrg.js';
import type { LargeOrg } from '../../test/largeOrg.js';
import {
  relationsLeftOutLines,
  relationsWithoutAddress,
  withoutRelations,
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
  relationsLeftOut,
}: {
  relationsLeftOut?: number;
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
        ...(relationsLeftOut !== undefined ? { relationsLeftOut } : {}),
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
    const { counted, read } = countOf({ relationsLeftOut: 3 });

    expect(await counted).toEqual({ count: 3, requests: 0, lists: ['ToAddress'] });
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

describe('withoutRelations', () => {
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
    const said = withoutRelations({ plan, graph }, 2);

    expect(said.plan.totalRecords).toBe(6);
    expect(said.graph.stats.totalRecords).toBe(6);
    expect(said.graph.nodes.map(({ recordCount }) => recordCount)).toEqual([2, 3]);
    // The plan the run holds is as it was.
    expect([plan.totalRecords, graph.nodes[1].recordCount]).toEqual([8, 5]);
  });

  it('gives back the same plan and graph where none is left out', () => {
    expect(withoutRelations({ plan, graph }, 0)).toEqual({ plan, graph });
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
  });
});
