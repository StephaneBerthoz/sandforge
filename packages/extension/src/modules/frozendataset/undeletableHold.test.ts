import { describe, expect, it, vi } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import {
  deactivateWhatHoldsThem,
  deactivatedHoldReads,
  deactivatedInPlace,
  deleteTies,
  keptUnderDeactivated,
  leavesOfLoads,
  leavesRecordsRefusal,
  leftByReloadSweeps,
  leftByRemovalOf,
  RELOAD_WAYS_OUT,
  type DeactivatedHoldReads,
} from './undeletableHold.js';
import type { TargetObjectDescribe } from './loadTypes.js';

const ACCOUNT_1 = '001000000000001AAA';
const ACCOUNT_2 = '001000000000002AAA';
const ACCOUNT_3 = '001000000000003AAA';
const CONTACT = '003000000000001AAA';
const BY_HAND = '003000000000002AAA';
const DEACTIVATED = '003000000000003AAA';

const DECLARED = { Contact: 'IsActive__c' };

/** A preview object of a removal: nothing left but what is given. */
const previewed = (objectApiName: string, more: Record<string, unknown> = {}) => ({
  objectApiName,
  keptChanged: 0,
  undeletable: 0,
  notVisible: 0,
  unread: 0,
  ...more,
});

/**
 * A target whose accounts' contacts go with them: it answers a read of the
 * contacts under some accounts from `contacts`, and notes each statement.
 */
function target(contacts: Array<Record<string, unknown>>, unreadable = false) {
  const asked: string[] = [];
  const reads: DeactivatedHoldReads = {
    describe: async (objectApiName) => ({
      name: objectApiName,
      fields: [],
      cascadeChildren:
        objectApiName === 'Account' ? [{ childSObject: 'Contact', field: 'AccountId' }] : [],
    }),
    query: async (soql) => {
      asked.push(soql);
      if (unreadable) throw new Error('REQUEST_LIMIT_EXCEEDED');
      const named = /IN \((.*)\)$/.exec(soql)?.[1] ?? '';
      return contacts.filter((row) => named.includes(String(row.AccountId)));
    },
  };
  return { reads, asked };
}

/** A target of `rows` per object, each object tied to its children as `ties` says. */
function tiedTarget(
  ties: Record<string, Pick<TargetObjectDescribe, 'cascadeChildren' | 'restrictingChildren'>>,
  rows: Record<string, Array<Record<string, unknown>>>,
  fields: Record<string, string[]> = {},
): DeactivatedHoldReads {
  return {
    describe: async (name) => ({
      name,
      fields: (fields[name] ?? []).map((field) => ({
        name: field,
        type: 'boolean',
        createable: false,
        nillable: false,
        defaultedOnCreate: true,
      })),
      ...ties[name],
    }),
    query: async (soql) => {
      const [, object, by, named] = /FROM (\w+) WHERE (\w+) IN \((.*?)\)/.exec(soql) ?? [];
      return (rows[object] ?? []).filter((row) => named.includes(String(row[by])));
    },
  };
}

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

  it('counts apart those kept as what hangs from them could not be read, beside those a record holds', () => {
    const unread = [
      {
        objects: [previewed('Account', { keptDependents: 5, heldBy: ['Contact'], heldUnread: 4 })],
      },
    ];

    expect(leftByRemovalOf(unread)).toEqual([
      {
        objectApiName: 'Account',
        left: 5,
        why: [
          '1 kept for records that stay under them (Contact)',
          '4 kept as what hangs from them could not be read',
        ],
      },
    ]);
  });

  it('counts nothing of an object the configuration deactivates for the user’s right to delete it', () => {
    expect(leftByRemovalOf(previews, false, DECLARED)).toEqual([
      {
        objectApiName: 'Account',
        left: 1,
        why: ['1 kept for records that stay under them (Contact)'],
      },
    ]);
  });

  it('counts nothing of a record the preview keeps in place for one of them', () => {
    const inPlace = [
      {
        objects: [
          previewed('Contact', { undeletable: 1 }),
          previewed('Account', { keptInPlace: 1 }),
        ],
      },
    ];

    expect(leftByRemovalOf(inPlace, false, DECLARED)).toEqual([]);
  });

  it('counts no set in which the target reports records alike, nobody’s record', () => {
    const set = { keptChanged: 1, keptDependents: 2, heldBy: ['DuplicateRecordItem'] };
    expect(leftByRemovalOf([{ objects: [previewed('DuplicateRecordSet', set)] }])).toEqual([]);
  });

  it('tells what someone else changed as the load wrote from what changed since', () => {
    const changed = [{ objects: [previewed('Contact', { keptChanged: 3, keptChangedDuring: 1 })] }];

    expect(leftByRemovalOf(changed)).toEqual([
      {
        objectApiName: 'Contact',
        left: 3,
        why: [
          '2 changed since the load',
          '1 changed by someone else while the load was still writing',
        ],
      },
    ]);
  });

  it('counts what the target’s automation holds unless a sweep takes it first', () => {
    const automation = [
      {
        objects: [
          previewed('Account', { keptDependents: 3, heldBy: ['Task'], heldByAutomation: 2 }),
        ],
      },
    ];

    expect(leftByRemovalOf(automation)[0].left).toBe(3);
    expect(leftByRemovalOf(automation, true)[0].left).toBe(1);
  });
});

