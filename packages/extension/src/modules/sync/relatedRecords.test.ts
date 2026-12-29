import { describe, it, expect, vi } from 'vitest';
import type { SyncMatchedObject, SyncObjectConfig } from '@sandforge/shared';
import { narrowedReads, readsRelatedOnly, relatedRecordsOf } from './relatedRecords.js';
import type { WriteLookup } from './syncWriteOrder.js';
import { sourceReadWhere } from './SyncDelta.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

type Row = Record<string, unknown>;

const object = (
  objectApiName: string,
  extra: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...extra,
});

const at = (field: string, ...referenceTo: string[]): WriteLookup => ({ field, referenceTo });

const LOOKUPS: ReadonlyMap<string, readonly WriteLookup[]> = new Map([
  ['Account', [at('ParentId', 'Account'), at('OwnerId', 'User')]],
  ['Contact', [at('AccountId', 'Account'), at('OwnerId', 'User')]],
  ['Case', [at('AccountId', 'Account'), at('ContactId', 'Contact')]],
  ['Region__c', []],
]);

/** Two accounts of the filter, their parent, and an account no record of the run touches. */
const SOURCE: Readonly<Record<string, Row[]>> = {
  Account: [
    { Id: '001SR0000000001AAA', Industry: 'Energy', ParentId: '001SR0000000003AAA' },
    { Id: '001SR0000000002AAA', Industry: 'Energy', ParentId: null },
    { Id: '001SR0000000003AAA', Industry: 'Media', ParentId: '001SR0000000004AAA' },
    { Id: '001SR0000000004AAA', Industry: 'Media', ParentId: null },
    { Id: '001SR0000000005AAA', Industry: 'Media', ParentId: null },
  ],
  Contact: [
    { Id: '003SR0000000001AAA', AccountId: '001SR0000000001AAA', Active__c: 'yes' },
    { Id: '003SR0000000002AAA', AccountId: '001SR0000000002AAA', Active__c: 'no' },
    { Id: '003SR0000000003AAA', AccountId: '001SR0000000003AAA', Active__c: 'yes' },
    { Id: '003SR0000000005AAA', AccountId: '001SR0000000005AAA', Active__c: 'yes' },
  ],
  Case: [
    { Id: '500SR0000000001AAA', AccountId: null, ContactId: '003SR0000000001AAA' },
    { Id: '500SR0000000002AAA', AccountId: '001SR0000000005AAA', ContactId: null },
    {
      Id: '500SR0000000003AAA',
      AccountId: '001SR0000000002AAA',
      ContactId: '003SR0000000005AAA',
    },
  ],
  Region__c: [{ Id: 'a02SR0000000001AAA' }],
};

/** The source, answering a filter of `=` and `IN` clauses joined by AND, to `bound` rows. */
function sourceOf(bound = Number.POSITIVE_INFINITY) {
  const statements: string[] = [];
  const read = vi.fn(async (soql: string): Promise<Row[]> => {
    statements.push(soql);
    const [, columns, name, where = ''] =
      /^SELECT (.+?) FROM (\w+)(?: WHERE (.+))?$/.exec(soql) ?? [];
    if (!name) throw new Error(`unread statement ${soql}`);
    const lists = [...where.matchAll(/(\w+) IN \(([^)]*)\)/g)].map(([, field, list]) => ({
      field,
      values: new Set([...list.matchAll(/'([^']*)'/g)].map(([, value]) => value)),
    }));
    const equals = [...where.matchAll(/(\w+) = '([^']*)'/g)];
    return (SOURCE[name] ?? [])
      .filter((row) => lists.every(({ field, values }) => values.has(String(row[field]))))
      .filter((row) => equals.every(([, field, value]) => row[field] === value))
      .slice(0, bound)
      .map((row) => Object.fromEntries(columns.split(', ').map((c) => [c, row[c]])));
  });
  return { read, statements };
}

const energy = object('Account', { where: "Industry = 'Energy'" });
const contacts = object('Contact', { relatedOnly: true });
const cases = object('Case', { relatedOnly: true });

