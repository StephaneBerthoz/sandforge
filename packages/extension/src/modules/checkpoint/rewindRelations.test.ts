import { describe, expect, it } from 'vitest';

import { relationSentFirst } from './rewindRelations.js';

/** The rewind deletes every account but the one named `stays`. */
const deleted = (account: string): boolean => account !== 'stays';

const relation = (account: string) => ({ contact: 'c1', account });

describe('relationSentFirst', () => {
  it('sends first the relation of a contact that goes along with its own account, whether the other account goes or stays', () => {
    const along = { own: 'a1', along: true };

    expect(relationSentFirst(relation('stays'), along, deleted)).toBe(true);
    expect(relationSentFirst(relation('a2'), along, deleted)).toBe(true);
  });

  it('sends first the relation of a contact deleted on its own to an account deleted too, which nothing would bring back, and leaves the others to go with the contact', () => {
    const alone = { own: 'stays', along: false };

    expect(relationSentFirst(relation('a2'), alone, deleted)).toBe(true);
    expect(relationSentFirst(relation('stays'), { own: 'a1', along: false }, deleted)).toBe(false);
  });

  it('leaves a contact’s relation to its own account to go with the contact', () => {
    expect(relationSentFirst(relation('a1'), { own: 'a1', along: true }, deleted)).toBe(false);
    expect(relationSentFirst(relation('a1'), { own: 'a1', along: false }, deleted)).toBe(false);
  });

  it('leaves the relation of a contact that stays to go with the account it names, which brings it back', () => {
    expect(relationSentFirst(relation('a2'), undefined, deleted)).toBe(false);
  });
});