describe('leavesOfLoads', () => {
  it('counts what the removal of each load would leave, apart, whatever a sweep would take first', () => {
    expect(
      leavesOfLoads(
        [{ endedAt: '2026-09-24T10:05:00.000Z' }, { endedAt: '2026-09-25T10:05:00.000Z' }],
        [
          {
            objects: [
              previewed('Account', { keptDependents: 2, heldBy: ['Task'], heldByAutomation: 1 }),
              previewed('Contact', { keptChanged: 1 }),
              previewed('Case'),
            ],
          },
          { objects: [previewed('Account')] },
        ],
      ),
    ).toEqual([
      {
        loadedAt: '2026-09-24T10:05:00.000Z',
        objects: [
          { objectApiName: 'Account', count: 2 },
          { objectApiName: 'Contact', count: 1 },
        ],
      },
      { loadedAt: '2026-09-25T10:05:00.000Z', objects: [] },
    ]);
  });

  it('counts what stays under a record the user may not delete, which the purge keeps in place', () => {
    const inPlace = previewed('Account', { keptInPlace: 2 });
    const load = [{ endedAt: '2026-09-24T10:05:00.000Z' }];

    expect(leavesOfLoads(load, [{ objects: [inPlace] }])[0].objects).toEqual([]);
    expect(
      leavesOfLoads(load, [{ objects: [inPlace, previewed('Order', { undeletable: 3 })] }])[0]
        .objects,
    ).toEqual([
      { objectApiName: 'Order', count: 3 },
      { objectApiName: 'Account', count: 2 },
    ]);
  });
});

describe('leavesRecordsRefusal', () => {
  const held = (heldBy: string[], more = {}) => [
    { objects: [previewed('Account', { keptDependents: 1, heldBy, ...more })] },
  ];

  it('says nothing when a removal would take them all', () => {
    expect(
      leavesRecordsRefusal([{ objects: [previewed('Account')] }], false, {}, new Set()),
    ).toBeUndefined();
  });

  it('names what stays and why, then the way that takes nothing of anyone’s before the one that takes it all', () => {
    expect(leavesRecordsRefusal(held(['Contact']), false, {}, new Set())).toBe(
      'A removal of the loads this reload replaces would leave 1 of their records in the org — ' +
        'Account (1: 1 kept for records that stay under them (Contact)): loaded again, the ' +
        'dataset would stand beside them, and the reload would delete what was changed since, ' +
        'and what stays under them along with them. Nothing was written. ' +
        `${RELOAD_WAYS_OUT.leaveThem} ${RELOAD_WAYS_OUT.takeThem}`,
    );
  });

  it('names the deactivation of what is still active between the two', () => {
    const said = leavesRecordsRefusal(held(['Contact']), false, DECLARED, new Set(['Account']));

    expect(said).toContain(
      `${RELOAD_WAYS_OUT.leaveThem} Or, for Account, deactivate what stays under them`,
    );
    expect(said?.endsWith(` ${RELOAD_WAYS_OUT.takeThem}`)).toBe(true);
  });

  it.each([
    [['Task'], 'which a sweep deletes first)'],
    [['Contact'], 'which a reload that sweeps leaves in place, and them with it)'],
    [
      ['Contact', 'Task'],
      'which a sweep deletes first, but for Contact, left in place with what it hangs from)',
    ],
  ])('says what a sweep does of what the automation made, of %j', (heldBy, words) => {
    const previews = held(heldBy, { heldByAutomation: 1 });

    expect(leavesRecordsRefusal(previews, false, DECLARED, new Set())).toContain(
      `1 of them for what the target's automation likely made for the load, ${words}`,
    );
    expect(leavesRecordsRefusal(previews, true, DECLARED, new Set())).toBeUndefined();
  });
});

