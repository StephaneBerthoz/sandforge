import { describe, expect, it } from 'vitest';
import { MAY_HAVE_BEEN_WRITTEN } from '../../core/engine/brokenCall.js';
import { CHANGED_SINCE_SENT } from '../../core/common/changedSinceSent.js';
import { ChangesAhead } from '../../core/removal/changesAhead.js';
import { MemoryRemovalOrg, type MemoryChild } from '../../test/memoryRemovalOrg.js';
import { fakeId } from '../../test/sampleSource.js';
import { DeletionsCarried, type DeletionsCarriedDeps } from './deletionsCarried.js';
import { foreseeNeverBack } from './deletionTies.js';
import type { OperationOutcome } from './DataSync.js';
import { undeleteRunDeletions } from './SyncRunUndelete.js';
import { WriteCancelledError } from './WriteCancelledError.js';

/*
 * Against an org whose recycle bin keeps the facts seen live: a record deleted
 * on its own, then the one it hangs from, never comes back, and one deleted
 * with it comes back with it.
 */

const CHILDREN: Readonly<Record<string, readonly MemoryChild[]>> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'AccountContactRelation', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
    { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Entitlement', field: 'AccountId', cascadeDelete: true },
  ],
  Contact: [
    { childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true },
    { childSObject: 'Note__c', field: 'Contact__c', cascadeDelete: true },
  ],
};

const [A1, A2, OTHER] = [fakeId('001', 1), fakeId('001', 2), fakeId('001', 9)];
const [C1, C2, C3] = [fakeId('003', 1), fakeId('003', 2), fakeId('003', 3)];
const C4 = fakeId('003', 4);
const N1 = fakeId('a00', 1);
const K1 = fakeId('500', 1);
const R1 = fakeId('07k', 1);
const [W1, O1] = [fakeId('006', 1), fakeId('006', 2)];
const E1 = fakeId('550', 1);

/** Two accounts, a contact under each and a third under none, and a note under the first contact. */
function target(): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg(CHILDREN);
  for (const id of [A1, A2, OTHER]) org.add('Account', { Id: id, Name: `Held ${id}` });
  org.add('Contact', { Id: C1, LastName: 'One', AccountId: A1 });
  org.add('Contact', { Id: C2, LastName: 'Two', AccountId: A2 });
  org.add('Contact', { Id: C3, LastName: 'Three', AccountId: null });
  org.add('Note__c', { Id: N1, Contact__c: C1 });
  return org;
}

/** Relate a contact to an account that is not its own, as a person does. */
function related(org: MemoryRemovalOrg, id: string, contact: string, account: string): void {
  org.add('AccountContactRelation', {
    Id: id,
    ContactId: contact,
    AccountId: account,
    IsDirect: false,
    IsActive: true,
    Roles: 'Influencer',
  });
}

/** What the run says of `count` relations of contacts gone for good, their values not kept. */
const LOST_RELATIONS = (count: number): string =>
  `${count} relation(s) of contacts to other accounts are gone for good: Salesforce restores ` +
  'none of them from the recycle bin, and the removal of the run cannot make them again, what ' +
  'they held not having been kept (nothing this run deletes is copied here first).';

/** What the describe of an opportunity names of its fields. */
const OPPORTUNITY_FIELDS = ['Id', 'AccountId', 'IsWon'].map((name) => ({
  name,
  queryable: true,
  createable: name === 'AccountId',
  isReference: name === 'AccountId',
  ...(name === 'AccountId' ? { referenceTo: ['Account'] } : {}),
}));

/** What the describe of a relation of a contact to an account names of its fields. */
const RELATION_FIELDS = ['Id', 'ContactId', 'AccountId', 'IsDirect', 'Roles', 'IsActive'].map(
  (name) => ({
    name,
    queryable: true,
    createable: name !== 'Id' && name !== 'IsDirect',
    isReference: name.endsWith('Id') && name !== 'Id',
    ...(name === 'ContactId' ? { referenceTo: ['Contact'] } : {}),
    ...(name === 'AccountId' ? { referenceTo: ['Account'] } : {}),
  }),
);

/** What the target's describe of an object says of the lookups at it. */
async function describeTarget(name: string) {
  const at = (marked: 'cascadeDelete' | 'restrictedDelete') =>
    new Set(
      (CHILDREN[name] ?? [])
        .filter((child) => child[marked])
        .map(({ childSObject, field }) => `${childSObject}.${field}`),
    );
  return {
    deletedWith: at('cascadeDelete'),
    heldBy: at('restrictedDelete'),
    ...(name === 'Opportunity' ? { fields: OPPORTUNITY_FIELDS } : {}),
    ...(name === 'AccountContactRelation' ? { fields: RELATION_FIELDS } : {}),
  };
}

type Named = ReadonlyArray<readonly [objectApiName: string, ids: readonly string[]]>;

