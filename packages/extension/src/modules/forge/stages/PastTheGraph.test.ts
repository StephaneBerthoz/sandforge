import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForgeGraph } from '@sandforge/shared';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import type { ExecutionObjectError, FieldInfo } from '../ForgeExecutor.js';
import type { ChildRelationship } from '../GraphDiscoveryService.js';
import type { RowsRead } from './LeftOutOfScope.js';
import { sayWhatIsPastTheGraph } from './PastTheGraph.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn, error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => warn.mockClear());

const child = (childSObject: string, field: string, isCascadeDelete = true): ChildRelationship => ({
  childSObject,
  field,
  relationshipName: '',
  isCascadeDelete,
});

/** What a real org's describes say hangs from an object, or the part of it these tests need. */
const CHILDREN: Record<string, ChildRelationship[]> = {
  Account: [
    child('Contact', 'AccountId'),
    child('AccountShare', 'AccountId'),
    child('AccountContactRelation', 'AccountId'),
    child('Invoice__c', 'Account__c', false),
  ],
  Contact: [
    child('AccountContactRelation', 'ContactId'),
    child('OpportunityContactRole', 'ContactId'),
  ],
  Opportunity: [
    child('OpportunityLineItem', 'OpportunityId'),
    child('OpportunityContactRole', 'OpportunityId'),
    child('OpportunityTeamMember', 'OpportunityId'),
    child('OpportunityHistory', 'OpportunityId'),
    child('Quote', 'OpportunityId'),
    child('Milestone__c', 'Opportunity__c'),
  ],
  Case: [child('CaseComment', 'ParentId'), child('Case', 'ParentId', false)],
  Task: [child('TaskRelation', 'TaskId')],
  Event: [child('EventRelation', 'EventId')],
};

interface Over {
  /** The rows the run read, by object: the nodes of its graph, a level each. */
  read: Record<string, FakeRow[]>;
  /** The rows of the source no node reads. */
  source?: Record<string, FakeRow[]>;
  fields?: Record<string, string[]>;
  truncated?: boolean;
  excluded?: string[];
  scoped?: boolean;
  count?: (soql: string) => Promise<number>;
}

async function said({ read, source = {}, fields = {}, ...over }: Over) {
  const errors: ExecutionObjectError[] = [];
  const asked: string[] = [];
  const run = {
    config: { excludedObjects: new Set(over.excluded) },
    sourceOrgId: 'src',
    graph: {
      nodes: Object.keys(read).map((objectApiName, level) => ({ objectApiName, level })),
      ...(over.truncated ? { truncated: true } : {}),
    } as ForgeGraph,
    preread: new Map(
      Object.entries(read).map(([object, records]) => [object, { fieldInfos: [], records }]),
    ),
    failedObjects: new Set(),
    scopeCache: over.scoped === false ? null : {},
    errors,
  } as unknown as RowsRead;
  await sayWhatIsPastTheGraph(run, {
    childrenOf: async (_org, object) => {
      if (!(object in CHILDREN)) throw new Error('not described');
      return CHILDREN[object];
    },
    describeFields: async (_org, object) =>
      (fields[object] ?? []).map((name) => ({ name }) as FieldInfo),
    countRecords: async (_org, soql) => {
      asked.push(soql);
      return over.count ? over.count(soql) : selectRows(source, soql).length;
    },
  });
  return { errors, asked, words: errors.flatMap(({ samples }) => samples[0].messages) };
}

const opportunities = [{ Id: '006A' }, { Id: '006B' }];

