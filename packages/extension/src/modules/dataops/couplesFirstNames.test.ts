import { describe, expect, it } from 'vitest';
import { firstNamesOfACouple, wholeNamesOfACouple } from './couplesFirstNames.js';

describe('firstNamesOfACouple', () => {
  it.each(['Odile & Marc', 'Odile et Marc', 'Odile / Marc', 'Odile+Marc', 'Odile and Marc'])(
    'gives each of the two, and both joined otherwise: %s',
    (first) => {
      const names = firstNamesOfACouple(first);
      expect(names.slice(0, 2)).toEqual(['Odile', 'Marc']);
      expect(names).toContain('Marc et Odile');
      expect(names).toContain('Odile Marc');
      expect(names).not.toContain(first);
    },
  );

  it('takes one no list knows beside one it does', () => {
    expect(firstNamesOfACouple('Zelmirande & Paul').slice(0, 2)).toEqual(['Zelmirande', 'Paul']);
  });

  it.each([
    'Jean Marc',
    'Jean-Marc',
    'Marie',
    'Research & Development',
    'Sales and Marketing',
    'Paul & Sales',
    'R & D',
    'Odile & Marc & Léa',
    '',
  ])('gives none for a name of one, a service or a list: %s', (first) => {
    expect(firstNamesOfACouple(first)).toEqual([]);
  });
});

describe('wholeNamesOfACouple', () => {
  it('gives the whole name of each', () => {
    expect(wholeNamesOfACouple('Odile & Marc Vasseur')).toEqual(['Odile Vasseur', 'Marc Vasseur']);
    expect(wholeNamesOfACouple('Jean et Anne de Kervran')).toEqual([
      'Jean de Kervran',
      'Anne de Kervran',
    ]);
  });

  it.each([
    'Odile Vasseur',
    'Dupont & Fils',
    'Ernst & Young France',
    'Marie de Kervran',
    'Odile & Marc',
  ])('gives none for one person or a company: %s', (name) => {
    expect(wholeNamesOfACouple(name)).toEqual([]);
  });
});
