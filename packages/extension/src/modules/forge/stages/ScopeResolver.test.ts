import { describe, it, expect, vi } from 'vitest';
import {
  buildNodeQuery,
  CATALOG_OBJECTS,
  CATALOG_READ_ORDER,
  catalogBeyond,
  catalogWriteEdges,
  fieldsToSelect,
  followsToItsParent,
  matchFieldExclusions,
  objectsOfId,
  queryNodeRecords,
  readsFromAbove,
  seedOwnIds,
  seedScopeCache,
  sortNodesAskedAgain,
  sortNodesForExecution,
  sortNodesForWriting,
  withObjectsLeftOut,
  withWhatTheFieldsSayOfEdges,
} from './ScopeResolver.js';
import { RecordScopeCache } from '../RecordScopeCache.js';
import { ScopedSoqlBuilder } from '../ScopedSoqlBuilder.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';

function makeNode(objectApiName: string, overrides?: Partial<ForgeGraphNode>): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 2,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
    ...overrides,
  };
}

function makeGraph(nodes: ForgeGraphNode[], edges: ForgeGraphEdge[] = []): ForgeGraph {
  const totalRecords = nodes.reduce((s, n) => s + n.recordCount, 0);
  return {
    nodes,
    edges,
    totalRecords,
    estimatedSizeMB: totalRecords * 0.001,
    estimatedDurationSeconds: totalRecords * 0.01,
  };
}

/** Run `fn`, returning the message of the Error it throws (fails loudly if it does not). */
function throwMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('Expected the call to throw, but it returned normally.');
}

const LOOKUP_EDGE: ForgeGraphEdge = {
  sourceObject: 'Account',
  targetObject: 'Contact',
  relationshipName: 'Contacts',
  type: 'lookup',
};

describe('sortNodesForExecution', () => {
  it('orders parents before children', () => {
    const graph = makeGraph([makeNode('Contact'), makeNode('Account')], [LOOKUP_EDGE]);
    const sorted = sortNodesForExecution(graph);
    expect(sorted.map((n) => n.objectApiName)).toEqual(['Account', 'Contact']);
  });

  it('goes by the relations discovery followed, where the writes go by every one', () => {
    const graph = makeGraph(
      [makeNode('Case'), makeNode('Contact')],
      [
        {
          sourceObject: 'Contact',
          targetObject: 'Case',
          relationshipName: 'Contact',
          type: 'lookup',
          followed: false,
        },
      ],
    );
    expect(sortNodesForExecution(graph).map((n) => n.objectApiName)).toEqual(['Case', 'Contact']);
    expect(sortNodesForWriting(graph).map((n) => n.objectApiName)).toEqual(['Contact', 'Case']);
  });

  it('appends cycle members after acyclic nodes', () => {
    const graph = makeGraph(
      [makeNode('A'), makeNode('B'), makeNode('Standalone')],
      [
        { sourceObject: 'A', targetObject: 'B', relationshipName: 'Bs', type: 'lookup' },
        { sourceObject: 'B', targetObject: 'A', relationshipName: 'As', type: 'lookup' },
      ],
    );
    const sorted = sortNodesForExecution(graph);
    expect(sorted[0].objectApiName).toBe('Standalone');
    expect(sorted).toHaveLength(3);
  });

  it('brings the root object to the front when requested', () => {
    const graph = makeGraph([makeNode('Account'), makeNode('Contact')], [LOOKUP_EDGE]);
    const sorted = sortNodesForExecution(graph, 'Contact');
    expect(sorted[0].objectApiName).toBe('Contact');
  });

  it('throws when the root is missing from the graph', () => {
    const graph = makeGraph([makeNode('Account')]);
    expect(() => sortNodesForExecution(graph, 'Case')).toThrow(/missing from the graph/);
  });

  it('throws when the root node is excluded', () => {
    const graph = makeGraph([makeNode('Account', { included: false })]);
    expect(() => sortNodesForExecution(graph, 'Account')).toThrow(/excluded/);
  });

  // `included === false` means both "left out on purpose" and
  // "discovery could not measure it". The two must not produce the same
  // message — the second one is an org/access failure, not a user choice.
  it('reports a count-failed root as unmeasured, not as excluded by choice', () => {
    const graph = makeGraph([
      makeNode('Account', {
        included: false,
        status: 'error',
        recordCount: 0,
        errors: ['Record count unavailable: QUERY_TIMEOUT'],
      }),
    ]);

    const message = throwMessage(() => sortNodesForExecution(graph, 'Account'));
    expect(message).toContain('could not be measured');
    expect(message).toContain('Record count unavailable: QUERY_TIMEOUT');
    expect(message).not.toContain('Include it again');
    // Discovery counts the root by its id, and keeps one whose count got no
    // answer: what is left is an org that would not read it, and the gesture
    // said is one that can work, never the one it advised against.
    expect(message).toContain('Run discovery again once the org answers for it');
    expect(message).toContain('start from a record the user can read');
    expect(message).not.toContain('instead of re-including the node');
  });

  it('reports a describe-failed root as unmeasured', () => {
    const graph = makeGraph([
      makeNode('Account', {
        included: false,
        status: 'error',
        recordCount: 0,
        fieldCount: 0,
        errors: ['Describe unavailable: INSUFFICIENT_ACCESS'],
      }),
    ]);

    const message = throwMessage(() => sortNodesForExecution(graph, 'Account'));
    expect(message).toContain('could not be measured');
    expect(message).toContain('Describe unavailable: INSUFFICIENT_ACCESS');
  });

  it('falls back to a generic reason when the unmeasured root carries no error text', () => {
    const graph = makeGraph([makeNode('Account', { included: false, status: 'error' })]);

    expect(() => sortNodesForExecution(graph, 'Account')).toThrow(/unknown discovery error/);
  });

  it('keeps the deliberate-exclusion message for a root the user left out', () => {
    const graph = makeGraph([makeNode('Account', { included: false, recordCount: 0 })]);

    const message = throwMessage(() => sortNodesForExecution(graph, 'Account'));
    expect(message).toContain('Include it again');
    expect(message).not.toContain('could not be measured');
    // No clone has a mode by that name: a query is what clones without a root.
    expect(message).not.toContain('non-scoped mode');
    expect(message).toContain('clone from a query instead of a record');
  });
});