const find = (
  objects: SyncObjectConfig[],
  extra: {
    matched?: SyncMatchedObject[];
    bound?: number;
    source?: ReturnType<typeof sourceOf>;
  } = {},
) =>
  relatedRecordsOf({
    config: { objects, ...(extra.matched ? { matched: extra.matched } : {}) },
    lookups: LOOKUPS,
    readSource: (extra.source ?? sourceOf(extra.bound)).read,
    describeTarget: async (name) =>
      targetWriteFieldsOf({
        name,
        createable: true,
        updateable: true,
        fields: (LOOKUPS.get(name) ?? []).map(({ field, referenceTo }) => ({
          name: field,
          type: 'reference',
          createable: true,
          updateable: true,
          filterable: true,
          referenceTo: [...referenceTo],
        })),
      }),
    ...(extra.bound === undefined ? {} : { bound: extra.bound }),
  });

describe('relatedRecordsOf', () => {
  it('finds what hangs from the records a filter chose, and what hangs from those', async () => {
    const { ids, outcomes } = await find([energy, contacts, cases]);

    // The contact of an account no filter chose comes with the case that names it.
    expect(ids.get('Contact')).toEqual([
      '003SR0000000001AAA',
      '003SR0000000002AAA',
      '003SR0000000005AAA',
    ]);
    expect(ids.get('Case')).toEqual(['500SR0000000003AAA', '500SR0000000001AAA']);
    expect(outcomes).toEqual([
      { objectApiName: 'Contact', records: 3 },
      { objectApiName: 'Case', records: 2 },
    ]);
  });

  it('finds the parents the records read name, up to the top, and nothing else that hangs from them', async () => {
    const accounts = object('Account', { relatedOnly: true });
    const { ids } = await find([
      accounts,
      object('Contact', { where: "Active__c = 'yes'" }),
      cases,
    ]);

    expect(ids.get('Account')).toEqual([
      '001SR0000000001AAA',
      '001SR0000000002AAA',
      '001SR0000000003AAA',
      '001SR0000000005AAA',
      // The parent of the third, itself found on the way up.
      '001SR0000000004AAA',
    ]);
    // The second case hangs from an account a contact names, not from a contact.
    expect(ids.get('Case')).toEqual(['500SR0000000001AAA', '500SR0000000003AAA']);
  });

  it('keeps to the filter of the object itself', async () => {
    const { ids } = await find([energy, { ...contacts, where: "Active__c = 'yes'" }]);

    expect(ids.get('Contact')).toEqual(['003SR0000000001AAA']);
  });

  it('reads whole an object no lookup ties to another, and says so', async () => {
    const source = sourceOf();
    const { ids, outcomes } = await find([energy, object('Region__c', { relatedOnly: true })], {
      source,
    });

    expect(ids.has('Region__c')).toBe(false);
    expect(outcomes).toEqual([{ objectApiName: 'Region__c', records: 0, unrelated: true }]);
    expect(source.statements).toEqual([]);
  });

  // Every record of the org belongs to a user: followed, one owner was the whole org.
  it('follows no lookup at a user, and goes through an object the run only matches', async () => {
    const { ids } = await find([contacts, cases], {
      matched: [
        { objectApiName: 'User', matchKey: ['Username'] },
        { objectApiName: 'Account', matchKey: ['Name'], where: "Industry = 'Energy'" },
      ],
    });

    expect(ids.get('Contact')).toEqual([
      '003SR0000000001AAA',
      '003SR0000000002AAA',
      '003SR0000000005AAA',
    ]);
  });

  it('stops at the bound of a read, and says some were left out', async () => {
    const { outcomes } = await find([object('Account'), contacts], { bound: 2 });

    expect(outcomes).toEqual([{ objectApiName: 'Contact', records: 2, cut: true }]);
  });

  // The accounts past it were not searched: a delta run, which reads few of
  // them, said nothing of the contacts it left out.
  it('says some were left out when the bound stopped the read of what they hang from', async () => {
    const source = sourceOf();
    source.read.mockImplementationOnce(async () => [{ Id: '001SR0000000001AAA' }]);
    const { outcomes, searched, raisable } = await find([object('Account'), contacts, cases], {
      bound: 1,
      source,
    });

    expect(outcomes.map(({ objectApiName, cut }) => [objectApiName, cut])).toEqual([
      ['Contact', true],
      ['Case', true],
    ]);
    expect(searched.map(({ name, cut }) => [name, cut])).toEqual([
      ['Account', true],
      ['Contact', true],
      ['Case', true],
    ]);
    expect(raisable).toBe(true);
  });

  it('asks 200 ids a statement', async () => {
    const source = sourceOf();
    const accounts = Array.from({ length: 450 }, (_, n) => ({
      Id: `001SR0000${String(n).padStart(6, '0')}AAA`,
    }));
    source.read.mockImplementationOnce(async () => accounts);
    await find([energy, contacts], { source });

    const asked = source.statements.filter((soql) => soql.includes('AccountId IN ('));
    expect(asked.map((soql) => soql.split("', '").length)).toEqual([200, 200, 50]);
  });

  it('names the object whose read failed, and says nothing was written', async () => {
    const source = sourceOf();
    source.read.mockImplementation(async (soql) => {
      if (soql.includes('FROM Contact')) throw new Error('QUERY_TIMEOUT');
      return [{ Id: '001SR0000000001AAA' }];
    });

    await expect(find([energy, contacts], { source })).rejects.toThrow(
      'The Contact records related to those of the other objects could not be read from the ' +
        'source (QUERY_TIMEOUT), so nothing was written.',
    );
  });
});