describe('deactivateWhatHoldsThem', () => {
  const previews = [
    {
      objects: [
        previewed('Account', { keptDependents: 1, heldBy: ['Contact'] }),
        previewed('Region__c', { keptDependents: 1, heldBy: ['Account'] }),
      ],
    },
  ];

  it('names what to deactivate, by the field the configuration gives, under the records it holds', () => {
    expect(deactivateWhatHoldsThem(previews, DECLARED, new Set(['Account']))).toContain(
      'for Account, deactivate what stays under them and is still active (Contact, by IsActive__c)',
    );
  });

  it('says nothing when no active record of a declared object holds one, or something else holds it too', () => {
    expect(deactivateWhatHoldsThem(previews, DECLARED, new Set())).toBe('');
    expect(deactivateWhatHoldsThem(previews, {}, new Set())).toBe('');
    const both = [
      { objects: [previewed('Account', { keptDependents: 1, heldBy: ['Contact', 'Case'] })] },
    ];
    expect(deactivateWhatHoldsThem(both, DECLARED, new Set(['Account']))).toBe('');
  });

  it('says nothing of records kept as what hangs from them could not be read: deactivating frees none', () => {
    for (const unread of [
      { keptDependents: 1, heldBy: [] },
      { keptDependents: 2, heldBy: ['Contact'], heldUnread: 1 },
    ]) {
      const preview = [{ objects: [previewed('Account', unread)] }];
      expect(deactivateWhatHoldsThem(preview, DECLARED, new Set(['Account']))).toBe('');
    }
  });
});