describe('buildNodeQuery', () => {
  const FIELDS: FieldInfo[] = [
    { name: 'Id', queryable: true, createable: false, isReference: false },
    { name: 'Name', queryable: true, createable: true, isReference: false },
    { name: 'Secret__c', queryable: false, createable: true, isReference: false },
  ];

  it('builds a full-table SELECT from queryable fields outside scoped mode', () => {
    const result = buildNodeQuery({
      node: makeNode('Account'),
      edges: [],
      fieldInfos: FIELDS,
      scopedBuilder: null,
      scopeCache: null,
    });
    expect(result).toEqual({ kind: 'query', statements: ['SELECT Id, Name FROM Account'] });
  });

  it('leaves out of the SELECT the fields the rows leave out, and reads a lookup among them all the same', () => {
    // Left out of the rows, a description holding personal data was read from
    // the source all the same, and held with the rows until the write.
    const fields: FieldInfo[] = [
      ...FIELDS,
      { name: 'Description', queryable: true, createable: true, isReference: false },
      {
        name: 'ParentId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account'],
      },
    ];
    const scopedBuilder = new ScopedSoqlBuilder();
    const cache = new RecordScopeCache();
    cache.add('Account', ['001000000000001AAA']);
    for (const scoped of [false, true]) {
      const result = buildNodeQuery({
        node: makeNode('Contact'),
        edges: [LOOKUP_EDGE],
        fieldInfos: [
          ...fields,
          {
            name: 'AccountId',
            queryable: true,
            createable: true,
            isReference: true,
            referenceTo: ['Account'],
          },
        ],
        scopedBuilder: scoped ? scopedBuilder : null,
        scopeCache: scoped ? cache : null,
        ...(scoped ? { rootObjectApiName: 'Account', rootRecordId: '001000000000001AAA' } : {}),
        fieldsLeftOut: ['Description', 'ParentId', 'Name'],
      });
      if (result.kind !== 'query') throw new Error(`not read: ${result.reason}`);
      for (const statement of result.statements) {
        const select = statement.slice(0, statement.indexOf(' FROM '));
        expect(select).not.toContain('Description');
        expect(select).toContain('ParentId');
        expect(select).toContain('AccountId');
        // Reference data is matched by its name: read though left out.
        expect(select).toContain('Name');
      }
    }
  });

  it('reads the roots a query chose by their ids, whatever the cap on each object', () => {
    // Cut at the cap, the query's records would be cloned in part, at an
    // order nobody chose: the roots are held to the most the run takes.
    const roots = ['001000000000001AAA', '001000000000002AAA', '001000000000003AAA'];
    const result = buildNodeQuery({
      node: makeNode('Account'),
      edges: [],
      fieldInfos: FIELDS,
      scopedBuilder: new ScopedSoqlBuilder(),
      scopeCache: new RecordScopeCache(),
      rootObjectApiName: 'Account',
      rootRecordIds: new Set(roots),
      maxRecordsPerObject: 1,
    });
    expect(result).toEqual({
      kind: 'query',
      statements: [
        `SELECT Id, Name FROM Account WHERE Id IN (${roots.map((id) => `'${id}'`).join(', ')})`,
      ],
    });
  });

  it('says which objects the rows of a node are read under, and caps them as it always did', () => {
    const cache = new RecordScopeCache();
    cache.add('Account', ['001000000000001AAA']);
    const result = buildNodeQuery({
      node: makeNode('Contact'),
      edges: [LOOKUP_EDGE],
      fieldInfos: [
        ...FIELDS,
        {
          name: 'AccountId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Account'],
        },
      ],
      scopedBuilder: new ScopedSoqlBuilder(),
      scopeCache: cache,
      rootObjectApiName: 'Account',
      rootRecordIds: new Set(['001000000000001AAA']),
      maxRecordsPerObject: 5,
    });
    expect(result).toEqual({
      kind: 'query',
      statements: [
        "SELECT Id, Name, AccountId FROM Contact WHERE AccountId IN ('001000000000001AAA') LIMIT 6",
      ],
      limit: 5,
      readUnder: ['Account'],
    });
  });

  it("applies the object's filter to a full-table SELECT outside scoped mode", () => {
    // A SOQL-mode run carries its WHERE clause as the root object's filter. It
    // used to be dropped here, and the root was read from the whole table.
    const result = buildNodeQuery({
      node: makeNode('Account'),
      edges: [],
      fieldInfos: FIELDS,
      scopedBuilder: null,
      scopeCache: null,
      extraWhere: "Industry = 'X' OR Rating = 'Hot'",
      maxRecordsPerObject: 200,
    });
    expect(result).toEqual({
      kind: 'query',
      statements: [
        "SELECT Id, Name FROM Account WHERE (Industry = 'X' OR Rating = 'Hot') LIMIT 201",
      ],
      limit: 200,
    });
  });

  it('reads a whole table in the order of its ids, after the id a run stopped at, when read page by page', () => {
    const result = buildNodeQuery({
      node: makeNode('Account'),
      edges: [],
      fieldInfos: FIELDS,
      scopedBuilder: null,
      scopeCache: null,
      extraWhere: "Industry = 'X' OR Rating = 'Hot'",
      maxRecordsPerObject: 200,
      inIdOrder: { afterId: '001000000000777AAA' },
    });
    expect(result).toEqual({
      kind: 'query',
      statements: [
        "SELECT Id, Name FROM Account WHERE (Industry = 'X' OR Rating = 'Hot') AND " +
          "Id > '001000000000777AAA' ORDER BY Id LIMIT 201",
      ],
      limit: 200,
    });
    expect(
      buildNodeQuery({
        node: makeNode('Account'),
        edges: [],
        fieldInfos: FIELDS,
        scopedBuilder: null,
        scopeCache: null,
        inIdOrder: {},
      }),
    ).toEqual({ kind: 'query', statements: ['SELECT Id, Name FROM Account ORDER BY Id'] });
  });

  it('refuses to resume after anything but a record id', () => {
    expect(() =>
      buildNodeQuery({
        node: makeNode('Account'),
        edges: [],
        fieldInfos: FIELDS,
        scopedBuilder: null,
        scopeCache: null,
        inIdOrder: { afterId: "x' OR Name != '" },
      }),
    ).toThrow(/Not a record id/);
  });

  it('falls back to selecting Id when no field is queryable', () => {
    const result = buildNodeQuery({
      node: makeNode('Account'),
      edges: [],
      fieldInfos: [{ name: 'Name', queryable: false, createable: true, isReference: false }],
      scopedBuilder: null,
      scopeCache: null,
    });
    expect(result).toEqual({ kind: 'query', statements: ['SELECT Id FROM Account'] });
  });

  it('asks for one row past a floored cap when maxRecordsPerObject is positive, to tell a cut read from a whole one', () => {
    const result = buildNodeQuery({
      node: makeNode('Account'),
      edges: [],
      fieldInfos: FIELDS,
      scopedBuilder: null,
      scopeCache: null,
      maxRecordsPerObject: 50.7,
    });
    expect(result).toEqual({
      kind: 'query',
      statements: ['SELECT Id, Name FROM Account LIMIT 51'],
      limit: 50,
    });
  });

  it('appends no LIMIT when the cap is undefined, 0 or negative', () => {
    for (const maxRecordsPerObject of [undefined, 0, -3]) {
      const result = buildNodeQuery({
        node: makeNode('Account'),
        edges: [],
        fieldInfos: FIELDS,
        scopedBuilder: null,
        scopeCache: null,
        maxRecordsPerObject,
      });
      expect(result.kind).toBe('query');
      if (result.kind === 'query') expect(result.statements.join(' ')).not.toContain('LIMIT');
    }
  });

  it('scopes the root node to WHERE Id = <rootRecordId>', () => {
    const cache = new RecordScopeCache();
    cache.add('Case', ['500XX00000000001AAA']);
    const result = buildNodeQuery({
      node: makeNode('Case'),
      edges: [],
      fieldInfos: FIELDS,
      scopedBuilder: new ScopedSoqlBuilder(),
      scopeCache: cache,
      rootObjectApiName: 'Case',
      rootRecordId: '500XX00000000001AAA',
    });
    expect(result).toEqual({
      kind: 'query',
      statements: ["SELECT Id, Name FROM Case WHERE Id = '500XX00000000001AAA'"],
    });
  });

  it('returns skip with a reason when the node is out of scope', () => {
    const cache = new RecordScopeCache();
    cache.add('Case', ['500XX00000000001AAA']);
    const result = buildNodeQuery({
      node: makeNode('Product2'),
      edges: [],
      fieldInfos: FIELDS,
      scopedBuilder: new ScopedSoqlBuilder(),
      scopeCache: cache,
      rootObjectApiName: 'Case',
      rootRecordId: '500XX00000000001AAA',
    });
    expect(result.kind).toBe('skip');
    if (result.kind === 'skip') expect(result.reason.length).toBeGreaterThan(0);
  });

  it('ignores scope inputs when the builder or cache is null (legacy mode)', () => {
    const result = buildNodeQuery({
      node: makeNode('Case'),
      edges: [],
      fieldInfos: FIELDS,
      scopedBuilder: null,
      scopeCache: null,
      rootObjectApiName: 'Case',
      rootRecordId: '500XX00000000001AAA',
    });
    expect(result).toEqual({ kind: 'query', statements: ['SELECT Id, Name FROM Case'] });
  });
  it('puts the LIMIT on every statement of a chunked scope', () => {
    const cache = new RecordScopeCache();
    cache.add(
      'Contact',
      Array.from({ length: 1300 }, (_, i) => `003${String(i).padStart(15, '0')}`),
    );
    const result = buildNodeQuery({
      node: makeNode('Contact'),
      edges: [],
      fieldInfos: FIELDS,
      scopedBuilder: new ScopedSoqlBuilder(),
      scopeCache: cache,
      rootObjectApiName: 'Case',
      rootRecordId: '500XX00000000001AAA',
      maxRecordsPerObject: 25,
    });
    expect(result.kind).toBe('query');
    if (result.kind !== 'query') return;
    expect(result.statements).toHaveLength(3);
    for (const soql of result.statements) expect(soql.endsWith(' LIMIT 26')).toBe(true);
    expect(result.limit).toBe(25);
  });

  it('reads a node through every edge that reaches it in scoped mode', () => {
    // The root account names one contact through a lookup; its other
    // contacts are found through their `AccountId`.
    const cache = new RecordScopeCache();
    cache.addRead('Account', ['001000000000001AAA']);
    cache.add('Contact', ['003000000000001AAA']);
    const result = buildNodeQuery({
      node: makeNode('Contact'),
      edges: [LOOKUP_EDGE],
      fieldInfos: [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'AccountId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Account'],
        },
      ],
      scopedBuilder: new ScopedSoqlBuilder(),
      scopeCache: cache,
      rootObjectApiName: 'Account',
      rootRecordId: '001000000000001AAA',
    });
    expect(result).toEqual({
      kind: 'query',
      statements: [
        "SELECT Id, AccountId FROM Contact WHERE Id IN ('003000000000001AAA')",
        "SELECT Id, AccountId FROM Contact WHERE AccountId IN ('001000000000001AAA')",
      ],
      // The first reads the contact the account names; the second, the
      // contacts found under the account.
      byIdCount: 1,
    });
  });

  it('holds a scoped read to the required parents of the objects the run reads, and no others', () => {
    const cache = new RecordScopeCache();
    cache.addRead('Account', ['001000000000001AAA']);
    cache.add('User', ['005000000000001AAA']);
    const requiredLookup = (name: string, target: string): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: [target],
      nillable: false,
    });
    const result = buildNodeQuery({
      node: makeNode('AccountContactRelation'),
      edges: [{ ...LOOKUP_EDGE, targetObject: 'AccountContactRelation' }],
      fieldInfos: [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        requiredLookup('AccountId', 'Account'),
        requiredLookup('CreatedById', 'User'),
      ],
      scopedBuilder: new ScopedSoqlBuilder(),
      scopeCache: cache,
      rootObjectApiName: 'Account',
      rootRecordId: '001000000000001AAA',
      readObjects: new Set(['Account', 'AccountContactRelation']),
    });
    expect(result).toEqual({
      kind: 'query',
      statements: [
        'SELECT Id, AccountId, CreatedById FROM AccountContactRelation ' +
          "WHERE (AccountId IN ('001000000000001AAA')) AND (AccountId IN ('001000000000001AAA'))",
      ],
    });
  });
});