describe('narrowedReads', () => {
  it('asks each read of the object for the related records alone, and leaves the others', async () => {
    const where: Array<string | undefined> = [];
    const answer = async (_org: string, o: SyncObjectConfig, read?: { among?: string }) => {
      where.push(sourceReadWhere(o.where, undefined, read?.among));
      return [{ Id: o.objectApiName }];
    };
    const reads = narrowedReads(
      {
        ids: new Map([['Contact', ['003SR0000000001AAA', '003SR0000000002AAA']]]),
        outcomes: [{ objectApiName: 'Contact', records: 2, cut: true }],
        searched: [],
        raisable: false,
      },
      {
        querySource: answer,
        countSource: async () => 900,
        countPersonAccounts: async (_object, read) => (read?.among ? 1 : 7),
        readSourceIds: async () => ['every'],
      },
    );
    const onBoundReached = vi.fn();

    await reads.querySource(
      'src',
      { ...contacts, where: "A__c = 'x' OR B__c = 'y'" },
      {
        onBoundReached,
      },
    );
    await reads.querySource('src', energy);

    expect(where).toEqual([
      "Id IN ('003SR0000000001AAA', '003SR0000000002AAA') AND (A__c = 'x' OR B__c = 'y')",
      "Industry = 'Energy'",
    ]);
    expect(onBoundReached.mock.calls).toEqual([[false]]);
    expect(await reads.countSource?.('src', contacts)).toBe(2);
    expect(await reads.countSource?.('src', energy)).toBe(900);
    expect(await reads.countPersonAccounts?.(contacts)).toBe(1);
    expect(await reads.readSourceIds?.(contacts)).toEqual([
      '003SR0000000001AAA',
      '003SR0000000002AAA',
    ]);
    expect(await reads.readSourceIds?.(energy)).toEqual(['every']);
  });

  it('keeps, of an object asked for within a narrower filter than its own, the related records it takes', async () => {
    const asked: string[] = [];
    const reads = narrowedReads(
      {
        ids: new Map([['Contact', ['003SR0000000001AAA', '003SR0000000002AAA']]]),
        outcomes: [{ objectApiName: 'Contact', records: 2 }],
        searched: [],
        raisable: false,
      },
      {
        querySource: async () => [],
        readSourceIds: async ({ where }) => {
          asked.push(where ?? '');
          return ['003SR0000000002', '003SR0000000009AAA'];
        },
      },
    );

    const persons = { ...contacts, where: 'IsPersonAccount = true' };
    expect(await reads.readSourceIds?.(persons)).toEqual(['003SR0000000002']);
    expect(asked).toEqual(['IsPersonAccount = true']);
  });

  it('is asked of a configuration that reads an object so', () => {
    expect(readsRelatedOnly({ objects: [energy, contacts] })).toBe(true);
    expect(readsRelatedOnly({ objects: [energy] })).toBe(false);
  });
});
