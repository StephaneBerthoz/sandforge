import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForgeGraph } from '@sandforge/shared';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import type { ExecutionObjectError, FieldInfo } from '../ForgeExecutor.js';
import type { ChildRelationship } from '../GraphDiscoveryService.js';
import { RecordScopeCache } from '../RecordScopeCache.js';
import type { RowsRead } from './LeftOutOfScope.js';
import { RowsNoStatusNeeds, noteReadUnder, sayWhatIsPastTheGraph } from './PastTheGraph.js';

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
  /** The edges of the graph, parent first. */
  edges?: [string, string][];
  /** The parents a read of an object looked under, and the ids of theirs in scope by then. */
  readUnder?: Record<string, Record<string, string[]>>;
  /** The lookups of an object of the graph, each with what it points at. */
  lookups?: Record<string, Record<string, string>>;
  filters?: Record<string, string>;
  notCreatable?: string[];
}

async function said({ read, source = {}, fields = {}, lookups = {}, ...over }: Over) {
  const errors: ExecutionObjectError[] = [];
  const asked: string[] = [];
  const run = {
    config: {
      excludedObjects: new Set(over.excluded),
      referenceDataObjects: new Set(),
      objectSoqlFilters: over.filters,
    },
    sourceOrgId: 'src',
    graph: {
      nodes: Object.keys(read).map((objectApiName, level) => ({
        objectApiName,
        level,
        included: true,
      })),
      edges: (over.edges ?? []).map(([sourceObject, targetObject]) => ({
        sourceObject,
        targetObject,
      })),
      ...(over.truncated ? { truncated: true } : {}),
    } as ForgeGraph,
    preread: new Map(
      Object.entries(read).map(([object, records]) => [
        object,
        {
          fieldInfos: Object.entries(lookups[object] ?? {}).map(([name, parent]) => ({
            name,
            isReference: true,
            referenceTo: [parent],
          })),
          records,
        },
      ]),
    ),
    failedObjects: new Set(),
    notCreatable: new Set(over.notCreatable),
    scopeCache: over.scoped === false ? null : new RecordScopeCache(),
    errors,
  } as unknown as RowsRead;
  for (const [object, parents] of Object.entries(over.readUnder ?? {})) {
    for (const [parent, ids] of Object.entries(parents)) run.scopeCache?.add(parent, ids);
    noteReadUnder(run, object);
  }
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

  it('is not said of an object read under them, nor of one the user left out', async () => {
    const source = {
      OpportunityLineItem: [{ Id: '1', OpportunityId: '006A' }],
      OpportunityContactRole: [{ Id: '1', OpportunityId: '006A' }],
    };

    const { errors, asked } = await said({
      read: { Opportunity: opportunities, OpportunityLineItem: [] },
      edges: [['Opportunity', 'OpportunityLineItem']],
      readUnder: { OpportunityLineItem: { Opportunity: ['006A', '006B'] } },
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

describe('what goes with the records of a clone, of an object its graph holds', () => {
  const LINES = {
    OpportunityLineItem: ['A', 'B', 'B', 'Z'].map((deal, i) => ({
      Id: String(i),
      OpportunityId: `006${deal}`,
      Description: `line ${i}`,
    })),
  };
  /** Two opportunities, and their lines read under the first of them alone. */
  const underOne: Over = {
    read: { Opportunity: opportunities, OpportunityLineItem: [{ Id: '0', OpportunityId: '006A' }] },
    edges: [['Opportunity', 'OpportunityLineItem']],
    readUnder: { OpportunityLineItem: { Opportunity: ['006A'] } },
    lookups: { OpportunityLineItem: { OpportunityId: 'Opportunity' } },
    source: LINES,
  };

  it('is counted for the records it was not read under, and for them alone', async () => {
    const { words, errors } = await said(underOne);

    expect(words).toEqual([
      '2 OpportunityLineItem records of the Opportunity records cloned were left out: the clone ' +
        'did not go down to OpportunityLineItem from the Opportunity records they go with. A ' +
        'clone that starts from those Opportunity records brings them.',
    ]);
    expect(errors[0].samples[0].recordSummary).toBe(
      'OpportunityLineItem: 2 left out, not read under Opportunity',
    );
  });

  it('is counted within the filter the user put on it, and less the rows the run holds', async () => {
    expect(
      (await said({ ...underOne, filters: { OpportunityLineItem: "Description = 'line 2'" } }))
        .words,
    )
      // The second row of the second opportunity.
      .toEqual([expect.stringMatching(/^1 OpportunityLineItem record of/)]);
    const held = [
      { Id: '0', OpportunityId: '006A' },
      { Id: '1', OpportunityId: '006B' },
    ];
    const { words } = await said({
      ...underOne,
      read: { Opportunity: opportunities, OpportunityLineItem: held },
    });
    expect(words).toEqual([expect.stringMatching(/^1 OpportunityLineItem record of/)]);
  });

  it('leaves out the rows another of its lookups was read by', async () => {
    const { words, asked } = await said({
      read: {
        Contact: [{ Id: '003A' }],
        Opportunity: opportunities,
        OpportunityContactRole: [{ Id: '1', ContactId: '003A', OpportunityId: '006A' }],
      },
      edges: [['Contact', 'OpportunityContactRole']],
      readUnder: { OpportunityContactRole: { Contact: ['003A'] } },
      lookups: { OpportunityContactRole: { ContactId: 'Contact', OpportunityId: 'Opportunity' } },
      source: {
        OpportunityContactRole: [
          { Id: '1', ContactId: '003A', OpportunityId: '006A' },
          { Id: '2', ContactId: '003B', OpportunityId: '006A' },
          { Id: '3', ContactId: '003C', OpportunityId: '006B' },
          { Id: '4', ContactId: '003C', OpportunityId: '006Z' },
        ],
      },
    });

    expect(words).toContainEqual(expect.stringMatching(/^2 OpportunityContactRole records of/));
    expect(asked.filter((soql) => soql.includes('OpportunityContactRole'))).toHaveLength(2);
  });

  it('is not said where the target takes none of its rows', async () => {
    const { errors } = await said({ ...underOne, notCreatable: ['OpportunityLineItem'] });

    expect(errors).toEqual([]);
  });

  it('says it could not count them, and that any there is was left out', async () => {
    const { words } = await said({
      ...underOne,
      excluded: ['OpportunityContactRole', 'OpportunityTeamMember', 'Milestone__c'],
      count: async () => {
        throw new Error('timed out');
      },
    });

    expect(words).toEqual([
      'The OpportunityLineItem records of the Opportunity records cloned could not be counted: ' +
        'any the clone did not read was left out, as it did not go down to OpportunityLineItem ' +
        'from each of them. A clone that starts from those Opportunity records brings them.',
    ]);
  });
});

describe('the rows of an object added for a status, of the records that need none', () => {
  const graph = {
    nodes: [
      { objectApiName: 'Order', level: 1 },
      { objectApiName: 'OrderItem', level: 2 },
    ],
  } as ForgeGraph;
  const added = new Map([['OrderItem', { parent: 'Order' }]]);

  it('are said with their number, a row read twice counted once', () => {
    const rows = new RowsNoStatusNeeds();
    for (const id of ['802A', '802B', '802A']) rows.add('OrderItem', id, false);

    const [note] = rows.notes(added, graph);

    expect(note).toMatchObject({ objectApiName: 'OrderItem', stage: 'scope', failedCount: 0 });
    expect(note.samples[0].recordSummary).toBe('OrderItem: 2 left out, past the graph');
    expect(note.samples[0].messages).toEqual([
      '2 OrderItem records of the Order records cloned were left out: the graph of this clone ' +
        'stops before OrderItem, and the clone added only those of the Order records past Draft, ' +
        'which need them to get their status back. A clone 2 levels deep brings them.',
    ]);
  });

  it('are counted page by page of whole tables, and named with the cap that stopped the graph', () => {
    const rows = new RowsNoStatusNeeds();
    rows.add('OrderItem', '802A', true);

    expect(
      rows
        .notes(added, { ...graph, truncated: true })
        .flatMap(({ samples }) => samples[0].messages),
    ).toEqual([
      '1 OrderItem record of the Order records cloned was left out: the graph of this clone stops ' +
        'before OrderItem, and the clone added only those of the Order records past Draft, which ' +
        'need them to get their status back. A clone 2 levels deep, with a higher cap on its ' +
        'objects, brings it.',
    ]);
  });

  it('are nothing where none was left', () => {
    expect(new RowsNoStatusNeeds().notes(added, graph)).toEqual([]);
  });
});