describe('matchFieldExclusions', () => {
  const FIELDS: Record<string, readonly string[]> = {
    Contact: ['Id', 'LastName', 'Email', 'Description'],
    Account: ['Id', 'Name', 'Description'],
  };
  const fieldsOf = (object: string): readonly string[] | undefined => FIELDS[object];

  it('matches an object and a field whatever their case, under the names the source gives them', () => {
    // Typed `contact.email`, the exclusion named no field the run compared
    // against, and every contact went in with its email address.
    const matched = matchFieldExclusions(
      { contact: ['email'], Account: ['DESCRIPTION'] },
      ['Account', 'Contact'],
      fieldsOf,
    );

    expect(matched.exclusions).toEqual({ Contact: ['Email'], Account: ['Description'] });
    expect(matched.unmatched).toEqual([]);
  });

  it('names a field the object does not have, with the nearest it does', () => {
    const matched = matchFieldExclusions(
      { Account: ['Descripton', 'Zzzzzz'] },
      ['Account'],
      fieldsOf,
    );

    expect(matched.unmatched).toEqual([
      { objectApiName: 'Account', field: 'Descripton', missing: 'field', nearest: 'Description' },
      { objectApiName: 'Account', field: 'Zzzzzz', missing: 'field' },
    ]);
    // Kept as given: leaving out a name nothing holds changes nothing.
    expect(matched.exclusions).toEqual({ Account: ['Descripton', 'Zzzzzz'] });
  });

  it('names an object the source does not have', () => {
    const matched = matchFieldExclusions({ Acount: ['Description'] }, ['Account'], fieldsOf);

    expect(matched.unmatched).toEqual([
      { objectApiName: 'Acount', field: 'Description', missing: 'object' },
    ]);
  });

  it('merges two spellings of one object, each field once', () => {
    const matched = matchFieldExclusions(
      { Contact: ['Email'], contact: ['email', 'Description'] },
      ['Contact'],
      fieldsOf,
    );

    expect(matched.exclusions).toEqual({ Contact: ['Email', 'Description'] });
  });

  it('keeps as given what it cannot check, and says nothing of it', () => {
    const matched = matchFieldExclusions({ Case: ['Subject'] }, [], () => null);

    expect(matched).toEqual({ exclusions: { Case: ['Subject'] }, unmatched: [] });
  });
});

describe('fieldsToSelect', () => {
  const field = (name: string, over: Partial<FieldInfo> = {}): FieldInfo => ({
    name,
    queryable: true,
    createable: true,
    isReference: false,
    ...over,
  });

  it('selects every queryable field but those left out, save the id, the lookups and what the run reads itself', () => {
    const fields = [
      field('Id', { createable: false }),
      field('Description'),
      field('NumberOfEmployees'),
      field('Hidden__c', { queryable: false }),
      field('OwnerId', { isReference: true, referenceTo: ['User'] }),
      field('CurrencyIsoCode'),
      field('Status'),
      field('SellingModelType'),
    ];
    expect(
      fieldsToSelect(fields, [
        'Id',
        'Description',
        'NumberOfEmployees',
        'OwnerId',
        'CurrencyIsoCode',
        'Status',
        'SellingModelType',
      ]),
    ).toEqual(['Id', 'OwnerId', 'CurrencyIsoCode', 'Status', 'SellingModelType']);
    expect(fieldsToSelect(fields, undefined)).toEqual(
      fields.filter((f) => f.queryable).map((f) => f.name),
    );
  });
});

