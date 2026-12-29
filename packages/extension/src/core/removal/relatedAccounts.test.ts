import { describe, expect, it, vi } from 'vitest';

import {
  MemoryRemovalOrg,
  relatedElsewhereWords,
  type MemoryChild,
} from '../../test/memoryRemovalOrg.js';
import { limitSplitting } from '../common/governorLimit.js';
import { readyRelatedAccounts, type RelatedAccountsHooks } from './relatedAccounts.js';

/*
 * The accounts an emptying was refused for the relation of one of their
 * contacts to another account, readied to go: their relations deleted first,
 * but those of an account something else keeps.
 */

const RELATION = 'AccountContactRelation';
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const account = (n: number): string => fakeId('001', n);
const contact = (n: number): string => fakeId('003', n);

const RELATIONSHIPS: Record<string, MemoryChild[]> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: RELATION, field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
  ],
  Contact: [
    { childSObject: RELATION, field: 'ContactId', cascadeDelete: true },
    { childSObject: 'Case', field: 'ContactId', restrictedDelete: true },
  ],
};

/** `size` accounts in a ring, the contact of each related to the next one too. */
function ring(size: number): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg(RELATIONSHIPS);
  for (let n = 1; n <= size; n++) {
    org.add('Account', { Id: account(n) });
    org.add('Contact', { Id: contact(n), LastName: `Contact ${n}`, AccountId: account(n) });
    org.add(RELATION, {
      Id: fakeId('07k', n),
      ContactId: contact(n),
      AccountId: account((n % size) + 1),
      IsDirect: false,
    });
  }
  return org;
}

/** The org's words for the accounts `of`, each refused for its contact. */
const refusedFor = (...of: number[]): Map<string, string> =>
  new Map(
    of.map((n) => [
      account(n),
      `DELETE_FAILED: ${relatedElsewhereWords([{ Id: contact(n), LastName: `Contact ${n}` }])}`,
    ]),
  );

async function ready(
  org: MemoryRemovalOrg,
  refused: ReadonlyMap<string, string>,
  more: Partial<RelatedAccountsHooks> = {},
) {
  const deleted: number[] = [];
  const said: string[] = [];
  const outcome = await readyRelatedAccounts(org, refused, {
    heldBy: [],
    mode: 'recycle',
    stopped: () => false,
    splitting: limitSplitting(),
    onDeleted: (relations) => deleted.push(relations),
    say: (reason) => said.push(reason),
    ...more,
  });
  return { ...outcome, deleted, said };
}

describe('readyRelatedAccounts', () => {
  it('deletes the relations of the contacts of the accounts refused for them, and gives those accounts to send again', async () => {
    const org = ring(3);

    expect(await ready(org, refusedFor(1, 2))).toEqual({
      again: [account(1), account(2)],
      stopped: false,
      deleted: [2],
      said: [],
    });
    // The third was not refused: its contact keeps its relation.
    expect(org.all(RELATION).map(({ Id }) => Id)).toEqual([fakeId('07k', 3)]);
  });

  it('gives an account to send again whose relation went with the account it led to', async () => {
    const org = ring(2);
    await org.destroy(RELATION, [fakeId('07k', 1)]);

    const { again, deleted } = await ready(org, refusedFor(1));

    expect(again).toEqual([account(1)]);
    expect(deleted).toEqual([]);
  });

  it('leaves an account a case keeps, or keeps through its contact, with every relation of its contacts', async () => {
    const org = ring(3);
    org.add('Case', { Id: fakeId('500', 1), AccountId: account(1) });
    org.add('Case', { Id: fakeId('500', 2), ContactId: contact(2) });

    const { again, deleted } = await ready(org, refusedFor(1, 2, 3), {
      heldBy: [
        { objectApiName: 'Case', field: 'AccountId', parent: 'Account' },
        { objectApiName: 'Case', field: 'ContactId', parent: 'Contact' },
      ],
    });

    expect(again).toEqual([account(3)]);
    expect(deleted).toEqual([1]);
    expect(org.all(RELATION).map(({ Id }) => Id)).toEqual([fakeId('07k', 1), fakeId('07k', 2)]);
  });

  it('counts as keeping an account only the records its condition names', async () => {
    const org = ring(2);
    org.add('Opportunity', { Id: fakeId('006', 1), AccountId: account(1), IsWon: false });
    org.add('Opportunity', { Id: fakeId('006', 2), AccountId: account(2), IsWon: true });

    const { again } = await ready(org, refusedFor(1, 2), {
      heldBy: [
        {
          objectApiName: 'Opportunity',
          field: 'AccountId',
          parent: 'Account',
          rows: 'IsWon = true',
        },
      ],
    });

    expect(again).toEqual([account(1)]);
  });

  it('deletes no relation when what keeps the accounts cannot be read, and says why', async () => {
    const org = ring(2);
    org.refuseRead.set('Account', { errorCode: 'QUERY_TIMEOUT', message: 'too long' });

    const { again, said } = await ready(org, refusedFor(1, 2), {
      heldBy: [{ objectApiName: 'Case', field: 'AccountId', parent: 'Account' }],
    });

    expect(again).toEqual([]);
    expect(said).toEqual([expect.stringMatching(/^Relations .* were left: .*too long/)]);
    expect(org.all(RELATION)).toHaveLength(2);
  });

  it('reads nothing of an account refused for another record, in the words of the org', async () => {
    const org = ring(2);
    const query = vi.spyOn(org, 'query');

    const { again } = await ready(
      org,
      new Map([
        [
          account(1),
          'DELETE_FAILED: Your attempt to delete Account 1 could not be completed because it is ' +
            'associated with the following cases.: 00001000',
        ],
      ]),
    );

    expect(again).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('gives no account to send again once stopped', async () => {
    const org = ring(2);

    expect(await ready(org, refusedFor(1, 2), { stopped: () => true })).toEqual({
      again: [],
      stopped: true,
      deleted: [],
      said: [],
    });
    expect(org.all(RELATION)).toHaveLength(2);
  });
});