describe('what goes with the records of a clone and its graph stopped before', () => {
  it('is counted by object, with how many levels bring it, but for what no clone writes', async () => {
    const { errors, words } = await said({
      read: { Account: [{ Id: '001A' }], Opportunity: opportunities },
      source: {
        OpportunityLineItem: [
          { Id: '1', OpportunityId: '006A' },
          { Id: '2', OpportunityId: '006B' },
          { Id: '3', OpportunityId: '006Z' },
        ],
        OpportunityContactRole: [{ Id: '1', OpportunityId: '006B' }],
        // A record of its own, which its depth leaves out as any other.
        Quote: [{ Id: '1', OpportunityId: '006A' }],
        OpportunityHistory: [{ Id: '1', OpportunityId: '006A' }],
        // An object of the org's own, deleted with its parent, and one that is not.
        Milestone__c: [{ Id: '1', Opportunity__c: '006A' }],
        Invoice__c: [{ Id: '1', Account__c: '001A' }],
      },
    });

    expect(errors.map(({ objectApiName }) => objectApiName)).toEqual([
      'OpportunityLineItem',
      'OpportunityContactRole',
      'Milestone__c',
    ]);
    expect(errors[0]).toMatchObject({ stage: 'scope', failedCount: 0, attemptedCount: 0 });
    expect(words[0]).toBe(
      '2 OpportunityLineItem records of the Opportunity records cloned were left out: the graph ' +
        'of this clone stops before OpportunityLineItem. A clone 2 levels deep brings them.',
    );
    expect(words[1]).toBe(
      '1 OpportunityContactRole record of the Opportunity records cloned was left out: the graph ' +
        'of this clone stops before OpportunityContactRole. A clone 2 levels deep brings it.',
    );
  });

  it('is not said of an object of the graph, nor of one the user left out', async () => {
    const source = {
      OpportunityLineItem: [{ Id: '1', OpportunityId: '006A' }],
      OpportunityContactRole: [{ Id: '1', OpportunityId: '006A' }],
    };

    const { errors, asked } = await said({
      read: { Opportunity: opportunities, OpportunityLineItem: [] },
      source,
      excluded: ['OpportunityContactRole'],
    });

    expect(errors).toEqual([]);
    expect(asked.join()).not.toMatch(/LineItem|ContactRole/);
  });

  it('names the cap on objects where that is what stopped the graph', async () => {
    const { words } = await said({
      read: { Case: [{ Id: '500A' }] },
      source: { CaseComment: [{ Id: '1', ParentId: '500A' }] },
      truncated: true,
    });

    expect(words).toEqual([
      expect.stringContaining('with a higher cap on its objects, brings it.'),
    ]);
  });

  it('leaves out of its counts the rows the platform writes itself', async () => {
    const { errors, words } = await said({
      read: {
        Account: [{ Id: '001A' }],
        Contact: [{ Id: '003A' }],
        Opportunity: opportunities,
        Task: [
          { Id: '00TA', WhoId: '003A' },
          { Id: '00TB', WhoId: null },
        ],
        Event: [{ Id: '00UA', WhoId: '003A' }],
      },
      source: {
        AccountContactRelation: [
          { Id: '1', AccountId: '001A', ContactId: '003A', IsDirect: true },
          { Id: '2', AccountId: '001Z', ContactId: '003A', IsDirect: false },
          { Id: '3', AccountId: '001A', ContactId: '003Z', IsDirect: false },
        ],
        OpportunityTeamMember: [
          { Id: '1', OpportunityId: '006A', TeamMemberRole: 'Opportunity Owner' },
        ],
        TaskRelation: [
          { Id: '1', TaskId: '00TA', RelationId: '003A', IsWhat: false },
          { Id: '2', TaskId: '00TA', RelationId: '003B', IsWhat: false },
          { Id: '3', TaskId: '00TA', RelationId: '001A', IsWhat: true },
        ],
        // An org without shared activities has invitees alone, and says nothing else of them.
        EventRelation: [{ Id: '1', EventId: '00UA', RelationId: '005A' }],
      },
      fields: {
        AccountContactRelation: ['IsDirect'],
        OpportunityTeamMember: ['TeamMemberRole'],
        TaskRelation: ['IsWhat'],
        EventRelation: ['RelationId'],
      },
    });

    expect(errors.map(({ samples }) => samples[0].recordSummary)).toEqual([
      'AccountContactRelation: 2 left out, past the graph',
      'TaskRelation: 1 left out, past the graph',
      'EventRelation: 1 left out, past the graph',
    ]);
    expect(words[0]).toContain('of the Account and Contact records cloned');
  });

  it('says it could not count what the org would not, and that it was left out', async () => {
    const { words } = await said({
      read: { Case: [{ Id: '500A' }] },
      count: async () => {
        throw new Error('timed out');
      },
    });

    expect(words).toEqual([
      'The CaseComment records of the Case records cloned could not be counted: any there is was ' +
        'left out, as the graph of this clone stops before CaseComment. A clone 1 level deep ' +
        'brings them.',
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('timed out'));
  });

  it('asks ten counts of an object at most, and says "at least" past them', async () => {
    const { asked, words } = await said({
      read: {
        Case: Array.from({ length: 20_000 }, (_, i) => ({ Id: `500SRC${i}`.padEnd(18, 'A') })),
      },
      count: async () => 3,
    });

    expect(asked).toHaveLength(10);
    expect(words).toEqual([expect.stringMatching(/^At least 30 CaseComment records/)]);
  });

  it('asks nothing for records it did not read, of a clone of whole tables, or without the children', async () => {
    expect((await said({ read: { Case: [] } })).asked).toEqual([]);
    expect((await said({ read: { Case: [{ Id: '500A' }] }, scoped: false })).asked).toEqual([]);
    expect((await said({ read: { Lead: [{ Id: '00QA' }] } })).errors).toEqual([]);
  });
});