describe('queryNodeRecords, of a lookup that can name a user or a record in scope', () => {
  const heldOnceRead = [{ field: 'MemberId', ids: new Set(['003A']) }];
  const rows = [
    { Id: '1', MemberId: '003A' },
    { Id: '2', MemberId: '003B' },
    { Id: '3', MemberId: '005A' },
    { Id: '4', MemberId: null },
  ];

  it('takes of the rows under a parent those that name one of the ids or a user', async () => {
    const reached = new Set<string>();

    const records = await queryNodeRecords(
      { kind: 'query', statements: ['q1'], heldOnceRead },
      async () => rows,
      reached,
    );

    expect(records.map((row) => row.Id)).toEqual(['1', '3']);
    expect([...reached]).toEqual(['1', '3']);
  });

  it('takes every row read by id, which a row read before names', async () => {
    const records = await queryNodeRecords(
      { kind: 'query', statements: ['byId', 'under'], byIdCount: 1, heldOnceRead },
      async (soql) => (soql === 'byId' ? [rows[1]] : rows),
    );

    expect(records.map((row) => row.Id)).toEqual(['2', '1', '3']);
  });

  it('says a statement that came back full may hold more, however few of its rows are taken', async () => {
    const capped = vi.fn();
    const query = { kind: 'query' as const, statements: ['q1'], heldOnceRead };

    await queryNodeRecords({ ...query, limit: 4 }, async () => rows, undefined, capped);
    expect(capped).not.toHaveBeenCalled();

    const records = await queryNodeRecords(
      { ...query, limit: 3 },
      async () => rows,
      undefined,
      capped,
    );
    expect(records.map((row) => row.Id)).toEqual(['1', '3']);
    expect(capped).toHaveBeenCalledTimes(1);
  });
});

describe('queryNodeRecords', () => {
  it('merges chunk results and keeps one row per Id', async () => {
    const byStatement: Record<string, Record<string, unknown>[]> = {
      q1: [{ Id: '003A' }, { Id: '003B' }],
      // A row matching two FK clauses comes back from both chunks.
      q2: [{ Id: '003B' }, { Id: '003C' }],
    };
    const queried: string[] = [];
    const records = await queryNodeRecords(
      { kind: 'query', statements: ['q1', 'q2'] },
      async (soql) => {
        queried.push(soql);
        return byStatement[soql] ?? [];
      },
    );
    expect(queried).toEqual(['q1', 'q2']);
    expect(records.map((r) => r['Id'])).toEqual(['003A', '003B', '003C']);
  });

  it('stops at the per-object cap across chunks', async () => {
    const queried: string[] = [];
    const records = await queryNodeRecords(
      { kind: 'query', statements: ['q1', 'q2', 'q3'], limit: 3 },
      async (soql) => {
        queried.push(soql);
        return [{ Id: `${soql}-1` }, { Id: `${soql}-2` }];
      },
    );
    expect(records).toHaveLength(3);
    expect(queried).toEqual(['q1', 'q2']);
  });

  it('says the object holds more than the cap when a row past it comes back, and keeps no row past it', async () => {
    // Cut at the cap without a word, a clone of an account with 250 cases
    // took 100 of them and said "Success".
    const capped = vi.fn();
    const reached = new Set<string>();

    const records = await queryNodeRecords(
      { kind: 'query', statements: ['q1'], limit: 2 },
      async () => [{ Id: '500A' }, { Id: '500B' }, { Id: '500C' }],
      reached,
      capped,
    );

    expect(records.map((r) => r['Id'])).toEqual(['500A', '500B']);
    expect([...reached]).toEqual(['500A', '500B']);
    expect(capped).toHaveBeenCalledTimes(1);
  });

  it('says the object holds more than the cap across chunks, and sends no statement after the row past it', async () => {
    const capped = vi.fn();
    const queried: string[] = [];

    const records = await queryNodeRecords(
      { kind: 'query', statements: ['q1', 'q2', 'q3'], limit: 3 },
      async (soql) => {
        queried.push(soql);
        return [{ Id: `${soql}-1` }, { Id: `${soql}-2` }];
      },
      undefined,
      capped,
    );

    expect(records).toHaveLength(3);
    expect(queried).toEqual(['q1', 'q2']);
    expect(capped).toHaveBeenCalledTimes(1);
  });

  it('says nothing of the cap when the object holds exactly as many rows', async () => {
    const capped = vi.fn();

    const records = await queryNodeRecords(
      { kind: 'query', statements: ['q1', 'q2'], limit: 3 },
      async (soql) => (soql === 'q1' ? [{ Id: '500A' }, { Id: '500B' }] : [{ Id: '500C' }]),
      undefined,
      capped,
    );

    expect(records).toHaveLength(3);
    expect(capped).not.toHaveBeenCalled();
  });

  it('returns a single statement result untouched', async () => {
    const rows = [{ Name: 'no Id selected' }, { Name: 'no Id selected' }];
    const records = await queryNodeRecords({ kind: 'query', statements: ['q1'] }, async () => rows);
    expect(records).toBe(rows);
  });

  it('names the rows the reads under a parent returned, a row a read by id returned too among them', async () => {
    const byStatement: Record<string, Record<string, unknown>[]> = {
      byId: [{ Id: '003NAMED' }, { Id: '003BOTH' }],
      underParent: [{ Id: '003BOTH' }, { Id: '003SIBLING' }],
    };
    const reached = new Set<string>();

    const records = await queryNodeRecords(
      { kind: 'query', statements: ['byId', 'underParent'], byIdCount: 1 },
      async (soql) => byStatement[soql] ?? [],
      reached,
    );

    expect(records.map((r) => r['Id'])).toEqual(['003NAMED', '003BOTH', '003SIBLING']);
    expect([...reached]).toEqual(['003BOTH', '003SIBLING']);
  });

  it('names every row of a single read from above, and none of a single read by id', async () => {
    const rows = [{ Id: '001ROOT' }];
    const fromAbove = new Set<string>();
    const byId = new Set<string>();

    await queryNodeRecords({ kind: 'query', statements: ['root'] }, async () => rows, fromAbove);
    await queryNodeRecords(
      { kind: 'query', statements: ['named'], byIdCount: 1 },
      async () => rows,
      byId,
    );

    expect([...fromAbove]).toEqual(['001ROOT']);
    expect([...byId]).toEqual([]);
  });
});

