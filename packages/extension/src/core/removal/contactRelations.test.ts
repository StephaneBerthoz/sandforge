import { describe, expect, it, vi } from 'vitest';

import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { limitSplitting } from '../common/governorLimit.js';
import { deleteRelationsToOthers } from './contactRelations.js';

/*
 * The relations of contacts to accounts that are not their own, deleted
 * before the account of the contact, which Salesforce refuses while one is
 * there (live, 27/12).
 */

const RELATION = 'AccountContactRelation';
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** `contacts` contacts, each with its own account's relation and one to the account 1 or 2. */
function related(contacts: number): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({});
  for (let n = 1; n <= contacts; n++) {
    org.add('Contact', { Id: id('003', n), AccountId: id('001', 9) });
    org.add(RELATION, {
      Id: id('07k', n),
      AccountId: id('001', 9),
      ContactId: id('003', n),
      IsDirect: true,
    });
    org.add(RELATION, {
      Id: id('07k', 1_000 + n),
      AccountId: id('001', (n % 2) + 1),
      ContactId: id('003', n),
      IsDirect: false,
    });
  }
  return org;
}

const contactsOf = (org: MemoryRemovalOrg): string[] => org.all('Contact').map((row) => row.Id);
const hooks = () => ({ stopped: () => false, splitting: limitSplitting() });

describe('deleteRelationsToOthers', () => {
  it('deletes the relations of the contacts to other accounts, read 200 contacts at a time, and never the one to their own', async () => {
    const org = related(450);
    const query = vi.spyOn(org, 'query');

    const outcome = await deleteRelationsToOthers(org, contactsOf(org), hooks());

    expect(outcome).toEqual({ deleted: 450, reasons: [], stopped: false });
    expect(query).toHaveBeenCalledTimes(3);
    expect(org.all(RELATION).every((row) => row.IsDirect === true)).toBe(true);
  });

  it('leaves those to the accounts it is told go later', async () => {
    const org = related(4);

    const outcome = await deleteRelationsToOthers(org, contactsOf(org), {
      ...hooks(),
      kept: (account) => account === id('001', 1),
    });

    expect(outcome.deleted).toBe(2);
    expect(
      org
        .all(RELATION)
        .filter((row) => row.IsDirect === false)
        .map((row) => row.AccountId),
    ).toEqual([id('001', 1), id('001', 1)]);
  });

  it('says once why some could not be deleted or read, and goes on', async () => {
    const org = related(3);
    org.refuse.set(id('07k', 1_001), 'No.');
    org.refuse.set(id('07k', 1_002), 'No.');

    const outcome = await deleteRelationsToOthers(org, contactsOf(org), hooks());

    expect(outcome).toMatchObject({ deleted: 1, reasons: ['DELETE_FAILED: No.'] });

    vi.spyOn(org, 'query').mockRejectedValue(new Error('REQUEST_LIMIT_EXCEEDED'));
    expect(await deleteRelationsToOthers(org, contactsOf(org), hooks())).toEqual({
      deleted: 0,
      reasons: ['REQUEST_LIMIT_EXCEEDED'],
      stopped: false,
    });
  });

  it('sends nothing once stopped', async () => {
    const org = related(3);

    const outcome = await deleteRelationsToOthers(org, contactsOf(org), {
      ...hooks(),
      stopped: () => true,
    });

    expect(outcome).toEqual({ deleted: 0, reasons: [], stopped: true });
    expect(org.deletes).toEqual([]);
  });
});
