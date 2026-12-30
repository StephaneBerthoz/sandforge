import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { nirsWithTheirKey, provenNumbersIn } from './provenNumbers.js';

/** What of a text proves what it is, each with its kind. */
const proven = (text: string): string[] =>
  provenNumbersIn(text).map(({ start, end, kind }) => `${kind} ${text.slice(start, end)}`);

describe('provenNumbersIn', () => {
  it.each([
    ['IBAN FR76 3000 6000 0112 3456 7890 189 le 12', 'iban FR76 3000 6000 0112 3456 7890 189'],
    ['carte 4111 1111 1111 1111 12/27', 'card 4111 1111 1111 1111'],
    ['NIR 1 85 05 78 006 084 91.', 'ssn 1 85 05 78 006 084 91'],
    ['NIR 185057800608491', 'ssn 185057800608491'],
    ['NIR 1 85 05 78 006 084', 'ssn 1 85 05 78 006 084'],
    ['SSN 123-45-6789', 'ssn 123-45-6789'],
    ['au +33 7 11 22 33 44 ce soir', 'phone +33 7 11 22 33 44'],
    ['au +33 (0)7.11.22.33.44', 'phone +33 (0)7.11.22.33.44'],
    ['au 07 11 22 33 44', 'phone 07 11 22 33 44'],
    // With the spaces French typography writes.
    ['au 07\u00a011\u00a022\u00a033\u00a044', 'phone 07\u00a011\u00a022\u00a033\u00a044'],
  ])('finds the number that proves what it is: %s', (text, expected) => {
    expect(proven(text)).toEqual([expected]);
  });

  it.each([
    'Total 12 500 000 EUR',
    '12 345 678 901 234',
    'le 12/03/2026 à 10:30',
    'commande 4500 1234 77',
    // An IBAN, a card and a social security number whose keys do not hold.
    'FR77 3000 6000 0112 3456 7890 189',
    '4111 1111 1111 1112',
    '185057800608492',
    'réf. 2026-12-01',
    'no digit at all',
  ])('finds none in what has the shape of one, or none: %s', (text) => {
    expect(proven(text)).toEqual([]);
  });

  it('tells a phone from the card, the IBAN or the social security number right after it', () => {
    expect(proven('+33 7 11 22 33 44 4111 1111 1111 1111')).toEqual([
      'phone +33 7 11 22 33 44',
      'card 4111 1111 1111 1111',
    ]);
    expect(proven('07 11 22 33 44 FR76 3000 6000 0112 3456 7890 189')).toEqual([
      'phone 07 11 22 33 44',
      'iban FR76 3000 6000 0112 3456 7890 189',
    ]);
  });

  it('costs no more a number however many a text of a million characters holds', () => {
    const text = 'au 07 11 22 33 44, carte 4111 1111 1111 1111. '.repeat(20_000);
    const worked = cpuTimer();
    expect(provenNumbersIn(text)).toHaveLength(40_000);
    expect(worked()).toBeLessThan(6_000);
  });
});

describe('nirsWithTheirKey', () => {
  it('finds one of Corsica, whose department counts as a number for its key', () => {
    const key = 97 - Number(1_850_519_006_084n % 97n);
    const text = `NIR 1 85 05 2A 006 084 ${String(key).padStart(2, '0')}`;
    expect(nirsWithTheirKey(text)).toEqual([[4, text.length]]);
  });

  it('leaves one whose key is another, or that has none', () => {
    expect(nirsWithTheirKey('1 85 05 78 006 084 92')).toEqual([]);
    expect(nirsWithTheirKey('1 85 05 78 006 084')).toEqual([]);
  });
});