describe('the catalog', () => {
  const priceFields: FieldInfo[] = [
    { name: 'Id', queryable: true, createable: false, isReference: false },
    {
      name: 'Pricebook2Id',
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: ['Pricebook2'],
      nillable: false,
    },
  ];
  const pricesOfBook: ForgeGraphEdge = {
    sourceObject: 'Pricebook2',
    targetObject: 'PricebookEntry',
    relationshipName: 'PricebookEntries',
    type: 'lookup',
  };

  it('is read prices first, then products and selling models, their options, price books, and categories before their catalogs', () => {
    expect(CATALOG_READ_ORDER).toEqual([
      'PricebookEntry',
      'Product2',
      'ProductSellingModel',
      'ProductSellingModelOption',
      'Pricebook2',
      'ProductCategory',
      'ProductCatalog',
    ]);
    expect([...CATALOG_OBJECTS].sort()).toEqual([
      'Pricebook2',
      'PricebookEntry',
      'Product2',
      'ProductCatalog',
      'ProductCategory',
      'ProductSellingModel',
      'ProductSellingModelOption',
    ]);
  });

  it('reads the prices a record names by id, and not under the book an opportunity named', () => {
    const cache = new RecordScopeCache();
    cache.addRead('Pricebook2', ['01s000000000001AAA']);
    cache.add('PricebookEntry', ['01u000000000001AAA']);

    const result = buildNodeQuery({
      node: makeNode('PricebookEntry'),
      edges: [pricesOfBook],
      fieldInfos: priceFields,
      scopedBuilder: new ScopedSoqlBuilder(),
      scopeCache: cache,
      rootObjectApiName: 'Opportunity',
      rootRecordId: '006000000000001AAA',
      readObjects: new Set(['Opportunity', 'Pricebook2', 'PricebookEntry']),
      catalog: CATALOG_OBJECTS,
    });

    expect(result).toEqual({
      kind: 'query',
      statements: [
        "SELECT Id, Pricebook2Id FROM PricebookEntry WHERE Id IN ('01u000000000001AAA')",
      ],
      byIdCount: 1,
    });
    if (result.kind === 'query') expect(readsFromAbove(result)).toBe(false);
  });

  it('reads from above the prices of the book it is rooted at', () => {
    const cache = new RecordScopeCache();
    cache.addRead('Pricebook2', ['01s000000000002AAA']);
    cache.addReached('Pricebook2', ['01s000000000002AAA']);

    const result = buildNodeQuery({
      node: makeNode('PricebookEntry'),
      edges: [pricesOfBook],
      fieldInfos: priceFields,
      scopedBuilder: new ScopedSoqlBuilder(),
      scopeCache: cache,
      rootObjectApiName: 'Pricebook2',
      rootRecordId: '01s000000000002AAA',
      readObjects: new Set(['Pricebook2', 'PricebookEntry']),
      catalog: CATALOG_OBJECTS,
    });

    expect(result.kind).toBe('query');
    if (result.kind === 'query') expect(readsFromAbove(result)).toBe(true);
  });

  describe('the selling model options', () => {
    const optionFields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'Product2Id',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Product2'],
        nillable: false,
      },
      {
        name: 'ProductSellingModelId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['ProductSellingModel'],
        nillable: false,
      },
    ];
    const readOptions = (cache: RecordScopeCache) =>
      buildNodeQuery({
        node: makeNode('ProductSellingModelOption'),
        // As a graph that walked the catalog holds them: every option under a
        // product and under a selling model.
        edges: [
          { ...pricesOfBook, sourceObject: 'Product2', targetObject: 'ProductSellingModelOption' },
          {
            ...pricesOfBook,
            sourceObject: 'ProductSellingModel',
            targetObject: 'ProductSellingModelOption',
          },
        ],
        fieldInfos: optionFields,
        scopedBuilder: new ScopedSoqlBuilder(),
        scopeCache: cache,
        rootObjectApiName: 'Opportunity',
        rootRecordId: '006000000000001AAA',
        readObjects: new Set(['Opportunity', ...CATALOG_OBJECTS]),
        catalog: CATALOG_OBJECTS,
      });

    it('reads the options of the products in scope under the selling models in scope, however they were reached', () => {
      // Both only named, by the prices: neither brings anything else under it.
      const cache = new RecordScopeCache();
      cache.addRead('Product2', ['01t000000000001AAA', '01t000000000002AAA']);
      cache.addRead('ProductSellingModel', ['0jP000000000001AAA']);

      const result = readOptions(cache);

      expect(result).toEqual({
        kind: 'query',
        statements: [
          'SELECT Id, Product2Id, ProductSellingModelId FROM ProductSellingModelOption WHERE ' +
            "(Product2Id IN ('01t000000000001AAA', '01t000000000002AAA')) " +
            "AND (ProductSellingModelId IN ('0jP000000000001AAA'))",
        ],
        byIdCount: 1,
      });
      if (result.kind === 'query') expect(readsFromAbove(result)).toBe(false);
    });

    it('reads none while the run holds no selling model', () => {
      const cache = new RecordScopeCache();
      cache.addRead('Product2', ['01t000000000001AAA']);

      expect(readOptions(cache).kind).toBe('skip');
    });
  });
});

describe('sortNodesAskedAgain', () => {
  const idField: FieldInfo = { name: 'Id', queryable: true, createable: false, isReference: false };
  const lookup = (name: string, ...referenceTo: string[]): FieldInfo => ({
    name,
    queryable: true,
    createable: true,
    isReference: true,
    referenceTo,
  });
  const link = (parent: string, child: string): ForgeGraphEdge => ({
    sourceObject: parent,
    targetObject: child,
    relationshipName: `${parent}To${child}`,
    type: 'lookup',
  });
  /**
   * Prices, books and products, in no particular order: a product names its
   * classification and its supplier.
   */
  const catalog = [
    { node: makeNode('Pricebook2'), fieldInfos: [idField] },
    {
      node: makeNode('Product2'),
      fieldInfos: [
        idField,
        lookup('BasedOnId', 'ProductClassification'),
        lookup('Supplier__c', 'Account'),
      ],
    },
    {
      node: makeNode('PricebookEntry'),
      fieldInfos: [idField, lookup('Pricebook2Id', 'Pricebook2'), lookup('Product2Id', 'Product2')],
    },
  ];
  const names = (nodes: ForgeGraphNode[]): string[] => nodes.map((n) => n.objectApiName);

  it('reads the catalog in its own order after the nodes put off that its rows cannot name', () => {
    const sorted = sortNodesAskedAgain([makeNode('Asset'), makeNode('Contact')], catalog, [
      link('Product2', 'Asset'),
      link('Account', 'Contact'),
    ]);

    expect(names(sorted)).toEqual(['Asset', 'Contact', 'PricebookEntry', 'Product2', 'Pricebook2']);
  });

  it('reads after the catalog a node its rows can name, and a node the graph reads under that one', () => {
    const sorted = sortNodesAskedAgain(
      [
        makeNode('ProductClassification'),
        makeNode('Asset'),
        makeNode('ProductClassificationAttr'),
        makeNode('Contact'),
      ],
      catalog,
      [link('ProductClassification', 'ProductClassificationAttr'), link('Product2', 'Asset')],
    );

    expect(names(sorted)).toEqual([
      'Asset',
      'Contact',
      'PricebookEntry',
      'Product2',
      'Pricebook2',
      'ProductClassification',
      'ProductClassificationAttr',
    ]);
  });

  it('reads after the catalog what a node read after it names, and what is read under that', () => {
    // Read before the catalog, the attribute definition nothing had named
    // yet was out of scope: the attribute of the product's classification
    // went to the target without it — REQUIRED_FIELD_MISSING,
    // AttributeDefinitionId — and the definition without its picklist.
    const sorted = sortNodesAskedAgain(
      [
        makeNode('ProductClassification'),
        makeNode('AttributePicklist'),
        makeNode('AttributePicklistValue'),
        makeNode('AttributeDefinition'),
        makeNode('ProductClassificationAttr'),
        makeNode('Contact'),
      ],
      catalog,
      [
        link('ProductClassification', 'ProductClassificationAttr'),
        link('AttributeDefinition', 'ProductClassificationAttr'),
        link('AttributePicklist', 'AttributeDefinition'),
        link('AttributePicklist', 'AttributePicklistValue'),
        link('Account', 'Contact'),
      ],
    );

    expect(names(sorted)).toEqual([
      'Contact',
      'PricebookEntry',
      'Product2',
      'Pricebook2',
      'ProductClassification',
      'ProductClassificationAttr',
      'AttributeDefinition',
      'AttributePicklist',
      'AttributePicklistValue',
    ]);
  });

  it('reads after the catalog a node under one read after it, whichever the first pass met first', () => {
    // The first pass met the excluded value of an attribute before the
    // attribute, which the catalog's rows bring into scope.
    const sorted = sortNodesAskedAgain(
      [
        makeNode('AttrPicklistExcludedValue'),
        makeNode('ProductClassification'),
        makeNode('ProductClassificationAttr'),
      ],
      catalog,
      [
        link('ProductClassification', 'ProductClassificationAttr'),
        link('ProductClassificationAttr', 'AttrPicklistExcludedValue'),
      ],
    );

    expect(names(sorted)).toEqual([
      'PricebookEntry',
      'Product2',
      'Pricebook2',
      'ProductClassification',
      'ProductClassificationAttr',
      'AttrPicklistExcludedValue',
    ]);
  });

  it('keeps before the catalog a node read under an object its rows name that was not put off', () => {
    // The accounts were read in the first pass: a product naming its supplier
    // among them changes nothing of what a contact of theirs is read under.
    const sorted = sortNodesAskedAgain([makeNode('Contact')], catalog, [
      link('Account', 'Contact'),
    ]);

    expect(names(sorted)).toEqual(['Contact', 'PricebookEntry', 'Product2', 'Pricebook2']);
  });

  it('keeps the nodes put off as they are when the run holds no catalog', () => {
    const putOff = [makeNode('Contact'), makeNode('Asset')];

    expect(sortNodesAskedAgain(putOff, [], [link('Contact', 'Asset')])).toEqual(putOff);
  });
});

