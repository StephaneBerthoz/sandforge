import { describe, expect, it, vi } from 'vitest';

import { MemoryRemovalOrg, relatedElsewhereWords } from '../../test/memoryRemovalOrg.js';
import { limitSplitting } from '../common/governorLimit.js';
import {
  freeAccounts,
  mayBeForRelations,
  refusedForRelations,
  relationsToOthers,
  type FreeHooks,
  type HoldingRelation,
} from './contactRelations.js';

/*
 * The relations of an account's contacts to other accounts, for which
 * Salesforce refuses the account (live, 27/12): deleted for it to go, once it
 * refused it for one, and never brought back.
 */

const RELATION = 'AccountContactRelation';
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const [NINE, TEN] = [id('001', 9), id('001', 10)];

/** `contacts` contacts of the account 9, each related to the account 1 or 2 beside its own. */
function related(contacts: number, pageSize?: number): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({}, pageSize === undefined ? {} : { pageSize });
  for (let n = 1; n <= contacts; n++) {
    org.add('Contact', { Id: id('003', n), LastName: `Contact ${n}`, AccountId: NINE });
    org.add(RELATION, {
      Id: id('07k', n),
      AccountId: NINE,
      ContactId: id('003', n),
      IsDirect: true,
    });
    org.add(RELATION, {
      Id: id('07k', 10_000 + n),
      AccountId: id('001', (n % 2) + 1),
      ContactId: id('003', n),
      IsDirect: false,
    });
  }
  return org;
}

const WORDS = `DELETE_FAILED: ${relatedElsewhereWords([{ Id: id('003', 1), LastName: 'One' }])}`;

/** Free the account 9, and what it told. */
async function freed(org: MemoryRemovalOrg, more: Partial<FreeHooks> = {}, words = WORDS) {
  const deleted: HoldingRelation[] = [];
  const said: string[] = [];
  const outcome = await freeAccounts(org, new Map([[NINE, words]]), {
    stopped: () => false,
    splitting: limitSplitting(),
    onDeleted: (relations) => deleted.push(...relations),
    say: (reason) => said.push(reason),
    ...more,
  });
  return { ...outcome, freed: outcome.freed, deleted, said };
}

const indirect = (org: MemoryRemovalOrg) =>
  org.all(RELATION).filter((row) => row.IsDirect === false);

describe('freeAccounts', () => {
  it('deletes every relation of its contacts to other accounts, past what a read gives at once, and never the one to their own', async () => {
    for (const pageSize of [undefined, 700]) {
      const org = related(2_300, pageSize);

      const outcome = await freed(org);

      expect(outcome).toMatchObject({ freed: [NINE], stopped: false, said: [] });
      expect(outcome.deleted).toHaveLength(2_300);
      expect(outcome.deleted[0]).toEqual({
        id: id('07k', 10_001),
        own: NINE,
        contact: id('003', 1),
        lastName: 'Contact 1',
        account: id('001', 2),
      });
      expect(indirect(org)).toEqual([]);
      expect(org.all(RELATION)).toHaveLength(2_300);
    }
  });

  it('reads past one page the relations of a few contacts to many accounts', async () => {
    const org = related(1);
    for (let n = 1; n <= 2_500; n++) {
      org.add(RELATION, {
        Id: id('07k', 20_000 + n),
        AccountId: id('001', 100 + n),
        ContactId: id('003', 1),
        IsDirect: false,
      });
    }

    expect((await freed(org)).deleted).toHaveLength(2_501);
    expect(indirect(org)).toEqual([]);
  });

  it('leaves those to the accounts it is told may go', async () => {
    const org = related(4);

    const outcome = await freed(org, { left: (account) => account === id('001', 1) });

    expect(outcome.deleted).toHaveLength(2);
    expect(indirect(org).map((row) => row.AccountId)).toEqual([id('001', 1), id('001', 1)]);
  });

  it('deletes none of an account refused for another record', async () => {
    const org = related(2);

    expect(
      await freed(org, {}, 'DELETE_FAILED: some opportunities of this account were closed won'),
    ).toEqual({ freed: [], stopped: false, deleted: [], said: [] });
    expect(org.deletes).toEqual([]);
  });

  it('deletes none when some could not be read, saying why', async () => {
    const org = related(450);
    const query = org.query.bind(org);
    let reads = 0;
    vi.spyOn(org, 'query').mockImplementation((soql: string) =>
      soql.includes(`FROM ${RELATION}`) && ++reads === 2
        ? Promise.reject(new Error('REQUEST_LIMIT_EXCEEDED'))
        : query(soql),
    );

    expect(await freed(org)).toEqual({
      freed: [],
      stopped: false,
      deleted: [],
      said: [
        'Relations of its contacts to other accounts could not be read: REQUEST_LIMIT_EXCEEDED',
      ],
    });
    expect(org.deletes).toEqual([]);
  });

  it('says why some could not be deleted, and frees nothing when none could', async () => {
    const some = related(3);
    some.refuse.set(id('07k', 10_001), 'No.');
    const none = related(1);
    none.refuse.set(id('07k', 10_001), 'No.');
    const said = [
      'Relations of its contacts to other accounts could not be deleted: DELETE_FAILED: No.',
    ];

    expect(await freed(some)).toMatchObject({ freed: [NINE], said });
    expect(await freed(none)).toEqual({ freed: [], stopped: false, deleted: [], said });
  });

  it('sends nothing once stopped, as it reads included', async () => {
    for (const reads of [0, 1, 2]) {
      const org = related(3);
      let asked = 0;

      const outcome = await freed(org, { stopped: () => asked++ >= reads });

      expect(outcome).toEqual({ freed: [], stopped: true, deleted: [], said: [] });
      expect(org.deletes).toEqual([]);
    }
  });
});