describe('keptUnderDeactivated', () => {
  it('takes out of the purge every record a record of that object hangs from, read by the record it hangs from', async () => {
    // The contact made by hand and the one an earlier reload deactivated are
    // none of the purge's: read by those alone, their accounts were deleted,
    // and took them along.
    const { reads, asked } = target([
      { Id: CONTACT, AccountId: ACCOUNT_1 },
      { Id: BY_HAND, AccountId: ACCOUNT_2 },
    ]);
    const residuals = new Map([
      ['Contact', [CONTACT]],
      ['Account', [ACCOUNT_1, ACCOUNT_2, ACCOUNT_3]],
    ]);

    const kept = await keptUnderDeactivated(reads, residuals, DECLARED);

    expect(kept).toEqual({ Account: 2 });
    expect([...residuals]).toEqual([
      ['Contact', [CONTACT]],
      ['Account', [ACCOUNT_3]],
    ]);
    expect(asked).toEqual([
      `SELECT Id, AccountId, IsActive__c FROM Contact WHERE AccountId IN ('${ACCOUNT_1}', '${ACCOUNT_2}', '${ACCOUNT_3}')`,
    ]);
  });

  it('tells each record of that object it reads under one it keeps, and whether it is active', async () => {
    const { reads } = target([
      { Id: CONTACT, AccountId: ACCOUNT_1, IsActive__c: true },
      { Id: DEACTIVATED, AccountId: ACCOUNT_2, IsActive__c: false },
    ]);
    const seen: unknown[] = [];

    await keptUnderDeactivated(
      reads,
      new Map([['Account', [ACCOUNT_1, ACCOUNT_2, ACCOUNT_3]]]),
      DECLARED,
      (record) => seen.push(record),
    );

    expect(seen).toEqual([
      { objectApiName: 'Contact', key: CONTACT.slice(0, 15), active: true },
      { objectApiName: 'Contact', key: DEACTIVATED.slice(0, 15), active: false },
    ]);
  });

  it('tells the contact the platform wrote with a person account from one someone made under it', async () => {
    const tied = tiedTarget(
      { Account: { cascadeChildren: [{ childSObject: 'Contact', field: 'AccountId' }] } },
      {
        Contact: [
          { Id: CONTACT, AccountId: ACCOUNT_1, IsActive__c: true, IsPersonAccount: true },
          { Id: BY_HAND, AccountId: ACCOUNT_1, IsActive__c: true, IsPersonAccount: false },
        ],
      },
    );
    const flag = { name: 'IsPersonAccount', type: 'boolean', createable: false, nillable: false };
    const asked: string[] = [];
    const reads: DeactivatedHoldReads = {
      describe: async (name) => ({
        ...(await tied.describe(name)),
        fields: name === 'Contact' ? [{ ...flag, defaultedOnCreate: true }] : [],
      }),
      query: async (soql) => {
        asked.push(soql);
        return tied.query(soql);
      },
    };
    const seen: unknown[] = [];

    await keptUnderDeactivated(reads, new Map([['Account', [ACCOUNT_1]]]), DECLARED, (record) =>
      seen.push(record),
    );

    expect(asked).toEqual([
      `SELECT Id, AccountId, IsActive__c, IsPersonAccount FROM Contact WHERE AccountId IN ('${ACCOUNT_1}')`,
    ]);
    expect(seen).toEqual([
      { objectApiName: 'Contact', key: CONTACT.slice(0, 15), active: true, ofItsParent: true },
      { objectApiName: 'Contact', key: BY_HAND.slice(0, 15), active: true },
    ]);
  });

  it('tells a contact’s direct relation to its account under the contact, and not under the account', async () => {
    const RELATION = '07k000000000001AAA';
    const rows = [
      { Id: RELATION, AccountId: ACCOUNT_1, ContactId: CONTACT, IsActive: true, IsDirect: true },
    ];
    const tie = (field: string) => ({
      cascadeChildren: [{ childSObject: 'AccountContactRelation', field }],
    });
    const tied = tiedTarget(
      { Account: tie('AccountId'), Contact: tie('ContactId') },
      { AccountContactRelation: rows },
    );
    const direct = { name: 'IsDirect', type: 'boolean', createable: false, nillable: false };
    const seen: unknown[] = [];

    await keptUnderDeactivated(
      {
        query: tied.query,
        describe: async (name) => ({
          ...(await tied.describe(name)),
          fields: [{ ...direct, defaultedOnCreate: true }],
        }),
      },
      new Map([
        ['Account', [ACCOUNT_1]],
        ['Contact', [CONTACT]],
      ]),
      { AccountContactRelation: 'IsActive' },
      (record) => seen.push(record),
    );

    const relation = {
      objectApiName: 'AccountContactRelation',
      key: RELATION.slice(0, 15),
      active: true,
    };
    expect(seen).toEqual([relation, { ...relation, ofItsParent: true }]);
  });

  it('reads the contacts of a target that would not describe them, and keeps their account', async () => {
    const { reads } = target([{ Id: CONTACT, AccountId: ACCOUNT_1, IsActive__c: true }]);
    const describe = reads.describe;
    reads.describe = async (name) => {
      if (name === 'Contact') throw new Error('INVALID_TYPE');
      return describe(name);
    };
    const residuals = new Map([['Account', [ACCOUNT_1, ACCOUNT_2]]]);

    const kept = await keptUnderDeactivated(reads, residuals, DECLARED);

    expect(kept).toEqual({ Account: 1 });
    expect([...residuals]).toEqual([['Account', [ACCOUNT_2]]]);
  });

  it('takes out what a record it keeps hangs from too, however far up', async () => {
    // The region deleted, the org took the account kept under it along, and
    // with it the contact the account was kept for.
    const reads = tiedTarget(
      {
        Zone__c: { cascadeChildren: [{ childSObject: 'Region__c', field: 'Zone__c' }] },
        Region__c: { cascadeChildren: [{ childSObject: 'Account', field: 'Region__c' }] },
        Account: { cascadeChildren: [{ childSObject: 'Contact', field: 'AccountId' }] },
      },
      {
        Contact: [{ Id: CONTACT, AccountId: ACCOUNT_1 }],
        Account: [
          { Id: ACCOUNT_1, Region__c: 'a02000000000001AAA' },
          { Id: ACCOUNT_2, Region__c: 'a02000000000002AAA' },
        ],
        Region__c: [
          { Id: 'a02000000000001AAA', Zone__c: 'a03000000000001AAA' },
          { Id: 'a02000000000002AAA', Zone__c: 'a03000000000002AAA' },
        ],
      },
    );
    const residuals = new Map([
      ['Zone__c', ['a03000000000001AAA', 'a03000000000002AAA']],
      ['Region__c', ['a02000000000001AAA', 'a02000000000002AAA']],
      ['Account', [ACCOUNT_1, ACCOUNT_2]],
      ['Contact', [CONTACT]],
    ]);

    expect(await keptUnderDeactivated(reads, residuals, DECLARED)).toEqual({
      Account: 1,
      Region__c: 1,
      Zone__c: 1,
    });
    expect([...residuals]).toEqual([
      ['Zone__c', ['a03000000000002AAA']],
      ['Region__c', ['a02000000000002AAA']],
      ['Account', [ACCOUNT_2]],
      ['Contact', [CONTACT]],
    ]);
  });

  it('takes out what the target would refuse to delete over a record it keeps, at any height', async () => {
    // Sent, the delete of the branch a deactivated contact names, and of the
    // region its account names, was refused at every reload, which ended
    // each one with errors.
    const reads = tiedTarget(
      {
        Region__c: { restrictingChildren: [{ childSObject: 'Account', field: 'Region__c' }] },
        Branch__c: { restrictingChildren: [{ childSObject: 'Contact', field: 'Branch__c' }] },
        Account: { cascadeChildren: [{ childSObject: 'Contact', field: 'AccountId' }] },
      },
      {
        Contact: [{ Id: CONTACT, AccountId: ACCOUNT_1, Branch__c: 'a04000000000001AAA' }],
        Account: [{ Id: ACCOUNT_1, Region__c: 'a02000000000001AAA' }],
      },
    );
    const residuals = new Map([
      ['Region__c', ['a02000000000001AAA', 'a02000000000002AAA']],
      ['Branch__c', ['a04000000000001AAA']],
      ['Account', [ACCOUNT_1]],
      ['Contact', [CONTACT]],
    ]);

    expect(await keptUnderDeactivated(reads, residuals, DECLARED)).toEqual({
      Account: 1,
      Branch__c: 1,
      Region__c: 1,
    });
    expect([...residuals]).toEqual([
      ['Region__c', ['a02000000000002AAA']],
      ['Contact', [CONTACT]],
    ]);
  });

  it('keeps every parent whose children could not be read', async () => {
    const residuals = new Map([
      ['Contact', [CONTACT]],
      ['Account', [ACCOUNT_1, ACCOUNT_2]],
    ]);

    expect(await keptUnderDeactivated(target([], true).reads, residuals, DECLARED)).toEqual({
      Account: 2,
    });
    expect(residuals.has('Account')).toBe(false);
  });

  it('keeps every parent the target did not describe, at any height', async () => {
    // Taken for one nothing hangs from, the region was deleted, and the
    // account kept a level below went with it, its contact too.
    const undescribed = (lost: string): DeactivatedHoldReads => {
      const reads = tiedTarget(
        {
          Region__c: { cascadeChildren: [{ childSObject: 'Account', field: 'Region__c' }] },
          Account: { cascadeChildren: [{ childSObject: 'Contact', field: 'AccountId' }] },
        },
        { Contact: [{ Id: CONTACT, AccountId: ACCOUNT_1 }] },
      );
      return {
        ...reads,
        describe: async (name) => {
          if (name === lost) throw new Error('REQUEST_LIMIT_EXCEEDED');
          return reads.describe(name);
        },
      };
    };
    const residuals = () =>
      new Map([
        ['Region__c', ['a02000000000001AAA']],
        ['Account', [ACCOUNT_1, ACCOUNT_2]],
        ['Contact', [CONTACT]],
      ]);

    expect(await keptUnderDeactivated(undescribed('Region__c'), residuals(), DECLARED)).toEqual({
      Account: 1,
      Region__c: 1,
    });
    expect(await keptUnderDeactivated(undescribed('Account'), residuals(), DECLARED)).toEqual({
      Account: 2,
    });
  });

  it('keeps nothing when no record of that object hangs from what it purges', async () => {
    const residuals = new Map([['Account', [ACCOUNT_1]]]);

    expect(await keptUnderDeactivated(target([]).reads, residuals, DECLARED)).toEqual({});
    expect([...residuals]).toEqual([['Account', [ACCOUNT_1]]]);
  });

  it('takes a hundred thousand held parents out of a purge in linear time', async () => {
    // Looked up in a list, each parent kept was compared to every other one:
    // the extension froze for a minute, and read no stop.
    const accounts = Array.from(
      { length: 100_000 },
      (_, n) => `001${String(n).padStart(12, '0')}AAA`,
    );
    const reads: DeactivatedHoldReads = {
      describe: target([]).reads.describe,
      query: async (soql) =>
        (soql.match(/001\d{12}AAA/g) ?? []).map((id) => ({
          Id: id.replace('001', '003'),
          AccountId: id,
          IsActive__c: false,
        })),
    };
    // One more holds nothing: what is left of the purge is read too.
    const residuals = new Map([['Account', [...accounts, 'a01000000000001AAA']]]);

    const worked = cpuTimer();
    const kept = await keptUnderDeactivated(reads, residuals, DECLARED);
    const took = worked();

    expect(kept).toEqual({ Account: 100_000 });
    expect([...residuals]).toEqual([['Account', ['a01000000000001AAA']]]);
    expect(took).toBeLessThan(10_000);
  });

  it('asks for two hundred parents at most in a statement', async () => {
    const accounts = Array.from({ length: 201 }, (_, n) => `001${String(n).padStart(12, '0')}AAA`);
    const { reads, asked } = target([]);

    await keptUnderDeactivated(reads, new Map([['Account', accounts]]), DECLARED);

    expect(asked.map((soql) => soql.split("', '").length)).toEqual([200, 1]);
  });
});