describe('sortNodesForWriting', () => {
  const link = (parent: string, child: string, required = false): ForgeGraphEdge => ({
    sourceObject: parent,
    targetObject: child,
    relationshipName: `${parent}To${child}`,
    type: 'lookup',
    required,
  });
  const order = (graph: ForgeGraph): string[] =>
    sortNodesForWriting(graph).map((n) => n.objectApiName);

  it('counts no parent an order puts after the child: the account goes before an object whose one parent it is, named between Contact and Account', () => {
    // The accounts go before the contacts of their relations; the account's
    // lookup at its contact kept Contact counted among its parents, one
    // behind, level with Foo__c, whose one parent is the account: the graph's
    // order wrote Foo__c first, without its account.
    const graph = makeGraph(
      ['Contact', 'Foo__c', 'Account', 'AccountContactRelation'].map((n) => makeNode(n)),
      [
        link('Account', 'Contact'),
        link('Contact', 'Account'),
        link('Account', 'Foo__c'),
        link('Account', 'AccountContactRelation', true),
        link('Contact', 'AccountContactRelation', true),
      ],
    );
    const accountsFirst = [
      {
        ...link('Account', 'Contact', true),
        relationshipName: 'AccountBeforeContactOfTheirRelations',
      },
    ];

    const written = sortNodesForWriting(graph, accountsFirst).map((n) => n.objectApiName);

    expect(written.indexOf('Account')).toBeLessThan(written.indexOf('Foo__c'));
    expect(written.indexOf('Account')).toBeLessThan(written.indexOf('Contact'));
    expect(written.at(-1)).toBe('AccountContactRelation');
  });

  it('writes an optional parent before its child where the required edges leave it free', () => {
    // Discovery meets the root opportunity first; its account and price book
    // are optional parents, and one line item has a required one.
    const graph = makeGraph(
      ['Opportunity', 'Account', 'Pricebook2', 'OpportunityLineItem', 'PricebookEntry'].map((n) =>
        makeNode(n),
      ),
      [
        link('Account', 'Opportunity'),
        link('Pricebook2', 'Opportunity'),
        link('Opportunity', 'OpportunityLineItem', true),
        link('PricebookEntry', 'OpportunityLineItem', true),
      ],
    );

    const written = order(graph);

    expect(written.indexOf('Account')).toBeLessThan(written.indexOf('Opportunity'));
    expect(written.indexOf('Pricebook2')).toBeLessThan(written.indexOf('Opportunity'));
    expect(written.indexOf('Opportunity')).toBeLessThan(written.indexOf('OpportunityLineItem'));
  });

  it('keeps what a required edge decides against an optional parent, and writes optional parents first elsewhere', () => {
    // B needs A; A merely points back at B: A goes first whatever its lookup
    // says. C is A's optional parent, and nothing stops it going before A.
    const graph = makeGraph(
      ['B', 'A', 'C'].map((n) => makeNode(n)),
      [link('A', 'B', true), link('B', 'A'), link('C', 'A')],
    );

    expect(order(graph)).toEqual(['C', 'A', 'B']);
  });

  it('writes the members of a cycle of optional edges with the fewest parents still to write first', () => {
    // An opportunity and the quote synced to it point at each other; the
    // account points at neither and is written before both.
    const graph = makeGraph(
      ['Opportunity', 'Quote', 'Account', 'QuoteLineItem'].map((n) => makeNode(n)),
      [
        link('Quote', 'Opportunity'),
        link('Opportunity', 'Quote'),
        link('Account', 'Opportunity'),
        link('Quote', 'QuoteLineItem', true),
      ],
    );

    expect(order(graph)).toEqual(['Account', 'Opportunity', 'Quote', 'QuoteLineItem']);
  });

  describe('a lookup no write can set', () => {
    // As discovery met them from a case on a person account: its contact
    // first. The account's PersonContactId names the contact the platform
    // writes with it, and neither an insert nor an update can set it.
    const personContact: ForgeGraphEdge = { ...link('Contact', 'Account'), settable: false };
    const personAccountGraph = (...more: ForgeGraphEdge[]): ForgeGraph =>
      makeGraph(
        ['Case', 'Contact', 'Account', 'CaseComment'].map((n) => makeNode(n)),
        [
          link('Account', 'Case'),
          link('Contact', 'Case'),
          link('Account', 'Contact'),
          personContact,
          ...more,
        ],
      );

    it('takes no order from it: the person account goes before its contact', () => {
      // Counted, the two made a cycle, which the graph's order broke contact
      // first: the order a real run inserted them in.
      expect(order(personAccountGraph(link('Case', 'CaseComment')))).toEqual([
        'Account',
        'Contact',
        'Case',
        'CaseComment',
      ]);
    });

    it('takes no order from it where required edges set the rest of the order', () => {
      expect(order(personAccountGraph(link('Case', 'CaseComment', true)))).toEqual([
        'Account',
        'Contact',
        'Case',
        'CaseComment',
      ]);
    });

    it('takes no order from it, required as its field reads', () => {
      // A field no write sets is filled by the platform, nillable or not: the
      // child never waits for its parent through it.
      const graph = makeGraph(
        ['Line__c', 'Header__c'].map((n) => makeNode(n)),
        [{ ...link('Line__c', 'Header__c', true), settable: false }, link('Header__c', 'Line__c')],
      );

      expect(order(graph)).toEqual(['Header__c', 'Line__c']);
    });
  });

  describe('a lookup only an insert sets', () => {
    // An email's case: createable, not updateable. Written before the case,
    // the email kept it empty for good: the second pass, which fills the
    // others in by an update, cannot.
    const insertOnly = (parent: string, child: string): ForgeGraphEdge => ({
      ...link(parent, child),
      insertOnly: true,
    });

    it('writes its record first in a cycle of optional lookups the graph met the other way round', () => {
      // The case points back at the email it came from, a lookup an update
      // can set: left empty at insert, the second pass fills it in.
      const graph = makeGraph(
        ['EmailMessage', 'Case'].map((n) => makeNode(n)),
        [insertOnly('Case', 'EmailMessage'), link('EmailMessage', 'Case')],
      );

      expect(order(graph)).toEqual(['Case', 'EmailMessage']);
    });

    it('writes its record first where the optional lookups tie', () => {
      // P waits for Z, which a cycle of required lookups holds up; C waits for
      // P through the lookup only an insert sets. Counted alike, C came first.
      const graph = makeGraph(
        ['C', 'P', 'Z', 'Y'].map((n) => makeNode(n)),
        [insertOnly('P', 'C'), link('Z', 'P'), link('Y', 'Z', true), link('Z', 'Y', true)],
      );

      const written = order(graph);

      expect(written.indexOf('P')).toBeLessThan(written.indexOf('C'));
    });

    it('gives way to a required lookup against it', () => {
      // A cannot be written without B; B's lookup at A is the one only an
      // insert sets. A goes second whatever, and that lookup stays empty.
      const graph = makeGraph(
        ['A', 'B'].map((n) => makeNode(n)),
        [link('B', 'A', true), insertOnly('A', 'B')],
      );

      expect(order(graph)).toEqual(['B', 'A']);
    });

    it('gives up one such lookup, not two, in a cycle where every object has one parent to wait for', () => {
      // The visit and the report name each other at insert alone, so one of
      // the two lookups is lost whatever the order; the photo names the
      // report the same way, and the visit points back at the photo. Each has
      // one such parent to wait for: the photo, met first, went first and
      // lost its report, which the order below fills.
      const graph = makeGraph(
        ['Photo__c', 'Visit__c', 'Report__c'].map((n) => makeNode(n)),
        [
          insertOnly('Visit__c', 'Report__c'),
          insertOnly('Report__c', 'Visit__c'),
          insertOnly('Report__c', 'Photo__c'),
          link('Photo__c', 'Visit__c'),
        ],
      );

      expect(order(graph)).toEqual(['Report__c', 'Photo__c', 'Visit__c']);
    });

    it('gives up one such lookup, not two, where optional lookups tie more objects than are weighed at once', () => {
      // The same three objects, in a ring of optional lookups of twenty.
      const ring = Array.from({ length: 17 }, (_, i) => `Ring${i}__c`);
      const all = ['Photo__c', 'Visit__c', 'Report__c', ...ring];
      const graph = makeGraph(
        all.map((n) => makeNode(n)),
        [
          ...all.map((name, i) => link(name, all[(i + 1) % all.length])),
          insertOnly('Visit__c', 'Report__c'),
          insertOnly('Report__c', 'Visit__c'),
          insertOnly('Report__c', 'Photo__c'),
        ],
      );

      const written = order(graph);

      expect(written.indexOf('Report__c')).toBeLessThan(written.indexOf('Photo__c'));
      expect(written).toHaveLength(all.length);
    });

    it('counts no lookup at an object the run leaves out', () => {
      // The report is unchecked: nothing of it is written, so the lookups at
      // it order nothing, and the visit goes before the photo that names it.
      const graph = makeGraph(
        [makeNode('Photo__c'), makeNode('Visit__c'), makeNode('Report__c', { included: false })],
        [
          insertOnly('Visit__c', 'Photo__c'),
          link('Photo__c', 'Visit__c'),
          insertOnly('Report__c', 'Visit__c'),
          insertOnly('Visit__c', 'Report__c'),
        ],
      );

      const written = order(graph);

      expect(written.indexOf('Visit__c')).toBeLessThan(written.indexOf('Photo__c'));
    });
  });
});

