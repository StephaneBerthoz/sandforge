import { describe, it, expect, vi } from 'vitest';
import type { SyncMatchedObject, SyncObjectConfig } from '@sandforge/shared';
import { linksWithMatched, matchParents, type MatchedParentsInput } from './matchedParents.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

const site: SyncObjectConfig = {
  objectApiName: 'Site__c',
  operation: 'upsert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
};
const REGION: SyncMatchedObject = { objectApiName: 'Region__c', matchKey: ['Code__c'] };
const S = (n: number) => `a02SR${String(n).padStart(10, '0')}AAA`;
const T = (n: number) => `a02TG${String(n).padStart(10, '0')}AAA`;

const describeTarget = async (name: string) =>
  targetWriteFieldsOf({
    name,
    fields: [
      { name: 'Id', type: 'id', filterable: true },
      { name: 'Code__c', type: 'string', filterable: true },
      // Read and never written, a formula finds a record as another field does.
      { name: 'Label__c', type: 'string', filterable: true, calculated: true },
      { name: 'Notes__c', type: 'textarea', filterable: false },
    ],
  });

function input(over: Partial<MatchedParentsInput> = {}): MatchedParentsInput {
  return {
    matched: [REGION],
    objects: [site],
    lookups: new Map([['Site__c', [{ field: 'Region__c', referenceTo: ['Region__c'] }]]]),
    readSource: async () => [],
    query: async () => [],
    describeTarget,
    transform: (record) => record,
    ...over,
  };
}

describe('matchParents', () => {
  it('reads nothing for a run that matches no object, nor of one no lookup names', async () => {
    const readSource = vi.fn(async () => []);
    const query = vi.fn(async () => []);

    expect(await matchParents(input({ matched: [], readSource, query }))).toEqual({
      pairs: new Map(),
      outcomes: [],
    });
    const none = await matchParents(input({ lookups: new Map(), readSource, query }));

    expect(none.outcomes).toMatchObject([{ named: 0, found: 0 }]);
    expect(readSource).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  // Its key stands for nothing then: a field missing in the target refused the
  // whole run, for an object the run had no use for.
  it('asks nothing of the key of an object no lookup names', async () => {
    const describe = vi.fn(describeTarget);
    const matched = [{ ...REGION, matchKey: ['Missing__c'] }];
    const none = {
      objectApiName: 'Region__c',
      matchKey: ['Missing__c'],
      named: 0,
      found: 0,
      notFound: 0,
      ambiguous: 0,
      empty: 0,
    };

    const unnamed = await matchParents(
      input({ lookups: new Map(), matched, describeTarget: describe }),
    );
    // Lookups at it there are, and each of them is empty.
    const empty = await matchParents(
      input({ matched, readSource: async () => [{ Region__c: null }], describeTarget: describe }),
    );

    expect(unnamed.outcomes).toEqual([none]);
    expect(empty.outcomes).toEqual([none]);
    expect(describe).not.toHaveBeenCalled();
  });

  it('gives two records of the source that hold one key the same record of the target', async () => {
    const { pairs, outcomes } = await matchParents(
      input({
        readSource: async (soql) =>
          soql.includes('FROM Site__c')
            ? [{ Region__c: S(1) }, { Region__c: S(2) }, { Region__c: S(3) }]
            : [
                { Id: S(1), Code__c: 'N-1' },
                { Id: S(2), Code__c: 'n-1' },
                { Id: S(3), Code__c: null },
              ],
        query: async () => [{ Id: T(1), Code__c: 'N-1' }],
      }),
    );

    expect(pairs.get('Region__c')).toEqual([
      [S(1), T(1)],
      [S(2), T(1)],
    ]);
    expect(outcomes).toEqual([
      {
        objectApiName: 'Region__c',
        matchKey: ['Code__c'],
        named: 3,
        found: 2,
        notFound: 0,
        ambiguous: 0,
        empty: 1,
      },
    ]);
  });

  it('reads the keys a few hundred at a time, within the filter of the object', async () => {
    const statements: string[] = [];
    await matchParents(
      input({
        matched: [{ ...REGION, where: "Active__c = true OR Code__c = 'X'" }],
        readSource: async (soql) => {
          statements.push(soql);
          return soql.includes('FROM Site__c')
            ? Array.from({ length: 450 }, (_, n) => ({ Region__c: S(n) }))
            : [];
        },
      }),
    );

    expect(statements.slice(1)).toHaveLength(3);
    for (const soql of statements.slice(1)) {
      expect(soql).toMatch(/ WHERE Id IN \([^)]*\) AND \(Active__c = true OR Code__c = 'X'\)$/);
    }
  });

  // One that closes the parenthesis it is put in read past the ids asked for.
  it('refuses a filter that does more than filter, before it reads anything by it', async () => {
    const statements: string[] = [];

    await expect(
      matchParents(
        input({
          matched: [{ ...REGION, where: 'Active__c = true) OR (Id != null' }],
          readSource: async (soql) => {
            statements.push(soql);
            return soql.includes('FROM Site__c') ? [{ Region__c: S(1) }] : [];
          },
        }),
      ),
    ).rejects.toThrow(/Region__c records .*Invalid SOQL WHERE clause.*nothing was written/);
    expect(statements.filter((soql) => soql.includes('FROM Region__c'))).toEqual([]);
  });

  it('reads the key through the renames and the rules of the object', async () => {
    const asked: string[] = [];
    await matchParents(
      input({
        matched: [
          {
            ...REGION,
            fieldMappings: [{ sourceField: 'Zone__c', targetField: 'Code__c', type: 'rename' }],
          },
        ],
        readSource: async (soql) =>
          soql.includes('FROM Site__c') ? [{ Region__c: S(1) }] : [{ Id: S(1), Zone__c: 'old' }],
        transform: (record) => ({ ...record, Code__c: record.Code__c === 'old' ? 'new' : '' }),
        query: async (soql) => {
          asked.push(soql);
          return [];
        },
      }),
    );

    expect(asked).toEqual(["SELECT Id, Code__c FROM Region__c WHERE Code__c IN ('new')"]);
  });

  it('matches on a formula, and refuses a field no read can filter on, naming what to change', async () => {
    const readSource = async (soql: string) =>
      soql.includes('FROM Site__c') ? [{ Region__c: S(1) }] : [];
    await expect(
      matchParents(input({ readSource, matched: [{ ...REGION, matchKey: ['Label__c'] }] })),
    ).resolves.toMatchObject({ outcomes: [{ matchKey: ['Label__c'] }] });
    await expect(
      matchParents(input({ readSource, matched: [{ ...REGION, matchKey: ['Notes__c'] }] })),
    ).rejects.toThrow(/Region__c is matched on Notes__c, .*Match it on another field/);
  });

  it('finds nothing more once the run is cancelled', async () => {
    const readSource = vi.fn(async () => []);

    const stopped = await matchParents(input({ readSource, cancelled: () => true }));

    expect(stopped.outcomes).toEqual([]);
    expect(readSource).not.toHaveBeenCalled();
  });
});

describe('linksWithMatched', () => {
  it('puts what the target holds now over what an earlier run kept', () => {
    const links = linksWithMatched(
      new Map([
        [S(1).slice(0, 15), T(8)],
        [S(5).slice(0, 15), T(5)],
      ]),
      { pairs: new Map([['Region__c', [[S(1), T(1)]]]]) },
    );

    expect(links && Object.fromEntries(links)).toEqual({
      [S(1).slice(0, 15)]: T(1),
      [S(5).slice(0, 15)]: T(5),
    });
    expect(linksWithMatched(undefined, { pairs: new Map() })).toBeUndefined();
  });
});
