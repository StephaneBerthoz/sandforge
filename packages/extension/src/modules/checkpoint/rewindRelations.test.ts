import { describe, expect, it } from 'vitest';

import { IndirectRelations, accountsByRound, type ContactRelation } from './rewindRelations.js';

/** Each contact `c<n>` goes along with the account `a<n>`; any other, with none. */
const ownOf = (contact: string): string | undefined =>
  contact.startsWith('c') ? `a${contact.slice(1)}` : undefined;

/** The relations of `pairs`, noted and put in order; the account `stays` is not deleted. */
function related(...pairs: Array<[contact: string, account: string]>) {
  const relations = new IndirectRelations(ownOf, (account) => account !== 'stays');
  const all = pairs.map(([contact, account]): ContactRelation => ({ contact, account }));
  all.forEach((relation) => relations.note(relation));
  relations.order();
  return {
    held: all.map((relation) => relations.heldBy(relation)),
    first: all.map((relation) => relations.sentFirst(relation)),
    rounds: Object.fromEntries(relations.waiting()),
  };
}

describe('IndirectRelations', () => {
  it('sends first the relation of a contact going along to an account that stays, which nothing waits for', () => {
    expect(related(['c1', 'a1'], ['c1', 'stays'])).toEqual({
      held: [undefined, 'a1'],
      first: [false, true],
      rounds: {},
    });
  });

  it('leaves a relation to go with the account it names, deleted before its contact’s own, however far they follow each other', () => {
    expect(related(['c1', 'a2'], ['c2', 'a3'], ['c4', 'a3'], ['c3', 'a3'])).toEqual({
      held: ['a1', 'a2', 'a4', undefined],
      first: [false, false, false, false],
      rounds: { a2: 1, a4: 1, a1: 2 },
    });
  });

  it('sends first, of accounts that wait for each other, the relations between them alone', () => {
    // a1 and a2 wait for each other; a1 for a3 besides, which waits for none; a4 for a1.
    expect(related(['c1', 'a2'], ['c2', 'a1'], ['c1', 'a3'], ['c4', 'a1'])).toEqual({
      held: ['a1', 'a2', 'a1', 'a4'],
      first: [true, true, false, true],
      rounds: { a1: 1 },
    });
  });

  it('sends first the relations of a chain past its last round, never more than five deletes of accounts', () => {
    const chain = Array.from({ length: 8 }, (_, n): [string, string] => [`c${n + 1}`, `a${n + 2}`]);

    const { first, rounds } = related(...chain);

    // a8 waits for a9, a7 for a8…: four rounds, and the rest freed of each other.
    expect(rounds).toEqual({ a8: 1, a7: 2, a6: 3, a5: 4, a4: 5 });
    expect(first).toEqual([true, true, true, false, false, false, false, false]);
  });

  it('says nothing of a contact the rewind sends on its own, or leaves', () => {
    expect(related(['sent', 'stays'], ['sent', 'a1'])).toEqual({
      held: [undefined, undefined],
      first: [false, false],
      rounds: {},
    });
  });
});

describe('accountsByRound', () => {
  it('counts the accounts of each round, the first ones first, and none when none waits', () => {
    const { rounds } = related(['c1', 'a2'], ['c2', 'a3'], ['c4', 'a3']);

    expect(accountsByRound(new Map(Object.entries(rounds)))).toEqual([2, 1]);
    expect(accountsByRound(new Map())).toEqual([]);
    expect(accountsByRound(new Map([['a1', 3]]))).toEqual([0, 0, 1]);
  });
});