describe('what the fields say of the edges', () => {
  const field = (
    name: string,
    target: string,
    flags: Pick<FieldInfo, 'createable' | 'updateable'>,
  ): FieldInfo => ({
    name,
    queryable: true,
    isReference: true,
    referenceTo: [target],
    ...flags,
  });
  const contactToAccount: ForgeGraphEdge = {
    sourceObject: 'Contact',
    targetObject: 'Account',
    relationshipName: 'PersonContactId',
    type: 'lookup',
  };
  // The contact met first, as discovery meets it from one of its cases.
  const graph = makeGraph(
    [makeNode('Contact'), makeNode('Account')],
    [LOOKUP_EDGE, contactToAccount],
  );

  it('marks an edge whose every lookup of the child naming the parent no write can set', () => {
    // An account at the edge of discovery: the contact's list of its children
    // named the pair, which cannot say whether the account's field is set.
    const said = withWhatTheFieldsSayOfEdges(
      graph,
      new Map([
        [
          'Account',
          [field('PersonContactId', 'Contact', { createable: false, updateable: false })],
        ],
      ]),
    );

    expect(said.edges).toEqual([LOOKUP_EDGE, { ...contactToAccount, settable: false }]);
    expect(sortNodesForWriting(said).map((n) => n.objectApiName)).toEqual(['Account', 'Contact']);
  });

  it('leaves an edge one field of the child naming the parent can set, and clears the mark of one discovery made', () => {
    const marked = makeGraph(graph.nodes, [LOOKUP_EDGE, { ...contactToAccount, settable: false }]);

    const said = withWhatTheFieldsSayOfEdges(
      marked,
      new Map([
        [
          'Account',
          [
            field('PersonContactId', 'Contact', { createable: false, updateable: false }),
            field('Key_Contact__c', 'Contact', { createable: true, updateable: true }),
          ],
        ],
      ]),
    );

    expect(said.edges).toEqual([LOOKUP_EDGE, contactToAccount]);
  });

  it('leaves the edges of a child whose fields it is not given, and hands the graph back as it came', () => {
    expect(withWhatTheFieldsSayOfEdges(graph, new Map())).toBe(graph);
  });

  it('marks an edge with a lookup of the child only an insert sets, and clears the mark when none is', () => {
    const caseToEmail: ForgeGraphEdge = {
      sourceObject: 'Case',
      targetObject: 'EmailMessage',
      relationshipName: 'EmailMessages',
      type: 'lookup',
    };
    const emails = makeGraph([makeNode('EmailMessage'), makeNode('Case')], [caseToEmail]);

    const said = withWhatTheFieldsSayOfEdges(
      emails,
      new Map([
        ['EmailMessage', [field('ParentId', 'Case', { createable: true, updateable: false })]],
      ]),
    );
    const cleared = withWhatTheFieldsSayOfEdges(
      said,
      new Map([
        ['EmailMessage', [field('ParentId', 'Case', { createable: true, updateable: true })]],
      ]),
    );

    expect(said.edges).toEqual([{ ...caseToEmail, insertOnly: true }]);
    expect(cleared.edges).toEqual([caseToEmail]);
  });
});

describe('the catalog write order', () => {
  const nodes = (...names: string[]) => names.map((name) => makeNode(name));
  const lineEdge = (parent: string, child: string, required = false): ForgeGraphEdge => ({
    sourceObject: parent,
    targetObject: child,
    relationshipName: `${parent}To${child}`,
    type: 'lookup',
    required,
  });

  it('writes products and selling models, their options, prices and then lines, whatever order discovery met them in', () => {
    // Two levels around an opportunity: the lines, the price and the product
    // at the edge of the graph, unwalked, with no edge between them.
    const graph = makeGraph(
      nodes(
        'Opportunity',
        'Quote',
        'ProductSellingModel',
        'QuoteLineItem',
        'OrderItem',
        'PricebookEntry',
        'Pricebook2',
        'ProductSellingModelOption',
        'Product2',
      ),
      [lineEdge('Opportunity', 'Quote'), lineEdge('Quote', 'QuoteLineItem', true)],
    );
    const objects = new Set(graph.nodes.map((n) => n.objectApiName));

    const order = sortNodesForWriting(
      graph,
      catalogWriteEdges(objects, ['QuoteLineItem', 'OrderItem']),
    ).map((n) => n.objectApiName);

    const before = (a: string, b: string): boolean => order.indexOf(a) < order.indexOf(b);
    expect(before('Product2', 'ProductSellingModelOption')).toBe(true);
    expect(before('ProductSellingModel', 'ProductSellingModelOption')).toBe(true);
    expect(before('ProductSellingModelOption', 'PricebookEntry')).toBe(true);
    expect(before('Pricebook2', 'PricebookEntry')).toBe(true);
    expect(before('PricebookEntry', 'QuoteLineItem')).toBe(true);
    expect(before('PricebookEntry', 'OrderItem')).toBe(true);
    expect(before('Quote', 'QuoteLineItem')).toBe(true);
  });

  it('orders only the objects the run writes', () => {
    const edges = catalogWriteEdges(new Set(['Product2', 'PricebookEntry', 'OrderItem']), [
      'OrderItem',
      'QuoteLineItem',
    ]);

    expect(edges.map((e) => `${e.sourceObject}>${e.targetObject}`)).toEqual([
      'Product2>PricebookEntry',
      'PricebookEntry>OrderItem',
    ]);
    expect(edges.every((e) => e.required === true)).toBe(true);
  });
});