describe('deactivatedInPlace', () => {
  const records = [
    { objectApiName: 'Contact', ids: [CONTACT] },
    { objectApiName: 'Account', ids: [ACCOUNT_1, ACCOUNT_2] },
    { objectApiName: 'Account', ids: [ACCOUNT_3] },
  ];
  const key = (id: string) => id.slice(0, 15);

  it('names the loads’ own records and the deactivated ones, and where one is still active', async () => {
    const { reads } = target([
      { Id: CONTACT, AccountId: ACCOUNT_1, IsActive__c: true },
      { Id: DEACTIVATED, AccountId: ACCOUNT_2, IsActive__c: false },
      { Id: BY_HAND, AccountId: ACCOUNT_3, IsActive__c: true },
    ]);

    expect(await deactivatedInPlace(reads, records, DECLARED, new Set())).toEqual({
      inPlace: new Set([key(CONTACT), key(DEACTIVATED)]),
      stillActive: new Set(['Account']),
    });
  });

  it('leaves out what is taken back before the reload runs, active or not', async () => {
    const { reads } = target([
      { Id: DEACTIVATED, AccountId: ACCOUNT_2, IsActive__c: false },
      { Id: BY_HAND, AccountId: ACCOUNT_3, IsActive__c: true },
    ]);

    expect(
      await deactivatedInPlace(reads, records, DECLARED, new Set([key(DEACTIVATED), key(BY_HAND)])),
    ).toEqual({ inPlace: new Set([key(CONTACT)]), stillActive: new Set() });
  });

  describe('of the rows the platform wrote with a record of a declared object', () => {
    const RELATION = '07k000000000001AAA';
    const under = (childSObject: string, field: string) => ({
      cascadeChildren: [{ childSObject, field }],
    });
    /** What a target of one contact, under the first account, holds of its relations. */
    const related = (relations: Array<Record<string, unknown>>, contact = {}) =>
      tiedTarget(
        { Account: under('Contact', 'AccountId') },
        {
          Contact: [{ Id: BY_HAND, AccountId: ACCOUNT_1, IsActive__c: false, ...contact }],
          AccountContactRelation: relations.map((relation) => ({
            ContactId: BY_HAND,
            AccountId: ACCOUNT_1,
            ...relation,
          })),
        },
        { AccountContactRelation: ['Id', 'IsDirect'] },
      );
    const loaded = [{ objectApiName: 'Account', ids: [ACCOUNT_1, ACCOUNT_2] }];

    it('counts a contact’s direct relation to its account with it, and never one someone made', async () => {
      const direct = { Id: RELATION, IsDirect: true };
      const someones = { Id: '07k000000000002AAA', IsDirect: false, AccountId: ACCOUNT_2 };

      expect(
        await deactivatedInPlace(related([direct, someones]), loaded, DECLARED, new Set()),
      ).toEqual({ inPlace: new Set([key(BY_HAND), key(RELATION)]), stillActive: new Set() });
    });

    it('counts it of a contact still active too, which holds the account by itself', async () => {
      const reads = related([{ Id: RELATION, IsDirect: true }], { IsActive__c: true });

      expect(await deactivatedInPlace(reads, loaded, DECLARED, new Set())).toEqual({
        inPlace: new Set([key(RELATION)]),
        stillActive: new Set(['Account']),
      });
    });

    it('counts none in a target without that relation, or that refused its read', async () => {
      const reads = related([{ Id: RELATION, IsDirect: true }]);
      const refused = async (soql: string) => {
        if (soql.includes('AccountContactRelation')) throw new Error('REQUEST_LIMIT_EXCEEDED');
        return reads.query(soql);
      };
      const lacking = async (name: string) => {
        if (name === 'AccountContactRelation') throw new Error('NOT_FOUND');
        return reads.describe(name);
      };
      const alone = { inPlace: new Set([key(BY_HAND)]), stillActive: new Set() };

      for (const over of [{ query: refused }, { describe: lacking }]) {
        expect(
          await deactivatedInPlace({ ...reads, ...over }, loaded, DECLARED, new Set()),
        ).toEqual(alone);
      }
    });

    it('counts the role an opportunity was given with its contact when that contact stays, and not when the purge deletes it', async () => {
      // Deleted with the contact, the role would leave someone's opportunity
      // without its primary contact.
      const OPPORTUNITY = '006000000000001AAA';
      const ROLE = '00K000000000001AAA';
      const LATER = '00K000000000002AAA';
      const by = { CreatedById: '005000000000001AAA' };
      const made = { ...by, CreatedDate: '2026-11-03T10:07:31.000+0000' };
      const role = { OpportunityId: OPPORTUNITY, ContactId: CONTACT, Opportunity: made, ...made };
      const reads = tiedTarget(
        { Account: under('Opportunity', 'AccountId') },
        {
          Opportunity: [{ Id: OPPORTUNITY, AccountId: ACCOUNT_1, Live__c: false }],
          OpportunityContactRole: [
            { ...role, Id: ROLE },
            { ...role, Id: LATER, CreatedDate: '2026-11-03T10:09:00.000+0000' },
          ],
        },
      );
      const opportunities = { Opportunity: 'Live__c' };
      const withContact = [...loaded, { objectApiName: 'Contact', ids: [CONTACT] }];

      const deleted = await deactivatedInPlace(reads, withContact, opportunities, new Set());
      const deactivated = await deactivatedInPlace(
        reads,
        withContact,
        { ...opportunities, ...DECLARED },
        new Set(),
      );

      expect(deleted.inPlace).toEqual(new Set([key(OPPORTUNITY)]));
      expect(deactivated.inPlace).toEqual(new Set([key(CONTACT), key(OPPORTUNITY), key(ROLE)]));
    });

    it('counts the task of an email on a case that stays with it', async () => {
      const CASE = '500000000000001AAA';
      const EMAIL = '02s000000000001AAA';
      const ITS_TASK = '00T000000000001AAA';
      const reads = tiedTarget(
        { Case: under('EmailMessage', 'ParentId') },
        {
          EmailMessage: [{ Id: EMAIL, ParentId: CASE, Live__c: false, ActivityId: ITS_TASK }],
          Task: [{ Id: ITS_TASK, WhatId: CASE, WhoId: null }],
        },
      );

      const { inPlace } = await deactivatedInPlace(
        reads,
        [{ objectApiName: 'Case', ids: [CASE] }],
        { EmailMessage: 'Live__c' },
        new Set(),
      );

      expect(inPlace).toEqual(new Set([key(EMAIL), key(ITS_TASK)]));
    });

    it('counts a person account’s own contact as holding nothing, active or not', async () => {
      const reads = tiedTarget(
        { Account: under('Contact', 'AccountId') },
        {
          Contact: [
            { Id: BY_HAND, AccountId: ACCOUNT_1, IsActive__c: true, IsPersonAccount: true },
          ],
        },
        { Contact: ['Id', 'IsPersonAccount'] },
      );

      expect(await deactivatedInPlace(reads, loaded, DECLARED, new Set())).toEqual({
        inPlace: new Set(),
        stillActive: new Set(),
      });
    });
  });

  it('asks nothing of the target when the configuration deactivates no object', async () => {
    const describe = vi.fn(target([]).reads.describe);
    const { reads, asked } = target([]);

    await deactivatedInPlace({ ...reads, describe }, records, {}, new Set());

    expect(describe).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  it('tells the loads’ own alone of an object whose records could not be read', async () => {
    expect(await deactivatedInPlace(target([], true).reads, records, DECLARED, new Set())).toEqual({
      inPlace: new Set([key(CONTACT)]),
      stillActive: new Set(),
    });
  });
});

describe('leftByReloadSweeps', () => {
  const store = { deactivatedByReloads: async () => ({ keys: new Set([CONTACT]), whole: true }) };

  it('names the objects the configuration deactivates, and what the reloads deactivated already', async () => {
    expect(await leftByReloadSweeps(DECLARED, store)).toEqual({
      objects: ['Contact'],
      ofTheRuns: new Set([CONTACT]),
    });
  });

  it('is none of a configuration that deactivates no object, the sas not read for it', async () => {
    const read = vi.fn(store.deactivatedByReloads);
    expect(await leftByReloadSweeps(undefined, { deactivatedByReloads: read })).toBeUndefined();
    expect(await leftByReloadSweeps({}, { deactivatedByReloads: read })).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('deleteTies', () => {
  it('tells what goes along with a record from what refuses its delete, and leaves the rest', () => {
    expect(
      deleteTies([
        { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        { childSObject: 'Case', field: 'AssetId', cascadeDelete: false, restrictedDelete: true },
        { childSObject: 'Task', field: 'WhatId', cascadeDelete: false, restrictedDelete: false },
        { childSObject: 'Nameless', field: null, cascadeDelete: true },
      ]),
    ).toEqual({
      cascadeChildren: [{ childSObject: 'Contact', field: 'AccountId' }],
      restrictingChildren: [{ childSObject: 'Case', field: 'AssetId' }],
    });
    expect(deleteTies()).toEqual({ cascadeChildren: [], restrictingChildren: [] });
  });
});

describe('deactivatedHoldReads', () => {
  it('reads the org it names', async () => {
    const asked: string[] = [];
    const reads = deactivatedHoldReads(
      {
        describe: async (orgId, objectApiName) => {
          asked.push(`${orgId} ${objectApiName}`);
          return { name: objectApiName, fields: [] };
        },
        query: async (orgId, soql) => {
          asked.push(`${orgId} ${soql}`);
          return [];
        },
      },
      'org-dev',
    );

    await reads.describe('Account');
    await reads.query('SELECT Id FROM Contact');
    // Asked of again at each height the purge climbs, it is described once.
    await reads.describe('Account');

    expect(asked).toEqual(['org-dev Account', 'org-dev SELECT Id FROM Contact']);
  });
});