/** What a run of deletions is played with, beside the org and what the source's deletions name. */
interface Given {
  /** The records kept in the target as their object's turn comes, which the run does not delete. */
  kept?: readonly string[];
  deps?: Partial<DeletionsCarriedDeps>;
}

/** Carry `named`, its objects in the order of their turns, as a run does. */
async function carry(org: MemoryRemovalOrg, named: Named, { kept = [], deps }: Given = {}) {
  /** The lines the run's file takes, in order. */
  const lines: string[] = [];
  const deleted = new Map<string, string[]>();
  const carried = new DeletionsCarried({
    objects: named.map(([name]) => name),
    describe: describeTarget,
    query: async (soql) => (await org.query(soql)).records,
    stamps: async (_name, ids) => ids.map((id) => ({ id, at: '2026-10-13T09:00:00.000Z' })),
    write: async (name, ids) => {
      lines.push(`call ${name} ${ids.length}`);
      const answers = (await org.destroy(name, [...ids])) as Array<{
        success: boolean;
        errors?: Array<{ message: string }>;
      }>;
      return {
        outcomes: answers.map(({ success, errors }) => ({
          success,
          errors: (errors ?? []).map(({ message }) => message),
        })),
        notes: [],
      };
    },
    creations: {
      toDelete: () => undefined,
      deleting: async (name, ids) => void lines.push(`deleting ${name} ${ids.length}`),
      deleteAnswered: (name, notDeleted) =>
        void lines.push(`answered ${name} ${notDeleted.length}`),
      notComingBack: (name, ids) => void lines.push(`lost ${name} ${ids.length}`),
    },
    onDeleted: (name, ids) => {
      deleted.set(name, [...(deleted.get(name) ?? []), ...ids]);
    },
    ...deps,
  });
  let stopped: unknown;
  try {
    for (const [name, ids] of named) {
      await carried.take(
        name,
        ids.filter((id) => !kept.includes(id)),
      );
    }
    await carried.send();
  } catch (err: unknown) {
    if (!(err instanceof WriteCancelledError)) throw err;
    stopped = err;
  }
  return { carried, lines, deleted, stopped };
}

/** The ids of an object's records still in the org. */
const held = (org: MemoryRemovalOrg, name: string): string[] => org.all(name).map(({ Id }) => Id);
/** The deletes the org was asked, an object and its ids each. */
const sent = (org: MemoryRemovalOrg): string[] =>
  org.deletes.map(({ objectApiName, ids }) => `${objectApiName} ${ids.length}`);
const successes = (outcomes: readonly OperationOutcome[]): boolean[] =>
  outcomes.map(({ success }) => success);

/** Bring back what a run named deleted, as its removal does: what the bin does not give back is `left`. */
const bringBack = (org: MemoryRemovalOrg, named: Named) =>
  undeleteRunDeletions({
    org,
    plan: named.map(([objectApiName, ids]) => ({ objectApiName, ids })),
    undelete: (ids) => org.undelete(ids),
    settleNotInBin: true,
  });

/** What a dry run says of the same deletions: how many of an object's records are lost, at most. */
const foreseen = async (org: MemoryRemovalOrg, named: Named): Promise<Record<string, number>> =>
  Object.fromEntries(
    await foreseeNeverBack({
      written: named.map(([name]) => name).reverse(),
      named: async (name) => named.find(([of]) => of === name)?.[1] ?? [],
      describe: describeTarget,
      query: async (soql) => (await org.query(soql)).records,
    }),
  );

