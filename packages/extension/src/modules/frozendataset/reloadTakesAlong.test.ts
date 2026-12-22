import { describe, expect, it } from 'vitest';
import { ReloadTakesAlongError, foundUnderThePurge, type PurgeReads } from './reloadTakesAlong.js';
import type { TargetObjectDescribe } from './loadTypes.js';

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const PROJECT = 'a01000000000001AAA';

const DESCRIBES: Record<string, TargetObjectDescribe> = {
  Account: {
    name: 'Account',
    fields: [],
    cascadeChildren: [{ childSObject: 'Contact', field: 'AccountId' }],
  },
  Contact: {
    name: 'Contact',
    fields: [
      {
        name: 'AccountId',
        type: 'reference',
        referenceTo: ['Account'],
        createable: true,
        nillable: true,
        defaultedOnCreate: false,
      },
    ],
  },
  Project__c: {
    name: 'Project__c',
    fields: [
      {
        name: 'Account__c',
        type: 'reference',
        referenceTo: ['Account'],
        createable: true,
        nillable: true,
        defaultedOnCreate: false,
      },
      {
        name: 'Owner__c',
        type: 'reference',
        referenceTo: ['User'],
        createable: true,
        nillable: true,
        defaultedOnCreate: false,
      },
    ],
  },
};

/** Reads of a target holding one contact and one project under the account purged. */
function reads(unreadable: readonly string[] = []): PurgeReads & { read: string[] } {
  const rows: Record<string, Array<Record<string, unknown>>> = {
    Contact: [{ Id: CONTACT, AccountId: ACCOUNT }],
    Project__c: [{ Id: PROJECT, Account__c: ACCOUNT, Owner__c: '005000000000001AAA' }],
  };
  const read: string[] = [];
  return {
    read,
    describe: async (objectApiName) => DESCRIBES[objectApiName],
    readRecords: async (objectApiName, fields, ids) => {
      read.push(`${objectApiName}: ${fields.join(', ')}`);
      if (unreadable.includes(objectApiName)) throw new Error('REQUEST_LIMIT_EXCEEDED');
      return (rows[objectApiName] ?? []).filter((row) => ids.includes(String(row.Id)));
    },
  };
}

const residuals = new Map([['Account', [ACCOUNT]]]);
const mapping = new Map([
  ['Contact-000001', CONTACT],
  ['Project__c-000001', PROJECT],
]);
const refIndex = new Map([
  ['Account-000001', 'Account'],
  ['Contact-000001', 'Contact'],
  ['Project__c-000001', 'Project__c'],
]);

describe('foundUnderThePurge', () => {
  it('tells what goes along with a purged record apart from what keeps a lookup to it', async () => {
    const target = reads();

    const found = await foundUnderThePurge(target, residuals, mapping, refIndex);

    expect(found).toEqual([
      { objectApiName: 'Contact', count: 1, under: ['Account'] },
      { objectApiName: 'Project__c', count: 1, under: ['Account'], lookups: ['Account__c'] },
    ]);
    // A lookup that goes along is read once, and one naming no object purged never.
    expect(target.read).toEqual(['Contact: AccountId', 'Project__c: Account__c']);
  });

  it('counts every found record of an object whose lookups could not be read', async () => {
    const found = await foundUnderThePurge(reads(['Project__c']), residuals, mapping, refIndex);

    expect(found).toContainEqual({
      objectApiName: 'Project__c',
      count: 1,
      under: ['Account'],
      lookups: ['Account__c'],
    });
  });

  it('finds nothing when the purge deletes nothing a found record names', async () => {
    expect(await foundUnderThePurge(reads(), new Map(), mapping, refIndex)).toEqual([]);
  });
});

describe('ReloadTakesAlongError', () => {
  it('says both what would go along and what would stand without what it names, and the way out', () => {
    const error = new ReloadTakesAlongError([
      { objectApiName: 'Contact', count: 1, under: ['Account'] },
      { objectApiName: 'Project__c', count: 2, under: ['Account'], lookups: ['Account__c'] },
    ]);

    expect(error.message).toBe(
      'This reload finds in the target 1 record(s) that its purge would delete along with what ' +
        'the loads before it created — Contact (1, under Account): the target deletes them with ' +
        'the record they hang from, which the reload does not find again, and the load would ' +
        'then write against records no longer there. It finds 2 record(s) whose lookup names a ' +
        'record its purge deletes — Project__c (2, Account__c to Account): the target empties ' +
        'such a lookup, or refuses the delete, and the reload does not find that record again, ' +
        'so they would stand without it. Nothing was written. Give the records they hang from ' +
        'or name identity keys too, so that the reload finds them again, or take the load back ' +
        'first with a removal, then load the dataset again.',
    );
  });
});
