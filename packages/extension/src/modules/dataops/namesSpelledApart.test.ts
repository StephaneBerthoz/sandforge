import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { spelledApartIn } from './namesSpelledApart.js';

describe('spelledApartIn', () => {
  it.each([
    ['CV-Marie-Dupont.pdf', 'CV Marie Dupont.pdf'],
    ['See /docs/Marie/Dupont today', 'docs Marie Dupont'],
    ['/Marie/Dupont', 'Marie Dupont'],
    ['C:\\Users\\Marie\\Dupont', 'Users Marie Dupont'],
    ['Lunch with Marie and Paul Dupont', 'Marie Dupont'],
    ['Marie & Paul Dupont, Lyon', 'Marie Dupont'],
    ['Marie et Paul Le Vorlatin', 'Marie Le Vorlatin'],
  ])('puts side by side the names of %s', (text, both) => {
    expect(spelledApartIn(text)?.both).toEqual([both]);
  });

  it.each([
    ['D U P O N T', ['DUPONT']],
    ['M A R I E  D U P O N T', ['MARIE', 'DUPONT']],
    ['D.U.P.O.N.T', ['DUPONT']],
  ])('writes whole the letters of %s', (text, whole) => {
    expect(spelledApartIn(text)).toEqual({ both: [], whole });
  });

  it.each([
    'Jean-Marie Dupont',
    'Marie and the Dupont file',
    'due 2026-12-31',
    'a follow-up',
    'and/or',
    'P. J. Dupont',
    'https://acme.example/docs/marie/dupont',
    '',
  ])('reads nothing of %s', (text) => {
    expect(spelledApartIn(text)).toBeUndefined();
  });

  it('reads a long text of hyphens, of letters and of names as fast as another', () => {
    for (const piece of ['a-', 'a ', 'Marie and ', '/a', 'Aa ']) {
      const text = piece.repeat(131_072 / piece.length);
      const worked = cpuTimer();
      spelledApartIn(text);
      expect(worked(), piece).toBeLessThan(2_000);
    }
  });
});
