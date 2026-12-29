import { describe, expect, it } from 'vitest';

import { MEMORY_ORG_USER, type MemoryChild } from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { ChangesUnderWrites, fieldHistoryOf, type UnderWritesRead } from './changesUnderWrites.js';
import { compositeReader } from './compositeQueries.js';
import { keepingDescribes } from './keptDescribes.js';

const COLLEAGUE = '005000000000002AAA';
const accountId = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
const opportunityId = (n: number): string => `006${String(n).padStart(12, '0')}AAA`;
/** When the rewind began, and when it wrote the records it gave back. */
const TR = '2026-10-22T14:00:00.000Z';
const at = (seconds: number): string => new Date(Date.parse(TR) + seconds * 1_000).toISOString();

const ACCOUNT_HISTORY: MemoryChild = { childSObject: 'AccountHistory', field: 'AccountId' };

/** An org that keeps the history of accounts, and of opportunities as Salesforce names it. */
function orgOf(accountChildren: MemoryChild[] = [ACCOUNT_HISTORY]): MemoryRestoreOrg {
  return new MemoryRestoreOrg({
    Account: accountChildren,
    Opportunity: [
      { childSObject: 'OpportunityHistory', field: 'OpportunityId' },
      { childSObject: 'OpportunityFieldHistory', field: 'OpportunityId' },
    ],
  });
}

/** A line of an object's history: `Field` of `record` changed `seconds` after the rewind began. */
function changed(
  org: MemoryRestoreOrg,
  record: string,
  Field: string,
  seconds: number,
  by = COLLEAGUE,
): void {
  const account = record.startsWith('001');
  const object = account ? 'AccountHistory' : 'OpportunityFieldHistory';
  org.add(object, {
    Id: `017${String(org.all(object).length + 1).padStart(12, '0')}AAA`,
    [account ? 'AccountId' : 'OpportunityId']: record,
    Field,
    CreatedById: by,
    CreatedDate: at(seconds),
  });
}

/** What the rewind reads at its end of `records`, written ten seconds after it began. */
function read(
  org: MemoryRestoreOrg,
  records: Record<string, string[]>,
  fields: readonly string[] = ['Name', 'Industry'],
  extra: Partial<UnderWritesRead> = {},
): ReturnType<ChangesUnderWrites['read']> {
  const under = new ChangesUnderWrites();
  const stampOf = new Map<string, number>();
  for (const [objectApiName, ids] of Object.entries(records)) {
    under.gaveBack(objectApiName, {
      wrote: ids.length > 0,
      stamps: Object.fromEntries(ids.map((id) => [id, at(10)])),
    });
    for (const id of ids) stampOf.set(id.slice(0, 15), Date.parse(at(10)));
  }
  return under.read({
    kept: keepingDescribes(compositeReader(org)),
    since: TR,
    own: [MEMORY_ORG_USER],
    stampOf,
    fieldsOf: () => fields,
    ...extra,
  });
}

/** Every history read, and no one's change under a write. */
const NOTHING = { over: [], unread: [], notes: [] };

describe('fieldHistoryOf', () => {
  const of = (name: string, ...children: Array<[string, string]>): unknown =>
    fieldHistoryOf({
      name,
      childRelationships: children.map(([childSObject, field]) => ({ childSObject, field })),
    });

  it('finds where the org keeps an object’s field history, standard, custom, and an opportunity’s apart from its stages', () => {
    expect(of('Account', ['Contact', 'AccountId'], ['AccountHistory', 'AccountId'])).toEqual({
      object: 'AccountHistory',
      parent: 'AccountId',
    });
    expect(of('Visit__c', ['Visit__Share', 'ParentId'], ['Visit__History', 'ParentId'])).toEqual({
      object: 'Visit__History',
      parent: 'ParentId',
    });
    expect(
      of(
        'Opportunity',
        ['OpportunityHistory', 'OpportunityId'],
        ['OpportunityFieldHistory', 'OpportunityId'],
      ),
    ).toEqual({ object: 'OpportunityFieldHistory', parent: 'OpportunityId' });
  });

  it('finds none for an object whose describe lists none, or that was not described', () => {
    expect(of('Visit__c', ['Visit__Share', 'ParentId'])).toBeUndefined();
    // Its stages alone: a history of no field.
    expect(of('Opportunity', ['OpportunityHistory', 'OpportunityId'])).toBeUndefined();
    expect(fieldHistoryOf(undefined)).toBeUndefined();
  });
});