describe('relationsToOthers', () => {
  it('names the accounts contacts are related to beside their own', async () => {
    const org = related(2);

    expect(await relationsToOthers(org, [id('003', 1)], () => false)).toEqual([
      { id: id('07k', 10_001), contact: id('003', 1), account: id('001', 2) },
    ]);
    expect(await relationsToOthers(org, [id('003', 1)], () => true)).toBeUndefined();
  });
});

describe('refusedForRelations', () => {
  const names = (...lastNames: Array<string | undefined>) =>
    lastNames.map((lastName) => (lastName === undefined ? {} : { lastName }));

  it('takes the org’s words for it, in English', () => {
    expect(refusedForRelations(WORDS, names(undefined))).toBe(true);
    expect(refusedForRelations('DELETE_FAILED: No.', names('Made since'))).toBe(false);
    expect(refusedForRelations(WORDS, [])).toBe(false);
  });

  it('takes, of an org that answers in another language, the name of one of the contacts', () => {
    const french =
      'DELETE_FAILED: Vous ne pouvez pas supprimer ce compte, car un ou plusieurs de ses ' +
      'contacts directs sont associés à d’autres comptes.: Durand, Le Goff\n';

    expect(refusedForRelations(french, names('Le Goff'))).toBe(true);
    expect(refusedForRelations(french, names('Goff', undefined, ' '))).toBe(false);
  });

  it('takes no name for it in the refusal, in English, of an account held by another record of that name', () => {
    const wonDeal =
      'DELETE_FAILED: Your attempt to delete Durand could not be completed because some ' +
      'opportunities in the account were closed won.: Durand\n';

    expect(refusedForRelations(wonDeal, names('Durand'))).toBe(false);
  });
});

it('keeps an account of another key out of what it frees', async () => {
  const org = related(1);

  const outcome = await freeAccounts(
    org,
    new Map([
      [NINE, WORDS],
      [TEN, WORDS],
    ]),
    {
      stopped: () => false,
      splitting: limitSplitting(),
      onDeleted: () => undefined,
      say: () => undefined,
    },
  );

  expect(outcome.freed).toEqual([NINE]);
});

describe('mayBeForRelations', () => {
  it('leaves out an account refused, in English, for another record, and keeps one refused in another language', () => {
    expect(mayBeForRelations(WORDS)).toBe(true);
    expect(
      mayBeForRelations(
        'DELETE_FAILED: Your attempt to delete One could not be completed because it is ' +
          'associated with the following cases.: 00001000',
      ),
    ).toBe(false);
    expect(mayBeForRelations('DELETE_FAILED: Impossible de supprimer ce compte : One')).toBe(true);
  });
});
