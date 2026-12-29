import { describe, expect, it, vi } from 'vitest';
import {
  lookupsFetchedThrough,
  objectFetchedFor,
  withParentsFetched,
  type LookupField,
  type ParentsOfARun,
} from './parentsFetched.js';

const text = (name: string): LookupField => ({ name, isReference: false });
const lookup = (
  name: string,
  referenceTo: string[],
  over: Partial<LookupField> = {},
): LookupField => ({ name, isReference: true, referenceTo, nillable: false, ...over });

const FIELDS: Record<string, LookupField[]> = {
  Account: [text('Name')],
  Contact: [text('LastName'), lookup('AccountId', ['Account'])],
  // Its own parent, one it may leave empty, its record type and its owner bring none.
  Contract: [
    lookup('AccountId', ['Account']),
    lookup('ParentId', ['Contract']),
    lookup('Pricebook2Id', ['Pricebook2'], { nillable: true }),
    lookup('RecordTypeId', ['RecordType']),
    lookup('OwnerId', ['User']),
  ],
  Note__c: [lookup('About__c', ['Case', 'Opportunity', 'Contact'])],
};

/** A run that copies missing parents, the target holding the records of `held` already. */
function runHolding(held: string[] = [], expandOrphanParents = true, most = 20): ParentsOfARun {
  return {
    sourceOrgId: 'src',
    config: { expandOrphanParents, maxOrphanParentExpansions: most },
    remapper: { get: (id) => (held.includes(id) ? `new ${id}` : undefined) },
    leftToThePlatform: { has: (id) => id === '001-platform' },
  };
}

const describeSource = async (_org: string, object: string): Promise<LookupField[]> =>
  FIELDS[object] ?? [];
/** The object of an id, by its prefix, as the run's describes tell it. */
const objectOf = vi.fn(async (id: string, candidates: readonly string[]) =>
  candidates.find((name) => name === { '500': 'Case', '006': 'Opportunity' }[id.slice(0, 3)]),
);

/** The parents told of each object, by its name. */
async function toldOf(
  objects: Parameters<typeof withParentsFetched>[0],
  run = runHolding(),
  describe = describeSource,
): Promise<Record<string, readonly string[] | undefined>> {
  const told = await withParentsFetched(objects, run, describe, objectOf);
  return Object.fromEntries(told.map((o) => [o.objectApiName, o.mayFetch]));
}

describe('the lookups a missing parent is copied through', () => {
  it('are those a row may not leave empty, its record type aside', () => {
    expect(lookupsFetchedThrough(FIELDS.Contract).map((f) => f.name)).toEqual([
      'AccountId',
      'ParentId',
      'OwnerId',
    ]);
  });

  it('name an object a copy writes, never the row’s own', async () => {
    const [account, own, , , owner] = FIELDS.Contract;
    expect(await objectFetchedFor('Contract', account, '001-1', objectOf)).toBe('Account');
    expect(await objectFetchedFor('Contract', own, '800-1', objectOf)).toBeUndefined();
    expect(await objectFetchedFor('Contract', owner, '005-1', objectOf)).toBeUndefined();
    const [several] = FIELDS.Note__c;
    expect(await objectFetchedFor('Note__c', several, '006-1', objectOf)).toBe('Opportunity');
    expect(await objectFetchedFor('Note__c', several, '006-1', undefined)).toBeUndefined();
  });
});

