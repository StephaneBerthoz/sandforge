import { describe, expect, it } from 'vitest';

import { wordsRegex } from './wordsRegex.js';

describe('wordsRegex', () => {
  it('finds one of its phrases as words of their own, and not within a longer word', () => {
    const phrases = wordsRegex('sex', 'opt ?outs?');
    expect(['sex', 'patient sex', 'email opt out', 'optout 2'].every((t) => phrases.test(t))).toBe(
      true,
    );
    expect(['unisex', 'essex', 'sexe', 'adopt outreach'].some((t) => phrases.test(t))).toBe(false);
  });

  it('takes an accented letter beside a phrase for a part of its word', () => {
    expect(wordsRegex('retrait').test('retrait\u00e9')).toBe(false);
  });
});
