import { describe, expect, it } from 'vitest';

import { parentsAmong, PartsBroughtBack } from '../restoreBin.js';
import type { BackupSet, BackupSlice } from './backupSet.js';
import {
  contactsLast,
  leftMaskedByOrder,
  leftMaskedSentence,
  slicesLeftOut,
  slicesToRestore,
} from './restoreOrder.js';

function slice(index: number, over: Partial<BackupSlice> = {}): BackupSlice {
  return {
    index,
    rows: 10,
    snapshotId: `set-1-s${index}`,
    state: 'masked',
    masked: 10,
    refused: 0,
    deletedSince: 0,
    nothingToMask: 0,
    sizeUsed: 10,
    ...over,
  };
}

/** A set of contacts in slices 1 and 2, and of accounts in slice 3. */
function setOf(over: Partial<BackupSet> = {}): BackupSet {
  return {
    setId: 'set-1',
    kind: 'masking',
    orgId: 'org-1',
    size: 10,
    state: 'done',
    startedAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
    requestsSpent: 0,
    objects: [
      { objectApiName: 'Contact', done: true, slices: [slice(1), slice(2)] },
      { objectApiName: 'Account', done: true, slices: [slice(3)] },
    ],
    ...over,
  };
}

const order = (set: BackupSet): number[] => slicesToRestore(set).map((s) => s.slice.index);
/** The slices of the set of these numbers. */
const some = (set: BackupSet, ...indexes: number[]) =>
  slicesToRestore(set).filter((s) => indexes.includes(s.slice.index));

describe('contactsLast', () => {
  const ordered = (...names: string[]): string[] =>
    contactsLast(names.map((objectApiName) => ({ objectApiName }))).map((o) => o.objectApiName);

  it('puts the contacts right after the accounts, and leaves every other object where it is', () => {
    expect(ordered('Contact', 'Account')).toEqual(['Account', 'Contact']);
    expect(ordered('Case', 'contact', 'Lead', 'account', 'Task')).toEqual([
      ...['Case', 'Lead', 'account', 'contact', 'Task'],
    ]);
  });

  it('changes nothing of a backup in that order already, or that holds one of the two', () => {
    expect(ordered('Account', 'Lead', 'Contact')).toEqual(['Account', 'Lead', 'Contact']);
    expect(ordered('Contact', 'Lead')).toEqual(['Contact', 'Lead']);
    expect(ordered('Lead', 'Account')).toEqual(['Lead', 'Account']);
  });
});

describe('slicesToRestore', () => {
  it('undoes a masking the object masked last first, each object in the order of its slices', () => {
    expect(order(setOf())).toEqual([3, 1, 2]);
  });

  it('keeps the order of the slices for a set of one object and for a backup, which masked nothing', () => {
    const [contacts] = setOf().objects;
    expect(order(setOf({ objects: [contacts] }))).toEqual([1, 2]);
    expect(order(setOf({ kind: 'backup' }))).toEqual([1, 2, 3]);
  });

  it('leaves the accounts masked before their contacts to come back from the recycle bin first, though written last', async () => {
    const [contacts, accounts] = setOf().objects;
    const set = setOf({ objects: [accounts, contacts] });
    // Written back: the contacts, masked last, then their accounts.
    expect(order(set)).toEqual([1, 2, 3]);
    const parts = slicesToRestore(set);
    const brought: string[] = [];
    const parents = await parentsAmong(['Account', 'Contact'], async (name) => ({
      fields: name === 'Contact' ? [{ referenceTo: ['Account'] }] : [],
    }));
    // Each slice holds one record, in the recycle bin.
    const conn = {
      query: async (soql: string) => ({ records: [{ Id: /slice\d/.exec(soql)?.[0] }] }),
      soap: { undelete: async (ids: string[]) => ids.map((id) => ({ id, success: true })) },
    } as never;
    const broughtBack = new PartsBroughtBack(conn, parts, parents, {
      recordsOf: async (part) =>
        (async function* () {
          yield [{ Id: `slice${part.slice.index}` }];
        })(),
      stopped: () => false,
      log: () => undefined,
      before: async () => undefined,
      back: (_object, ids) => brought.push(...ids),
      unsure: () => undefined,
    });

    await broughtBack.before(parts[0]!);

    // A deleted contact is refused back while its account is in the bin.
    expect(brought).toEqual(['slice3', 'slice1']);
  });

  it('leaves out a slice whose backup was never taken', () => {
    const [contacts, accounts] = setOf().objects;
    const objects = [
      { ...contacts, slices: [slice(1), slice(2, { state: 'pending' as const })] },
      accounts,
    ];
    expect(order(setOf({ objects }))).toEqual([3, 1]);
  });
});