describe('the deletions a delta run carries', () => {
  it('leave a contact to go with its account, and the removal of the run brings both back', async () => {
    const org = target();
    const named: Named = [
      ['Note__c', [N1]],
      ['Contact', [C1, C2, C3]],
      ['Account', [A1, A2]],
    ];

    const { carried, deleted } = await carry(org, named);

    // The contact under no account goes on its own, the others with theirs.
    expect(sent(org)).toEqual(['Account 2', 'Contact 1']);
    expect(held(org, 'Contact')).toEqual([]);
    for (const [name, ids] of named) {
      expect(successes(carried.answered(name).outcomes)).toEqual(ids.map(() => true));
      expect(carried.answered(name)).toMatchObject({ unanswered: false, notComingBack: 0 });
      expect([...(deleted.get(name) ?? [])].sort()).toEqual([...ids].sort());
    }

    const back = await bringBack(org, named);

    expect(back.left).toEqual([]);
    expect(back.gone ?? []).toEqual([]);
    expect(held(org, 'Contact').sort()).toEqual([C1, C2, C3]);
    expect(held(org, 'Account').sort()).toEqual([A1, A2, OTHER]);
    expect(held(org, 'Note__c')).toEqual([N1]);
  });

  it('name in the run’s file what goes with an account before the call that takes it', async () => {
    const org = target();

    const { lines } = await carry(org, [
      ['Note__c', [N1]],
      ['Contact', [C1]],
      ['Account', [A1]],
    ]);

    expect(lines).toEqual([
      'deleting Contact 1',
      'deleting Note__c 1',
      'call Account 1',
      'answered Contact 0',
      'answered Note__c 0',
    ]);
  });

  it('send a contact on its own when its account stays in the target', async () => {
    const org = target();

    const { carried } = await carry(
      org,
      [
        ['Contact', [C1, C2]],
        ['Account', [A1, A2]],
      ],
      { kept: [A1] },
    );

    // C1 is no longer to go with an account: the run deletes it as before.
    expect(sent(org)).toEqual(['Account 1', 'Contact 1']);
    expect(held(org, 'Account')).toEqual([A1, OTHER]);
    expect(held(org, 'Contact')).toEqual([C3]);
    expect(successes(carried.answered('Contact').outcomes)).toEqual([true, true]);
  });

  it('send the contacts of an account the org refuses, then the account once more', async () => {
    const org = target();
    // The account holds a case, deleted as its contact goes.
    org.add('Case', { Id: K1, AccountId: A1, ContactId: C1 });
    let refused = 0;

    const { carried } = await carry(
      org,
      [
        ['Contact', [C1, C2]],
        ['Account', [A1, A2]],
      ],
      {
        deps: {
          onDeleted: (name) => {
            if (name === 'Contact' && ++refused === 2) org.trash('Case', K1);
          },
        },
      },
    );

    expect(sent(org)).toEqual(['Account 2', 'Contact 1', 'Account 1']);
    expect(successes(carried.answered('Account').outcomes)).toEqual([true, true]);
    expect(successes(carried.answered('Contact').outcomes)).toEqual([true, true]);
  });

  it('delete the relations of a contact to other accounts when the org refuses its account for them, and count each lost', async () => {
    const org = target();
    related(org, R1, C1, OTHER);
    const named: Named = [
      ['Contact', [C1]],
      ['Account', [A1]],
    ];

    expect(await foreseen(org, named)).toEqual({ AccountContactRelation: 1 });

    const { carried, deleted, lines } = await carry(org, named);

    expect(sent(org)).toEqual(['Account 1', 'AccountContactRelation 1', 'Account 1']);
    expect(successes(carried.answered('Account').outcomes)).toEqual([true]);
    // Named in the run's file: made by a person, no deletion of the source names it.
    expect(deleted.get('AccountContactRelation')).toEqual([R1]);
    expect(lines).toContain('lost AccountContactRelation 1');
    expect(carried.answered('Account').notes).toEqual([LOST_RELATIONS(1)]);
    const { left } = await bringBack(org, named);
    expect(left).toEqual([]);
    expect(held(org, 'Contact')).toContain(C1);
    expect(held(org, 'AccountContactRelation')).toEqual([]);
  });

  it('count with those the source deleted the relation a person made, all gone for good', async () => {
    const org = target();
    const [R2, R3] = [fakeId('07k', 2), fakeId('07k', 3)];
    org.add('Contact', { Id: C4, LastName: 'Four', AccountId: A1 });
    related(org, R1, C1, OTHER);
    related(org, R2, C4, OTHER);
    related(org, R3, C4, A2);
    const named: Named = [
      ['AccountContactRelation', [R1, R2]],
      ['Contact', [C1, C4]],
      ['Account', [A1]],
    ];

    expect(await foreseen(org, named)).toEqual({ AccountContactRelation: 3 });

    const { carried, deleted } = await carry(org, named);

    expect(deleted.get('AccountContactRelation')?.sort()).toEqual([R1, R2, R3]);
    expect(successes(carried.answered('AccountContactRelation').outcomes)).toEqual([true, true]);
    expect(carried.answered('AccountContactRelation')).toMatchObject({
      notComingBack: 3,
      notes: [LOST_RELATIONS(3)],
    });
    expect(carried.answered('Account').notes).toEqual([]);
  });

  it('count lost, and foresee, the relation between two accounts deleted by a run that names no contact', async () => {
    const org = target();
    related(org, R1, C1, A2);
    const named: Named = [['Account', [A1, A2]]];

    expect(await foreseen(org, named)).toEqual({ AccountContactRelation: 1 });

    const { carried, deleted } = await carry(org, named);

    expect(deleted.get('AccountContactRelation')).toEqual([R1]);
    expect(carried.answered('Account')).toMatchObject({ relationsNotComingBack: 1 });
    await bringBack(org, named);
    expect(held(org, 'Contact')).toContain(C1);
    expect(held(org, 'AccountContactRelation')).toEqual([]);
  });

  it('count lost the relation of a contact and an account deleted each on its own', async () => {
    const org = target();
    // The contact's own account stays; the one it was also related to goes too.
    related(org, R1, C1, A2);
    const named: Named = [
      ['Contact', [C1]],
      ['Account', [A2]],
    ];

    expect(await foreseen(org, named)).toEqual({ AccountContactRelation: 1 });

    const { deleted } = await carry(org, named);

    expect(sent(org)).toEqual(['Account 1', 'Contact 1']);
    expect(deleted.get('AccountContactRelation')).toEqual([R1]);
    await bringBack(org, named);
    expect(held(org, 'AccountContactRelation')).toEqual([]);
  });

  it('send an account again when the relation it was refused for went within the call, so that its contact comes back with it', async () => {
    const org = target();
    related(org, R1, C1, A2);
    const named: Named = [
      ['Contact', [C1, C2]],
      ['Account', [A1, A2]],
    ];

    const { deleted } = await carry(org, named);

    // Refused for the relation of its contact to the second, which took it along.
    expect(sent(org)).toEqual(['Account 2', 'Account 1']);
    expect(deleted.get('AccountContactRelation')).toEqual([R1]);
    await bringBack(org, named);
    expect(held(org, 'Contact')).toEqual(expect.arrayContaining([C1, C2]));
  });

  it('keep what the relations hold before the first delete, and say that the removal makes them again', async () => {
    const org = target();
    related(org, R1, C1, OTHER);
    const kept: Array<readonly [deletes: number, records: unknown]> = [];

    const { carried } = await carry(
      org,
      [
        ['Contact', [C1]],
        ['Account', [A1]],
      ],
      {
        deps: {
          keepRelations: async (records) => void kept.push([org.deletes.length, records]),
        },
      },
    );

    expect(kept).toEqual([
      [0, [{ Id: R1, ContactId: C1, AccountId: OTHER, Roles: 'Influencer', IsActive: true }]],
    ]);
    expect(carried.relationsLost).toEqual({ madeAgain: 1, unkept: 0 });
    expect(carried.answered('Account')).toMatchObject({
      relationsNotComingBack: 1,
      notes: [
        '1 relation(s) of contacts to other accounts are gone for good: Salesforce restores ' +
          'none of them from the recycle bin. The removal of the run makes each again, with its ' +
          'role and its dates, under a new Id.',
      ],
    });
  });

  it('settle at once more contacts of an account, and more relations of theirs, than a call takes arguments', async () => {
    const VOLUME = 200_000;
    const [to, own] = [fakeId('001', 1), fakeId('001', 2)];
    const relations = Array.from({ length: VOLUME }, (_, n) => ({
      Id: fakeId('07k', n),
      ContactId: fakeId('003', n),
      AccountId: to,
    }));
    const contacts = relations.map(({ ContactId }) => ContactId);

    const { carried, lines } = await carry(
      new MemoryRemovalOrg(),
      [
        ['Contact', contacts],
        ['Account', [to, own]],
      ],
      {
        deps: {
          query: async (soql) => {
            if (soql.includes(' AccountId IN (')) return soql.includes('IsDirect') ? relations : [];
            if (soql.includes('IsDirect')) return [];
            return [...soql.matchAll(/'(\w+)'/g)].map(([, Id]) => ({ Id, AccountId: own }));
          },
          write: async (_name, ids) => ({
            outcomes: ids.map((id) => ({ id, success: true, errors: [] })),
            notes: [],
          }),
          keepRelations: async () => undefined,
        },
      },
    );

    expect(lines).toContain(`lost AccountContactRelation ${VOLUME}`);
    expect(carried.answered('Contact').outcomes).toHaveLength(VOLUME);
    expect(carried.answered('Account')).toMatchObject({
      notComingBack: 0,
      relationsNotComingBack: VOLUME,
    });
  });

  it('say why the relations cannot be made again when what they hold could not be kept, or read', async () => {
    const org = target();
    related(org, R1, C1, OTHER);
    const named: Named = [
      ['Contact', [C1]],
      ['Account', [A1]],
    ];

    const { carried } = await carry(org, named, {
      deps: {
        keepRelations: async () => {
          throw new Error('no space left on device');
        },
      },
    });

    expect(carried.relationsLost).toEqual({ madeAgain: 0, unkept: 1 });
    expect(carried.answered('Account').notes[0]).toContain(
      'what they held not having been kept (no space left on device).',
    );

    const other = target();
    related(other, R1, C1, OTHER);
    const { carried: unread } = await carry(other, named, {
      deps: {
        keepRelations: async () => undefined,
        query: async (soql) => {
          if (soql.includes('IsDirect = false AND') && soql.includes('Roles')) {
            throw new Error('the org took too long');
          }
          return (await other.query(soql)).records;
        },
      },
    });

    expect(unread.answered('Account').notes).toEqual([
      'The relations of these contacts to other accounts could not be read in the target (the ' +
        'org took too long): how many go for good with what the run deletes is not known, and ' +
        'its removal cannot make them again.',
      '1 relation(s) of contacts to other accounts are gone for good: Salesforce restores none ' +
        'of them from the recycle bin, and the removal of the run cannot make them again, what ' +
        'they held not having been kept (they were not read before they went).',
    ]);
  });

  it('say nothing of a relation that comes back with the contact, or the account, it goes with', async () => {
    const org = target();
    const R2 = fakeId('07k', 2);
    related(org, R1, C1, OTHER);
    related(org, R2, C2, OTHER);
    const named: Named = [['Contact', [C1]]];

    expect(await foreseen(org, named)).toEqual({});

    const { deleted, lines } = await carry(org, named);

    expect(deleted.get('AccountContactRelation')).toBeUndefined();
    expect(lines.filter((line) => line.startsWith('lost'))).toEqual([]);
    await bringBack(org, named);
    expect(held(org, 'AccountContactRelation').sort()).toEqual([R1, R2]);
  });

  it('send first the won opportunity the org refuses an account for, then the account, whose contacts go and come back with it', async () => {
    const org = target();
    org.add('Contact', { Id: C4, LastName: 'Four', AccountId: A1 });
    org.add('Opportunity', { Id: W1, AccountId: A1, IsWon: true });
    org.add('Opportunity', { Id: O1, AccountId: A1, IsWon: false });
    const named: Named = [
      ['Opportunity', [W1, O1]],
      ['Contact', [C1, C4]],
      ['Account', [A1]],
    ];

    const { carried, lines } = await carry(org, named);

    expect(sent(org)).toEqual(['Account 1', 'Opportunity 1', 'Account 1']);
    expect(org.deletes[1].ids).toEqual([W1]);
    for (const [name] of named) {
      expect(successes(carried.answered(name).outcomes)).not.toContain(false);
    }
    // The run says of the one gone before its account that it is gone for good.
    expect(carried.answered('Opportunity')).toMatchObject({
      notComingBack: 1,
      notes: [
        '1 record(s) of Opportunity were deleted before a record they hang from or name, which ' +
          'the run deleted too: Salesforce restores none of those from the recycle bin, so the ' +
          'removal of the run cannot bring them back.',
      ],
    });
    expect(carried.answered('Contact')).toMatchObject({ notComingBack: 0, notes: [] });
    expect(lines.filter((line) => line.startsWith('lost'))).toEqual(['lost Opportunity 1']);

    await bringBack(org, named);
    expect(held(org, 'Account')).toContain(A1);
    expect(held(org, 'Contact').sort()).toEqual([C1, C2, C3, C4]);
    expect(held(org, 'Opportunity')).toEqual([O1]);
  });

  it.each([
    ['a case', 'Case', K1],
    ['an entitlement', 'Entitlement', E1],
  ])(
    'send %s, which keeps its account, before it, and say that it never comes back',
    async (_said, name, id) => {
      const org = target();
      org.add(name, { Id: id, AccountId: A1 });
      const named: Named = [
        ['Contact', [C1]],
        ['Account', [A1]],
        [name, [id]],
      ];

      const { carried } = await carry(org, named);

      expect(sent(org)).toEqual([`${name} 1`, 'Account 1']);
      expect(carried.answered(name).notComingBack).toBe(1);
      expect(carried.answered(name).notes).toEqual([
        `1 record(s) of ${name} were deleted before a record they hang from or name, which the ` +
          'run deleted too: Salesforce restores none of those from the recycle bin, so the ' +
          'removal of the run cannot bring them back.',
      ]);
      await bringBack(org, named);
      expect(held(org, name)).toEqual([]);
      expect(held(org, 'Contact')).toContain(C1);
    },
  );

  it('send the other records under an account on their own only when it stays refused, and count none lost', async () => {
    const org = target();
    org.add('Opportunity', { Id: W1, AccountId: A1, IsWon: true });
    org.refuse.set(A1, 'a trigger of the target keeps it');

    const { carried } = await carry(org, [
      ['Opportunity', [W1]],
      ['Contact', [C1]],
      ['Account', [A1]],
    ]);

    expect(sent(org)).toEqual([
      'Account 1',
      'Opportunity 1',
      'Account 1',
      'Contact 1',
      'Account 1',
    ]);
    expect(successes(carried.answered('Account').outcomes)).toEqual([false]);
    // Their account stays in the target: each comes back on its own.
    expect(carried.answered('Contact')).toMatchObject({ notComingBack: 0, notes: [] });
    expect(carried.answered('Opportunity')).toMatchObject({ notComingBack: 0, notes: [] });
  });

  describe('when someone changed a record of the target while its delete waited to go again', () => {
    const CHANGED = `${CHANGED_SINCE_SENT}: it was not deleted`;
    const KEPT =
      'Kept: Contact records that stay hang from them, and the org deletes such records along.';
    /** The describe of the target, the lookups of a contact and of a note named. */
    const describeLookups = async (name: string) => ({
      ...(await describeTarget(name)),
      fields: Object.entries(CHILDREN).flatMap(([parent, children]) =>
        children.flatMap(({ childSObject, field }) =>
          childSObject === name
            ? [
                {
                  name: field,
                  queryable: true,
                  createable: true,
                  isReference: true,
                  referenceTo: [parent],
                },
              ]
            : [],
        ),
      ),
    });

    it('leave it, and never send it again once what hung from it went', async () => {
      const org = target();
      org.refuse.set(A1, CHANGED);

      const { carried } = await carry(
        org,
        [
          ['Contact', [C1, C2]],
          ['Account', [A1, A2]],
        ],
        { deps: { describe: describeLookups } },
      );

      // Its contact, which the source deleted too, goes on its own.
      expect(sent(org)).toEqual(['Account 2', 'Contact 1']);
      expect(held(org, 'Account')).toEqual([A1, OTHER]);
      expect(carried.answerOf(A1)?.errors).toEqual([CHANGED]);
      expect(successes(carried.answered('Contact').outcomes)).toEqual([true, true]);
    });

    it('leave the account the contact hangs from, which the org had refused and another contact freed', async () => {
      const org = target();
      org.add('Contact', { Id: C4, LastName: 'Four', AccountId: A1 });
      org.add('Case', { Id: K1, AccountId: A1, ContactId: C4 });
      org.refuse.set(C1, CHANGED);

      const { carried } = await carry(
        org,
        [
          ['Contact', [C1, C4]],
          ['Account', [A1]],
        ],
        {
          deps: {
            describe: describeLookups,
            onDeleted: (name) => {
              if (name === 'Contact') org.trash('Case', K1);
            },
          },
        },
      );

      expect(sent(org)).toEqual(['Account 1', 'Contact 2']);
      expect(held(org, 'Contact')).toContain(C1);
      expect(held(org, 'Account')).toContain(A1);
      expect(carried.answerOf(A1)).toEqual({ id: A1, success: false, errors: [KEPT] });
      expect(carried.answered('Account')).toMatchObject({ unanswered: false, notComingBack: 0 });
    });

    it('look, before an account takes its contact along, at who changed the contact: both stay, and the rest goes', async () => {
      const org = target();
      const looked: string[] = [];

      const { carried, deleted } = await carry(
        org,
        [
          ['Note__c', [N1]],
          ['Contact', [C1, C2]],
          ['Account', [A1, A2]],
        ],
        {
          deps: {
            describe: describeLookups,
            staying: async (name, ids) => {
              looked.push(`${name} ${ids.length}`);
              return new Map(
                ids
                  .filter((id) => id === C1)
                  .map((id) => [id, { code: CHANGED_SINCE_SENT, reason: 'it was not deleted' }]),
              );
            },
          },
        },
      );

      expect(looked).toEqual(['Contact 2', 'Note__c 1']);
      expect(held(org, 'Account')).toEqual([A1, OTHER]);
      expect(held(org, 'Contact')).toEqual([C1, C3]);
      // The note under the contact that stays goes on its own, as the source deleted it.
      expect(sent(org)).toEqual(['Account 1', 'Note__c 1']);
      expect(carried.answerOf(C1)).toEqual({ id: C1, success: false, errors: [CHANGED] });
      expect(carried.answerOf(A1)?.errors).toEqual([KEPT]);
      expect(successes(carried.answered('Contact').outcomes)).toEqual([false, true]);
      expect(deleted.get('Contact')).toEqual([C2]);
    });

    it('tell, at each call, what is still to go: what someone changed there is read before the call dates it anew', async () => {
      const org = target();
      const ahead = new ChangesAhead();
      const toGo: Array<Record<string, number>> = [];

      await carry(
        org,
        [
          ['Note__c', [N1]],
          ['Contact', [C1, C3]],
          ['Account', [A1, A2]],
        ],
        {
          deps: {
            describe: describeLookups,
            ahead,
            write: async (name, ids) => {
              toGo.push(Object.fromEntries(ahead.toGo()));
              const answers = (await org.destroy(name, [...ids])) as OperationOutcome[];
              return {
                outcomes: answers.map(({ success, errors }) => ({ success, errors: errors ?? [] })),
                notes: [],
              };
            },
          },
        },
      );

      // The account's call takes a contact and its note along; the other contact goes after it.
      expect(sent(org)).toEqual(['Account 2', 'Contact 1']);
      expect(toGo).toEqual([{ Account: 2, Contact: 2, Note__c: 1 }, { Contact: 1 }]);
    });

    it('leave every record still to go when the org does not say what it hangs from', async () => {
      const org = target();
      org.refuse.set(C1, CHANGED);

      const { carried } = await carry(
        org,
        [
          ['Contact', [C1]],
          ['Account', [A1, A2]],
        ],
        {
          deps: {
            describe: describeLookups,
            query: async () => {
              throw new Error("No such column 'AccountId' on entity 'Contact'");
            },
          },
        },
      );

      expect(sent(org)).toEqual(['Contact 1']);
      expect(held(org, 'Account')).toEqual([A1, A2, OTHER]);
      for (const id of [A1, A2]) {
        expect(carried.answerOf(id)?.errors).toEqual([
          expect.stringMatching(/^Kept: the org did not say what the Contact records .*AccountId/),
        ]);
      }
    });
  });

  it('send each record on its own, and say why, when the org does not say what it hangs from', async () => {
    const org = target();

    const { carried } = await carry(
      org,
      [
        ['Contact', [C1]],
        ['Account', [A1]],
      ],
      {
        deps: {
          query: async () => {
            throw new Error("No such column 'AccountId' on entity 'Contact'");
          },
        },
      },
    );

    expect(sent(org)).toEqual(['Contact 1', 'Account 1']);
    expect(carried.answered('Contact').notes).toEqual([
      "What some records of Contact hang from could not be read in the target (No such column 'AccountId' " +
        "on entity 'Contact'): each was sent on its own, and the removal of the run cannot " +
        'bring back one whose parent it deleted after.',
    ]);
  });

  it('leave without an answer the contacts of an account whose own answer never came back', async () => {
    const org = target();

    const { carried, lines } = await carry(
      org,
      [
        ['Contact', [C1, C2]],
        ['Account', [A1, A2]],
      ],
      {
        deps: {
          write: async (_name, ids) => ({
            outcomes: ids.map((id) =>
              id === A1
                ? { success: false, errors: [`socket hang up — ${MAY_HAVE_BEEN_WRITTEN}`] }
                : { success: true, errors: [] },
            ),
            notes: [],
          }),
        },
      },
    );

    const contacts = carried.answered('Contact');
    expect(successes(contacts.outcomes)).toEqual([true]);
    expect(contacts.unanswered).toBe(true);
    expect(contacts.notes).toEqual([
      'Whether 1 record(s) of Contact were deleted with the record(s) of Account they hang from ' +
        'is not known, the answer to that delete being lost: the next run looks for them.',
    ]);
    expect(carried.goes(C1)).toBe(false);
    // Neither is said not deleted: the first may be, and stays named.
    expect(lines).toEqual(['deleting Contact 2', 'answered Contact 0']);
  });

  it('keep what was done when a call fails, and what waits for it for the next run', async () => {
    const org = target();

    const { carried } = await carry(
      org,
      [
        ['Contact', [C1, C3]],
        ['Account', [A1]],
      ],
      {
        deps: {
          write: async (name, ids) => {
            if (name === 'Account') throw new Error('the disk is full');
            return { outcomes: ids.map(() => ({ success: true, errors: [] })), notes: [] };
          },
        },
      },
    );

    expect(carried.answered('Account')).toMatchObject({
      outcomes: [],
      unanswered: true,
      failure: 'the disk is full',
    });
    expect(carried.answered('Contact')).toMatchObject({ unanswered: true });
    expect(successes(carried.answered('Contact').outcomes)).toEqual([true]);
  });

  it('stop where the run is stopped, the contacts of the accounts deleted gone with them', async () => {
    const org = target();

    const { carried, stopped, lines } = await carry(
      org,
      [
        ['Contact', [C1, C2]],
        ['Account', [A1, A2]],
      ],
      {
        deps: {
          write: async (name) => {
            throw new WriteCancelledError(name, [{ success: true, errors: [] }]);
          },
        },
      },
    );

    expect(stopped).toBeInstanceOf(WriteCancelledError);
    expect(successes(carried.answered('Account').outcomes)).toEqual([true]);
    expect(successes(carried.answered('Contact').outcomes)).toEqual([true]);
    expect(carried.answered('Contact').unanswered).toBe(true);
    // The second contact is said not deleted.
    expect(lines).toEqual(['deleting Contact 2', 'answered Contact 1']);
  });

  it('delete records that hang from one another in a ring', async () => {
    const org = new MemoryRemovalOrg({
      Ring__c: [{ childSObject: 'Ring__c', field: 'Next__c', cascadeDelete: true }],
    });
    const [X, Y] = [fakeId('a01', 1), fakeId('a01', 2)];
    org.add('Ring__c', { Id: X, Next__c: Y });
    org.add('Ring__c', { Id: Y, Next__c: X });

    const { carried } = await carry(org, [['Ring__c', [X, Y]]], {
      deps: {
        describe: async () => ({ deletedWith: new Set(['Ring__c.Next__c']) }),
        write: async (_name, ids) => ({
          outcomes: ids.map(() => ({ success: true, errors: [] })),
          notes: [],
        }),
      },
    });

    expect(successes(carried.answered('Ring__c').outcomes)).toEqual([true, true]);
  });
});

