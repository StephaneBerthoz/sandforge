import { describe, expect, it } from 'vitest';

import { PEOPLE_WORDS, WHICH, saysWhichOne, saysWhoseOrWhich, wordsOf } from './name-words.js';

describe('the words beside a phone or a number', () => {
  it('tells which number it is in each language, and whose', () => {
    for (const word of ['2', 'numero', 'nummer', 'bango', 'home', 'casa', 'privat', 'ufficio']) {
      expect(saysWhichOne(word), word).toBe(true);
    }
    for (const word of ['client', 'cliente', 'kunden', 'contatto', 'klant', 'firma', 'verified']) {
      expect(saysWhichOne(word), word).toBe(false);
      expect(saysWhoseOrWhich(word), word).toBe(true);
    }
  });

  it('takes no word for a thing, a count or an amount', () => {
    for (const word of ['tip', 'app', 'plan', 'orders', 'pedidos', 'coste', 'anzahl', 'dossier']) {
      expect(saysWhoseOrWhich(word), word).toBe(false);
    }
  });

  it('holds each word without an accent, in lower case, as an API name gives it', () => {
    for (const word of [...PEOPLE_WORDS, ...WHICH]) expect(word).toMatch(/^[a-z]+$/);
    expect(wordsOf('one two', 'three')).toEqual(new Set(['one', 'two', 'three']));
  });
});
