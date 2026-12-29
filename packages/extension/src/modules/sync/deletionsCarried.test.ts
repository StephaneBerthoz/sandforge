import { describe, expect, it } from 'vitest';
import { MAY_HAVE_BEEN_WRITTEN } from '../../core/engine/brokenCall.js';
import { MemoryRemovalOrg, type MemoryChild } from '../../test/memoryRemovalOrg.js';
import { fakeId } from '../../test/sampleSource.js';
import { DeletionsCarried, type DeletionsCarriedDeps } from './deletionsCarried.js';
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
  ],
  Contact: [
    { childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true },
    { childSObject: 'Note__c', field: 'Contact__c', cascadeDelete: true },
  ],
};

const [A1, A2, OTHER] = [fakeId('001', 1), fakeId('001', 2), fakeId('001', 9)];
const [C1, C2, C3] = [fakeId('003', 1), fakeId('003', 2), fakeId('003', 3)];
const N1 = fakeId('a00', 1);
const K1 = fakeId('500', 1);
const R1 = fakeId('07k', 1);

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
  const idsOf = new Map(named);
  const carried = new DeletionsCarried({
    order: named.map(([name]) => name),
    named: async (name) => idsOf.get(name) ?? [],
    describe: async (name) => ({
      creatable: new Set<string>(),
      references: new Set<string>(),
      deletedWith: new Set(
        (CHILDREN[name] ?? [])
          .filter(({ cascadeDelete }) => cascadeDelete)
          .map(({ childSObject, field }) => `${childSObject}.${field}`),
      ),
    }),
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
    },
    onDeleted: (name, ids) => {
      deleted.set(name, [...(deleted.get(name) ?? []), ...ids]);
    },
    ...deps,
  });
  let stopped: unknown;
  try {
    for (const [name, ids] of named) {
      await carried.carry(
        name,
        ids.filter((id) => !kept.includes(id)),
      );
    }
    await carried.rest();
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
    expect(sent(org)).toEqual(['Contact 1', 'Account 2']);
    expect(held(org, 'Contact')).toEqual([]);
    for (const [name, ids] of named) {
      expect(successes(carried.answered(name).outcomes)).toEqual(ids.map(() => true));
      expect(carried.answered(name).unanswered).toBe(false);
      expect([...(deleted.get(name) ?? [])].sort()).toEqual([...ids].sort());
    }

    const back = await undeleteRunDeletions({
      org,
      plan: named.map(([objectApiName, ids]) => ({ objectApiName, ids })),
      undelete: (ids) => org.undelete(ids),
      settleNotInBin: true,
    });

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

  it('delete the relations of a contact to other accounts when the org refuses its account for them', async () => {
    const org = target();
    org.add('AccountContactRelation', {
      Id: R1,
      AccountId: OTHER,
      ContactId: C1,
      IsDirect: false,
    });

    const { carried } = await carry(org, [
      ['Contact', [C1]],
      ['Account', [A1]],
    ]);

    expect(sent(org)).toEqual(['Account 1', 'AccountContactRelation 1', 'Account 1']);
    expect(successes(carried.answered('Account').outcomes)).toEqual([true]);
    expect(carried.answered('Account').notes).toEqual([
      '1 relation(s) to other accounts of the contacts that go with these accounts were deleted ' +
        'first, as Salesforce asks before it deletes an account: the removal of the run cannot ' +
        'bring those relations back.',
    ]);
    const { left } = await undeleteRunDeletions({
      org,
      plan: [
        { objectApiName: 'Contact', ids: [C1] },
        { objectApiName: 'Account', ids: [A1] },
      ],
      undelete: (ids) => org.undelete(ids),
      settleNotInBin: true,
    });
    expect(left).toEqual([]);
    expect(held(org, 'Contact')).toContain(C1);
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
      'Whether 1 record(s) of Contact went with the record(s) of Account they hang from is not ' +
        'known, the answer to that delete being lost: the next run looks for them.',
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
        describe: async () => ({
          creatable: new Set<string>(),
          references: new Set<string>(),
          deletedWith: new Set(['Ring__c.Next__c']),
        }),
        write: async (_name, ids) => ({
          outcomes: ids.map(() => ({ success: true, errors: [] })),
          notes: [],
        }),
      },
    });

    expect(successes(carried.answered('Ring__c').outcomes)).toEqual([true, true]);
  });
});