describe('the parents the gate is told a run may still copy', () => {
  it('are of the rows in hand that name a record the run does not hold', async () => {
    expect(
      await toldOf([
        { objectApiName: 'Account', rows: [] },
        { objectApiName: 'Contact', rows: [{ Id: '003-1', AccountId: '001-2' }] },
      ]),
    ).toEqual({ Account: undefined, Contact: ['Account'] });
  });

  it('are counted once each, and of a counted object as many as its rows', async () => {
    const told = await withParentsFetched(
      [
        { objectApiName: 'Contact', rows: [{ AccountId: '001-1' }, { AccountId: '001-2' }] },
        { objectApiName: 'Contract', rows: [{ AccountId: '001-2' }, { AccountId: '001-3' }] },
        { objectApiName: 'Note__c', rows: [], counted: { rows: 40 } },
      ],
      runHolding(['001-1']),
      describeSource,
      objectOf,
    );
    expect(told.map((o) => o.parents)).toEqual([1, 1, 40]);
  });

  it('are counted by object, each once and no more than the run copies, for the gate to count them', async () => {
    const objects = [
      { objectApiName: 'Contact', rows: [{ AccountId: '001-1' }, { AccountId: '001-2' }] },
      { objectApiName: 'Contract', rows: [{ AccountId: '001-2' }, { AccountId: '001-3' }] },
      { objectApiName: 'Note__c', rows: [{ About__c: '500-1' }] },
    ];
    const missing = async (most: number) =>
      (await withParentsFetched(objects, runHolding([], true, most), describeSource, objectOf)).map(
        (o) => o.missingParents,
      );

    expect(await missing(20)).toEqual([
      [{ objectApiName: 'Account', rows: 2 }],
      [{ objectApiName: 'Account', rows: 1 }],
      [{ objectApiName: 'Case', rows: 1 }],
    ]);
    expect(await missing(2)).toEqual([
      [{ objectApiName: 'Account', rows: 2 }],
      undefined,
      undefined,
    ]);
  });

  it('are at most as many as the run copies, of rows counted rather than read, whose objects are named', async () => {
    const told = await withParentsFetched(
      [
        { objectApiName: 'Contract', rows: [], counted: { rows: 12 } },
        { objectApiName: 'Note__c', rows: [], counted: { rows: 40 } },
      ],
      runHolding(),
      describeSource,
      objectOf,
    );
    expect(told.map((o) => o.parentsUncounted)).toEqual([
      { rows: 12, objects: ['Account'] },
      { rows: 8, objects: ['Case', 'Opportunity', 'Contact'] },
    ]);
    expect(told.map((o) => o.missingParents)).toEqual([undefined, undefined]);
  });

  it('are none when the parent is in hand, in the target, left to the platform, or not named', async () => {
    const rows = [
      { Id: '800-1', AccountId: '001-1' },
      { Id: '800-2', AccountId: '001-held' },
      { Id: '800-3', AccountId: '001-platform' },
      { Id: '800-4', AccountId: null },
    ];
    expect(
      await toldOf(
        [
          { objectApiName: 'Account', rows: [{ Id: '001-1' }] },
          { objectApiName: 'Contract', rows },
        ],
        runHolding(['001-held']),
      ),
    ).toEqual({ Account: undefined, Contract: undefined });
  });

  it('are those of the object an id is of, when the lookup names several', async () => {
    const rows = [{ Id: 'a00-1', About__c: '500-1' }];
    expect(await toldOf([{ objectApiName: 'Note__c', rows }])).toEqual({ Note__c: ['Case'] });
  });

  it('are not of the run’s own objects through a lookup that names several: the row is held back', async () => {
    const rows = [{ Id: 'a00-1', About__c: '500-1' }];
    const cases = { objectApiName: 'Case', rows: [] };
    expect(await toldOf([cases, { objectApiName: 'Note__c', rows }])).toEqual({
      Case: undefined,
      Note__c: undefined,
    });
    const counted = { objectApiName: 'Note__c', rows: [], counted: { rows: 12_000 } };
    expect(await toldOf([cases, { objectApiName: 'Contact', rows: [] }, counted])).toEqual({
      Case: undefined,
      Contact: undefined,
      Note__c: ['Opportunity', 'OpportunityContactRole'],
    });
  });

  it('are every object its lookups name, of an object counted rather than read', async () => {
    expect(
      await toldOf([
        { objectApiName: 'Note__c', rows: [], counted: { rows: 12_000 } },
        { objectApiName: 'Contract', rows: [], counted: { rows: 3 } },
        { objectApiName: 'Contact', rows: [], counted: { rows: 0 } },
      ]),
    ).toEqual({
      Note__c: ['Case', 'Opportunity', 'OpportunityContactRole'],
      Contract: ['Account'],
      Contact: undefined,
    });
  });

  it('count the contact the platform writes with an account, in an org that has person accounts', async () => {
    const persons = async (org: string, object: string): Promise<LookupField[]> =>
      object === 'Account' ? [text('Name'), text('IsPersonAccount')] : describeSource(org, object);
    const rows = [{ Id: '800-1', AccountId: '001-2' }];
    expect(await toldOf([{ objectApiName: 'Contract', rows }], runHolding(), persons)).toEqual({
      Contract: ['Account', 'Contact', 'AccountContactRelation'],
    });
  });

  it('are told of no run that copies none, nor of an object the source will not describe', async () => {
    const objects = [
      { objectApiName: 'Contact', rows: [{ Id: '003-1', AccountId: '001-2' }] },
    ] as const;
    const asked = vi.fn(describeSource);
    expect(await withParentsFetched(objects, runHolding([], false), asked, objectOf)).toBe(objects);
    expect(asked).not.toHaveBeenCalled();
    const refused = async (): Promise<LookupField[]> => {
      throw new Error('INVALID_SESSION_ID');
    };
    expect(await toldOf(objects, runHolding(), refused)).toEqual({ Contact: undefined });
  });
});