describe('ChangesUnderWrites', () => {
  it('names, by object and user, the records someone else changed between the rewind’s start and its write of them, each once', async () => {
    const org = orgOf();
    changed(org, accountId(1), 'Name', 10);
    changed(org, accountId(1), 'Industry', 10);
    changed(org, accountId(2), 'Name', 9);
    changed(org, opportunityId(1), 'Name', 10);

    const { over, notes } = await read(org, {
      Account: [accountId(1), accountId(2), accountId(3)],
      Opportunity: [opportunityId(1)],
    });

    expect(over).toEqual([
      { objectApiName: 'Account', by: COLLEAGUE, count: 2, ids: [accountId(1), accountId(2)] },
      { objectApiName: 'Opportunity', by: COLLEAGUE, count: 1, ids: [opportunityId(1)] },
    ]);
    expect(notes).toEqual([]);
  });

  it('names no change from before the rewind, after its write, of its own, of a record it did not write, or of a field it does not give back', async () => {
    const org = orgOf();
    changed(org, accountId(1), 'Name', -60);
    changed(org, accountId(1), 'Name', 11);
    changed(org, accountId(1), 'Name', 10, MEMORY_ORG_USER);
    changed(org, accountId(2), 'Name', 10);
    changed(org, accountId(1), 'Rating', 10);
    changed(org, accountId(1), 'created', 10);

    expect(await read(org, { Account: [accountId(1)] })).toEqual(NOTHING);
  });

  it('knows a lookup, an address and a person’s name by the names a history gives them', async () => {
    const fields = ['OwnerId', 'BillingStreet', 'Home__Street__s', 'Site__Street__ps', 'LastName'];
    for (const Field of ['Owner', 'BillingAddress', 'Home__c', 'Site__pc', 'Name']) {
      const org = orgOf();
      changed(org, accountId(1), Field, 10);
      const { over } = await read(org, { Account: [accountId(1)] }, fields);
      expect(over, Field).toHaveLength(1);
    }
  });

  it('sends one read for five objects, and none for an object with no history or that gave nothing back', async () => {
    const org = orgOf([]);
    const before = org.requests;
    expect(await read(org, { Account: [accountId(1)] })).toEqual(NOTHING);
    // Its describe alone.
    expect(org.requests - before).toBe(1);

    const quiet = org.requests;
    expect(await read(org, { Account: [] })).toEqual(NOTHING);
    expect(org.requests).toBe(quiet);
  });

  it('says of an object whose history the org will not read that a change written over would not be named', async () => {
    const org = orgOf();
    org.refuseRead.set('AccountHistory', {
      errorCode: 'INVALID_TYPE',
      message: "sObject type 'AccountHistory' is not supported.",
    });

    const { over, unread, notes } = await read(org, { Account: [accountId(1)] });

    expect(over).toEqual([]);
    expect(unread).toEqual(['Account']);
    expect(notes).toEqual([
      expect.stringMatching(
        /^The field history of the Account records given back could not be read \(.*not supported.*\): an update the org let through over a change someone had just made would not be named\.$/,
      ),
    ]);
  });

  /** What is read once the rewind is stopped, after it updated `records`. */
  function stoppedAfter(
    org: MemoryRestoreOrg,
    records: Record<string, string[]>,
    describes?: UnderWritesRead['kept']['bodies'],
  ): ReturnType<typeof read> {
    const controller = new AbortController();
    controller.abort();
    const { signal } = controller;
    const kept = keepingDescribes(compositeReader(org, signal));
    describes?.forEach((body, name) => kept.bodies.set(name, body));
    return read(org, records, undefined, { kept, signal });
  }

  it('reads nothing once the rewind is stopped, and says that a change it wrote over would not be named', async () => {
    const org = orgOf();
    changed(org, accountId(1), 'Name', 10);
    const before = org.requests;

    const { over, unread, notes } = await stoppedAfter(org, { Account: [accountId(1)] });

    expect(org.requests).toBe(before);
    expect(over).toEqual([]);
    expect(unread).toEqual(['Account']);
    expect(notes).toEqual([
      'The rewind was stopped before it read the field history of the Account records it had ' +
        'updated: an update the org let through over a change someone had just made would not be ' +
        'named. Where such a change must not be lost, look for it in the field history ' +
        'Salesforce keeps of these records.',
    ]);
  });

  it('says nothing of it once stopped when it had updated nothing, or only records whose history the org does not keep', async () => {
    const none = { name: 'Account', childRelationships: [] };

    expect(await stoppedAfter(orgOf(), { Account: [] })).toEqual(NOTHING);
    expect(
      await stoppedAfter(orgOf([]), { Account: [accountId(1)] }, new Map([['Account', none]])),
    ).toEqual(NOTHING);
  });

  it('says of a rewind that takes up one stopped part way that the history of the earlier updates was not read', async () => {
    const under = new ChangesUnderWrites();
    under.takesUp(['Account']);

    const { unread, notes } = await under.read({
      kept: keepingDescribes(compositeReader(orgOf())),
      since: TR,
      own: [MEMORY_ORG_USER],
      stampOf: new Map(),
      fieldsOf: () => ['Name'],
    });

    expect(unread).toEqual(['Account']);
    expect(notes).toEqual([
      'This rewind takes up one stopped part way, and reads the field history of its own ' +
        'updates alone: an earlier update of Account records the org let through over a change ' +
        'someone had just made would not be named. Where such a change must not be lost, look ' +
        'for it in the field history Salesforce keeps of these records.',
    ]);
  });
});