describe('seedOwnIds / seedScopeCache', () => {
  it('registers only string Id values', () => {
    const cache = new RecordScopeCache();
    seedOwnIds(cache, 'Account', [{ Id: '001A' }, { Id: 42 }, { Name: 'NoId' }, { Id: '001B' }]);
    expect([...(cache.get('Account') ?? [])]).toEqual(['001A', '001B']);
  });

  it('propagates FK values to their target objects for multi-hop scoping', () => {
    const cache = new RecordScopeCache();
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'AccountId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account'],
      },
      {
        name: 'WhatId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account', 'Opportunity'],
      },
      { name: 'NoTarget__c', queryable: true, createable: true, isReference: true },
    ];
    seedScopeCache(cache, 'Case', [{ Id: '500A', AccountId: '001A', WhatId: '006O' }], fields);

    expect(cache.has('Case')).toBe(true);
    expect([...(cache.get('Account') ?? [])].sort()).toEqual(['001A', '006O']);
    expect([...(cache.get('Opportunity') ?? [])]).toEqual(['006O']);
    expect(cache.has('NoTarget__c')).toBe(false);
  });

  it('settles the scope of the object it read: its self-lookup names a row kept out of scope', () => {
    const cache = new RecordScopeCache();
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'ParentId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account'],
      },
    ];
    seedScopeCache(cache, 'Account', [{ Id: '001A', ParentId: '001P' }], fields);

    expect([...(cache.get('Account') ?? [])]).toEqual(['001A', '001P']);
    expect([...(cache.scopeOf('Account') ?? [])]).toEqual(['001A']);
  });

  it('leaves the scope open for a read to be done again: every id met until then is in it', () => {
    const cache = new RecordScopeCache();
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'Pricebook2Id',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Pricebook2'],
      },
    ];
    seedScopeCache(cache, 'PricebookEntry', [{ Id: '01uA', Pricebook2Id: '01sA' }], fields, {
      settle: false,
    });
    cache.add('PricebookEntry', ['01uB']);

    expect(cache.isRead('PricebookEntry')).toBe(false);
    expect([...(cache.scopeOf('PricebookEntry') ?? [])]).toEqual(['01uA', '01uB']);
    expect([...(cache.get('Pricebook2') ?? [])]).toEqual(['01sA']);
  });

  it('puts an id a lookup naming several objects holds in scope for the one its key prefix names', () => {
    // An email related to a quote, by a lookup that can name a calculation
    // procedure as well: taken for one, the quote's id was asked of every
    // calculation procedure, and of their versions, in statements that could
    // only come back empty.
    const cache = new RecordScopeCache();
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'RelatedToId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Opportunity', 'Quote', 'CalculationProcedure'],
      },
    ];
    seedScopeCache(
      cache,
      'EmailMessage',
      [
        { Id: '02sA', RelatedToId: '0Q0Q' },
        { Id: '02sB', RelatedToId: '006O' },
      ],
      fields,
      {
        keyPrefixes: new Map([
          ['Opportunity', '006'],
          ['Quote', '0Q0'],
          ['CalculationProcedure', '0mc'],
        ]),
      },
    );

    expect([...(cache.get('Quote') ?? [])]).toEqual(['0Q0Q']);
    expect([...(cache.get('Opportunity') ?? [])]).toEqual(['006O']);
    expect(cache.has('CalculationProcedure')).toBe(false);
  });
});

describe('objectsOfId', () => {
  const prefixes = new Map([
    ['Opportunity', '006'],
    ['Quote', '0Q0'],
  ]);

  it('names the one object a lookup names, whatever the id', () => {
    expect(objectsOfId('0Q0Q', ['Account'], prefixes)).toEqual(['Account']);
  });

  it('names the object whose key prefix the id carries, among those a lookup names', () => {
    expect(objectsOfId('0Q0Q', ['Opportunity', 'Quote', 'Order'], prefixes)).toEqual(['Quote']);
  });

  it('names each object whose prefix is not known when none known carries the id', () => {
    // A user's id, where neither users nor leads have been read or described:
    // it can be either, and not an opportunity.
    expect(objectsOfId('005U', ['Opportunity', 'Lead', 'User'], prefixes)).toEqual([
      'Lead',
      'User',
    ]);
  });

  it('names none when every object named has another prefix', () => {
    expect(objectsOfId('005U', ['Opportunity', 'Quote'], prefixes)).toEqual([]);
  });
});

describe('the catalog a copy follows wherever discovery stopped', () => {
  it('names the catalog objects a graph does not hold, and none it holds or leaves out', () => {
    const graph = makeGraph([
      makeNode('Opportunity'),
      makeNode('Pricebook2'),
      makeNode('ProductSellingModel', { included: false }),
    ]);

    expect([...catalogBeyond(graph)]).toEqual([
      'PricebookEntry',
      'Product2',
      'ProductSellingModelOption',
      'ProductCategory',
      'ProductCatalog',
    ]);
  });

  it('leaves out the node of an object excluded by name that discovery reached, and no other', () => {
    const graph = makeGraph([
      makeNode('Opportunity'),
      makeNode('OpportunityLineItem'),
      makeNode('PricebookEntry'),
    ]);

    const chosen = withObjectsLeftOut(graph, new Set(['PricebookEntry', 'OrderItem']));

    expect(chosen.nodes.map((n) => [n.objectApiName, n.included])).toEqual([
      ['Opportunity', true],
      ['OpportunityLineItem', true],
      ['PricebookEntry', false],
    ]);
    expect(graph.nodes.every((n) => n.included)).toBe(true);
  });

  it('names none the user left out by name, whether the graph holds it or not', () => {
    const graph = makeGraph([makeNode('Opportunity'), makeNode('Pricebook2')]);

    expect([...catalogBeyond(graph, new Set(['PricebookEntry', 'Pricebook2']))]).toEqual([
      'Product2',
      'ProductSellingModel',
      'ProductSellingModelOption',
      'ProductCategory',
      'ProductCatalog',
    ]);
  });

  it('follows a lookup the rows cannot go without, as the describe or the platform has it', () => {
    expect(followsToItsParent('PricebookEntry', { name: 'Product2Id', nillable: false })).toBe(
      true,
    );
    // Nullable in the describe, and refused at insert without it.
    expect(
      followsToItsParent('OpportunityLineItem', { name: 'PricebookEntryId', nillable: true }),
    ).toBe(true);
    expect(followsToItsParent('Opportunity', { name: 'Pricebook2Id', nillable: true })).toBe(false);
  });

  it('follows the selling model of a price, and of nothing else', () => {
    expect(
      followsToItsParent('PricebookEntry', { name: 'ProductSellingModelId', nillable: true }),
    ).toBe(true);
    expect(followsToItsParent('OrderItem', { name: 'ProductSellingModelId', nillable: true })).toBe(
      false,
    );
  });
});