/** A source of numbers that gives the same ones for the same seed. */
function numbers(seed: number): (below: number) => number {
  let state = seed + 1;
  return (below) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

describe('what the bin gives back of the deletions of a run', () => {
  it('is all of them but those the run said, and its dry run before it, whatever hangs from what', async () => {
    let told = 0;
    for (let seed = 0; seed < 60; seed++) {
      const next = numbers(seed);
      const org = new MemoryRemovalOrg(CHILDREN);
      const accounts = [1, 2, 3].map((n) => fakeId('001', n));
      const contacts = [1, 2, 3, 4].map((n) => fakeId('003', n));
      const under = (ids: readonly string[]): string | null => ids[next(ids.length + 1)] ?? null;
      for (const Id of accounts) org.add('Account', { Id, Name: Id });
      for (const Id of contacts)
        org.add('Contact', { Id, LastName: Id, AccountId: under(accounts) });
      const others: Array<readonly [string, string, Record<string, unknown>]> = [
        ...[1, 2].map(
          (n) => ['Note__c', fakeId('a00', n), { Contact__c: under(contacts) }] as const,
        ),
        ...[1, 2].map((n) => ['Case', fakeId('500', n), { AccountId: under(accounts) }] as const),
        ['Entitlement', E1, { AccountId: under(accounts) }],
        ...[1, 2, 3].map(
          (n) =>
            [
              'Opportunity',
              fakeId('006', n),
              { AccountId: under(accounts), IsWon: next(2) === 0 },
            ] as const,
        ),
      ];
      for (const [name, Id, row] of others) org.add(name, { Id, ...row });
      const named: Named = [
        ...['Note__c', 'Case', 'Entitlement', 'Opportunity'].map(
          (name) => [name, others.filter(([of]) => of === name).map(([, id]) => id)] as const,
        ),
        ['Contact', contacts],
        ['Account', accounts],
      ];

      const foreseen = await foreseeNeverBack({
        written: named.map(([name]) => name).reverse(),
        named: async (name) => new Map(named).get(name) ?? [],
        describe: describeTarget,
        query: async (soql) => (await org.query(soql)).records,
      });
      const { carried } = await carry(org, named);
      const lost = new Map(named.map(([name]) => [name, carried.answered(name).notComingBack]));
      for (const [name] of named) {
        expect(successes(carried.answered(name).outcomes), `${name}, ${seed}`).not.toContain(false);
      }
      await bringBack(org, named);

      for (const [name, ids] of named) {
        expect(ids.length - held(org, name).length, `${name}, ${seed}`).toBe(lost.get(name));
        expect(foreseen.get(name) ?? 0, `${name}, ${seed}`).toBe(lost.get(name));
        told += lost.get(name) ?? 0;
      }
    }
    expect(told).toBeGreaterThan(60);
  });

  it('is all the relations of contacts to other accounts but those the run said, named by the source or made by a person', async () => {
    let told = 0;
    for (let seed = 0; seed < 80; seed++) {
      const next = numbers(seed);
      const org = new MemoryRemovalOrg(CHILDREN);
      const accounts = [1, 2, 3].map((n) => fakeId('001', n));
      const contacts = [1, 2, 3, 4].map((n) => fakeId('003', n));
      for (const Id of [...accounts, OTHER]) org.add('Account', { Id, Name: Id });
      const relations: Array<{ id: string; ofSource: boolean }> = [];
      for (const [at, Id] of contacts.entries()) {
        const own = [...accounts, OTHER, null][next(5)];
        org.add('Contact', { Id, LastName: Id, AccountId: own });
        const others = [...accounts, OTHER].filter((account) => account !== own);
        for (let n = next(3); n > 0; n--) {
          const relation = { id: fakeId('07k', 10 * at + n), ofSource: next(2) === 0 };
          related(org, relation.id, Id, others[(n + next(2)) % others.length]);
          relations.push(relation);
        }
      }
      const some = (ids: readonly string[]): string[] => ids.filter(() => next(4) > 0);
      // An account goes with all its contacts, as the run keeps it otherwise.
      const going = some(accounts);
      const named: Named = [
        [
          'AccountContactRelation',
          relations.filter(({ ofSource }) => ofSource).map(({ id }) => id),
        ],
        [
          'Contact',
          org
            .all('Contact')
            .filter(({ AccountId }) => next(2) === 0 || going.includes(String(AccountId)))
            .map(({ Id }) => Id),
        ],
        ['Account', going],
      ];
      const saidBefore = (await foreseen(org, named)).AccountContactRelation ?? 0;

      const { carried } = await carry(org, named);
      const lost = carried.answered('AccountContactRelation').notComingBack;
      for (const [name] of named) {
        expect(successes(carried.answered(name).outcomes), `${name}, ${seed}`).not.toContain(false);
      }
      await bringBack(org, named);

      expect(relations.length - held(org, 'AccountContactRelation').length, `${seed}`).toBe(lost);
      expect(saidBefore, `${seed}`).toBe(lost);
      told += lost;
    }
    expect(told).toBeGreaterThan(100);
  });
});
