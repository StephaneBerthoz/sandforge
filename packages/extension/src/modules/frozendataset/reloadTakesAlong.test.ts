import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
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

  it('takes nothing along with a record the purge deactivates, and tells what still names it', async () => {
    const target = reads();

    const found = await foundUnderThePurge(target, residuals, mapping, refIndex, ['Account']);

    expect(found).toEqual([
      {
        objectApiName: 'Contact',
        count: 1,
        under: ['Account'],
        lookups: ['AccountId'],
        deactivated: true,
      },
      {
        objectApiName: 'Project__c',
        count: 1,
        under: ['Account'],
        lookups: ['Account__c'],
        deactivated: true,
      },
    ]);
  });

  it('tells what names the contact of a person account, deactivated or gone with that account, as found with the accounts', async () => {
    const seat = 'a02000000000001AAA';
    const contactOfOne = CONTACT.slice(0, 15);
    const lookup = {
      type: 'reference',
      createable: true,
      nillable: true,
      defaultedOnCreate: false,
    };
    const target: PurgeReads = {
      describe: async (objectApiName) =>
        objectApiName === 'Seat__c'
          ? {
              name: 'Seat__c',
              fields: [{ ...lookup, name: 'Contact__c', referenceTo: ['Contact'] }],
            }
          : { name: objectApiName, fields: [] },
      readRecords: async () => [{ Id: seat, Contact__c: CONTACT }],
    };
    const matched = new Map([['Seat__c-000001', seat]]);
    const objects = new Map([['Seat__c-000001', 'Seat__c']]);
    const ofOne = new Set([contactOfOne]);
    const named = {
      objectApiName: 'Seat__c',
      count: 1,
      under: ['Contact'],
      lookups: ['Contact__c'],
      ofPersonAccounts: true,
    };

    const gone = await foundUnderThePurge(target, residuals, matched, objects, [], ofOne);
    const contacts = new Map([['Contact', [CONTACT]]]);
    const kept = await foundUnderThePurge(target, contacts, matched, objects, ['Contact'], ofOne);
    const unread: PurgeReads = { ...target, readRecords: async () => Promise.reject(new Error()) };
    const notRead = await foundUnderThePurge(unread, residuals, matched, objects, [], ofOne);
    // The contact of a business account is found by a key of its own.
    const other = await foundUnderThePurge(target, contacts, matched, objects, ['Contact']);

    expect(gone).toEqual([named]);
    expect(kept).toEqual([{ ...named, deactivated: true }]);
    expect(notRead).toEqual([named]);
    expect(other[0]).not.toHaveProperty('ofPersonAccounts');
  });

  it('finds nothing when the purge deletes nothing a found record names', async () => {
    expect(await foundUnderThePurge(reads(), new Map(), mapping, refIndex)).toEqual([]);
  });

  it('reads what a reload finds of a hundred thousand records in linear time', async () => {
    const found = new Map(
      Array.from({ length: 100_000 }, (_, n) => [
        `Contact-${n}`,
        `003${String(n).padStart(12, '0')}AAA`,
      ]),
    );
    const objects = new Map([...found.keys()].map((referenceId) => [referenceId, 'Contact']));
    const target = reads();
    target.readRecords = async (_object, _fields, ids) =>
      ids.map((id) => ({ Id: id, AccountId: ACCOUNT }));

    const worked = cpuTimer();
    const along = await foundUnderThePurge(target, residuals, found, objects);
    const took = worked();

    expect(along).toEqual([{ objectApiName: 'Contact', count: 100_000, under: ['Account'] }]);
    // Copied at each record, the list alone took a minute at this count.
    expect(took).toBeLessThan(10_000);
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
        'so they would stand without it. Nothing was written. Give the records they hang from or ' +
        'name identity keys too, so that the reload finds them again, or delete first, with a ' +
        'removal, what the load created, then load the dataset again.',
    );
  });

  it('says of a record the purge deactivates that the lookup keeps naming it, not that it is emptied', () => {
    const error = new ReloadTakesAlongError([
      {
        objectApiName: 'Case',
        count: 2,
        under: ['Contact'],
        lookups: ['ContactId'],
        deactivated: true,
      },
    ]);

    expect(error.message).toBe(
      'This reload finds in the target 2 record(s) whose lookup names a record its purge ' +
        'deactivates — Case (2, ContactId to Contact): the reload does not find that record ' +
        'again and writes another in its place, so they would stay on the deactivated one. ' +
        'Nothing was written. Give the records they name identity keys too, so that the reload ' +
        'finds them again, or delete first, with a removal, what the load created, then load the ' +
        'dataset again.',
    );
  });

  it('says to key the accounts when one names the contact of a person account', () => {
    const { message } = new ReloadTakesAlongError([
      {
        objectApiName: 'Case',
        count: 1,
        under: ['Contact'],
        lookups: ['ContactId'],
        deactivated: true,
        ofPersonAccounts: true,
      },
    ]);

    expect(message).toMatch(
      /Give the records they name identity keys too — for a person account's contact, give them to Account, with which the reload finds it —, so that the reload finds them again, or delete first, /,
    );
  });

  it('says a lookup emptied and a lookup kept on a deactivated record each in its words', () => {
    const { message } = new ReloadTakesAlongError([
      { objectApiName: 'Project__c', count: 1, under: ['Account'], lookups: ['Account__c'] },
      {
        objectApiName: 'Project__c',
        count: 3,
        under: ['Contact'],
        lookups: ['Contact__c'],
        deactivated: true,
      },
    ]);

    expect(message).toContain('1 record(s) whose lookup names a record its purge deletes');
    expect(message).toContain(
      'It finds 3 record(s) whose lookup names a record its purge deactivates',
    );
  });
});