describe('slicesLeftOut', () => {
  const describes = async () => ({ fields: [] });

  it('gives the slices taken that the restore does not put back, and since when to look, an hour before the set', () => {
    const [contacts, accounts] = setOf().objects;
    const pending = { ...contacts, slices: [slice(1), slice(2, { state: 'pending' as const })] };
    const set = setOf({ objects: [pending, accounts] });

    expect(slicesLeftOut(set, some(set, 3), describes)).toEqual({
      parts: [{ objectApiName: 'Contact', snapshotId: 'set-1-s1', recordCount: 10 }],
      objects: ['Contact', 'Account'],
      since: '2025-12-31T23:00:00.000Z',
      describe: describes,
    });
    // By the org's clock, once the set kept it.
    const onOrgClock = { ...set, serverStartedAt: '2026-01-01T02:00:00.000Z' };
    expect(slicesLeftOut(onOrgClock, some(set, 3), describes)?.since).toBe(
      '2026-01-01T01:00:00.000Z',
    );
  });

  it('gives nothing of a set put back whole, nor of a backup that is no set', () => {
    const set = setOf();
    expect(slicesLeftOut(set, slicesToRestore(set), describes)).toBeUndefined();
    expect(slicesLeftOut(undefined, [], describes)).toBeUndefined();
  });
});

describe('leftMaskedByOrder', () => {
  const personAccount = async () => ({ Id: '001', IsPersonAccount: false });

  /** What a restore of these slices says it left masked. */
  const said = async (set: BackupSet, ...indexes: number[]): Promise<string | undefined> => {
    const left = await leftMaskedByOrder(set, some(set, ...indexes), personAccount);
    return left && leftMaskedSentence(left);
  };

  it('names the slices to put back after an account slice restored without the contacts', async () => {
    const set = setOf();
    expect(await leftMaskedByOrder(set, some(set, 3), personAccount)).toEqual({
      objectApiName: 'Account',
      slices: [3],
      after: { objectApiName: 'Contact', slices: [1, 2] },
    });
    expect(await said(set, 3)).toBe(
      'The backup of slice 3 of Account was taken once Contact was masked: on person accounts, ' +
        'it holds the masked names, emails, phones and addresses. Restore slices 1, 2 of Contact ' +
        'after it: they hold the values from before.',
    );
    expect(await said(set, 1, 3)).toContain(
      'Restore slice 2 of Contact after it: it holds the values from before.',
    );
  });

  it('says it the other way round where the accounts were masked first', async () => {
    const set = setOf({ objects: [...setOf().objects].reverse() });
    expect(await said(set, 1)).toContain('Restore slice 3 of Account after it');
  });

  it('says nothing of a whole set, of the object masked first, of a backup, or in an org without person accounts', async () => {
    const set = setOf();
    expect(await leftMaskedByOrder(set, slicesToRestore(set), personAccount)).toBeUndefined();
    expect(await leftMaskedByOrder(set, some(set, 1, 2), personAccount)).toBeUndefined();
    const backup = setOf({ kind: 'backup' });
    expect(await leftMaskedByOrder(backup, some(backup, 3), personAccount)).toBeUndefined();
    const business = async () => ({ Id: '001', Phone: '1' });
    expect(await leftMaskedByOrder(set, some(set, 3), business)).toBeUndefined();
    expect(await leftMaskedByOrder(set, some(set, 3), async () => undefined)).toBeUndefined();
  });
});
