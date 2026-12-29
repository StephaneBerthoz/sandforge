import { describe, expect, it } from 'vitest';
import {
  neverBackSaidAs,
  NOT_REMADE_ALONE_WORDS,
  NOT_REMADE_WORDS,
  notRemadeWordsOf,
} from './notRemade.js';

const NOT_IN_BIN = 'UNDELETE_FAILED: Entity is not in the recycle bin';
const NOT_ALONE = 'UNDELETE_FAILED: Entity type is not undeletable';
const ANOTHER = 'INSUFFICIENT_ACCESS: no rights';

describe('the reasons of records a rewind did not make again', () => {
  it('say each in words of its own, with what makes it again, and leave the others as the org gave them', () => {
    expect(neverBackSaidAs([ANOTHER, NOT_IN_BIN, NOT_ALONE], notRemadeWordsOf)).toEqual([
      ANOTHER,
      NOT_REMADE_WORDS,
      NOT_REMADE_ALONE_WORDS,
    ]);
    for (const words of [NOT_REMADE_WORDS, NOT_REMADE_ALONE_WORDS]) {
      expect(words).toContain('--accept-recreate');
    }
  });

  it('are left out once none of those records stays deleted', () => {
    expect(neverBackSaidAs([NOT_IN_BIN, ANOTHER, NOT_ALONE])).toEqual([ANOTHER]);
  });
});
