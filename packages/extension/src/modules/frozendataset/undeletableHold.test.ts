import { describe, expect, it } from 'vitest';
import {
  keptUnderDeactivated,
  leftByRemovalOf,
  type DeactivatedHoldReads,
} from './undeletableHold.js';

const ACCOUNT_1 = '001000000000001AAA';
const ACCOUNT_2 = '001000000000002AAA';
const CONTACT = '003000000000001AAA';

/** A preview object of a removal: nothing left but what is given. */
const previewed = (objectApiName: string, more: Record<string, unknown> = {}) => ({
  objectApiName,
  keptChanged: 0,
  undeletable: 0,
  notVisible: 0,
  unread: 0,
  ...more,
});

describe('leftByRemovalOf', () => {
  const previews = [
    {
      objects: [
        previewed('Contact', { undeletable: 1 }),
        previewed('Account', { keptDependents: 1, heldBy: ['Contact'] }),
      ],
    },
  ];

  it('counts what the user may not delete and what stays under it', () => {
    expect(leftByRemovalOf(previews)).toEqual([
      { objectApiName: 'Contact', left: 1, why: ['1 the user may not delete'] },
      {
        objectApiName: 'Account',
        left: 1,
        why: ['1 kept for records that stay under them (Contact)'],
      },
    ]);
  });

  it('counts neither for an object the configuration deactivates', () => {
    expect(leftByRemovalOf(previews, false, { Contact: 'IsActive__c' })).toEqual([]);
  });

  it('counts a record held by a deactivated object and another one', () => {
    const both = [
      { objects: [previewed('Account', { keptDependents: 2, heldBy: ['Contact', 'Case'] })] },
    ];

    expect(leftByRemovalOf(both, false, { Contact: 'IsActive__c' })).toEqual([
      {
        objectApiName: 'Account',
        left: 2,
        why: ['2 kept for records that stay under them (Contact, Case)'],
      },
    ]);
  });
});

describe('keptUnderDeactivated', () => {
  const reads = (unreadable = false): DeactivatedHoldReads => ({
    describe: async (objectApiName) => ({
      name: objectApiName,
      fields: [],
      cascadeChildren:
        objectApiName === 'Account' ? [{ childSObject: 'Contact', field: 'AccountId' }] : [],
    }),
    readRecords: async () => {
      if (unreadable) throw new Error('REQUEST_LIMIT_EXCEEDED');
      return [{ Id: CONTACT, AccountId: ACCOUNT_1 }];
    },
  });

  it('takes out of the purge what a record it deactivates hangs from, and only that', async () => {
    const residuals = new Map([
      ['Contact', [CONTACT]],
      ['Account', [ACCOUNT_1, ACCOUNT_2]],
    ]);

    const kept = await keptUnderDeactivated(reads(), residuals, { Contact: 'IsActive__c' });

    expect(kept).toEqual({ Account: 1 });
    expect([...residuals]).toEqual([
      ['Contact', [CONTACT]],
      ['Account', [ACCOUNT_2]],
    ]);
  });

  it('keeps every parent whose deactivated children could not be read', async () => {
    const residuals = new Map([
      ['Contact', [CONTACT]],
      ['Account', [ACCOUNT_1, ACCOUNT_2]],
    ]);

    expect(await keptUnderDeactivated(reads(true), residuals, { Contact: 'IsActive__c' })).toEqual({
      Account: 2,
    });
    expect(residuals.has('Account')).toBe(false);
  });

  it('keeps nothing when no deactivated record is purged', async () => {
    const residuals = new Map([['Account', [ACCOUNT_1]]]);

    expect(await keptUnderDeactivated(reads(), residuals, { Contact: 'IsActive__c' })).toEqual({});
    expect([...residuals]).toEqual([['Account', [ACCOUNT_1]]]);
  });
});
