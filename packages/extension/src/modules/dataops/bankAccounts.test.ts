import { describe, expect, it } from 'vitest';

import { bankAccountsIn } from './bankAccounts.js';

/** What is found in a text, each account with its kind. */
const read = (text: string, before?: string): string[] =>
  bankAccountsIn(text, before === undefined ? undefined : () => before).map(
    ({ start, end, kind }) => `${kind} ${text.slice(start, end)}`,
  );

describe('bankAccountsIn', () => {
  it('finds an IBAN however it is typed, from its country to its last character', () => {
    for (const iban of [
      'FR1420041010050500013M02606',
      'fr14 2004 1010 0505 0001 3m02 606',
      'FR14 20041 01005 0500013M026 06',
      'FR14-2004-1010-0505-0001-3M02-606',
      'gb29 nwbk 6016 1331 9268 19',
      'nl91.abna.0417.1643.00',
    ]) {
      expect(read(`Pay ${iban}, please`), iban).toEqual([`iban ${iban}`]);
    }
  });

  it('stops where its country says it ends, and leaves what is typed after it', () => {
    expect(read('fr76 3000 6000 0112 3456 7890 189 12/03/2026')).toEqual([
      'iban fr76 3000 6000 0112 3456 7890 189',
    ]);
    expect(read('DE89370400440532013000ABCD')).toEqual(['iban DE89370400440532013000']);
  });

  it('takes none for a code, whose check digits do not hold', () => {
    for (const text of [
      'FR14 2004 1010 0505 0001 3M02 607',
      'de89 3704 0044 0532 0130 01',
      'AB12 3456 7890 1234 5678',
      'xfr1420041010050500013m02606',
      '550e8400-e29b-ad12-a716-446655440000',
    ]) {
      expect(read(text), text).toEqual([]);
    }
  });

  it('finds a French RIB by its key, and by its word where the key is wrong', () => {
    expect(read('20041 01005 0500013M026 06')).toEqual(['account 20041 01005 0500013M026 06']);
    expect(read('20041 01005 0500013M026 07')).toEqual([]);
    expect(read('RIB: 20041 01005 0500013M026 07')).toEqual(['account 20041 01005 0500013M026 07']);
    expect(read('0123456789 20041 01005 0500013M026 06')).toEqual([]);
  });

  it('takes what follows the word that names it, a figure wrong or missing, and no date', () => {
    expect(read('IBAN FR76 3000 6000 0112 3456 7890 180')).toEqual([
      'iban FR76 3000 6000 0112 3456 7890 180',
    ]);
    expect(read('IBAN: FR76 3000 6000 0112')).toEqual(['iban FR76 3000 6000 0112']);
    expect(read('BBAN 3000 6000 0112 3456')).toEqual(['account 3000 6000 0112 3456']);
    expect(read('IBAN 2026-12-31 1030')).toEqual([]);
    expect(read('IBAN 12/03/2026 1030')).toEqual([]);
    expect(read('IBAN 123456')).toEqual([]);
  });

  it('reads the word that stands before the text, in the cell or on the label beside it', () => {
    expect(read('FR76 3000 6000 0112', 'IBAN\n')).toEqual(['iban FR76 3000 6000 0112']);
    expect(read('FR76 3000 6000 0112', 'Order ')).toEqual([]);
  });

  it('finds several, in the order they stand', () => {
    expect(
      read('RIB 20041 01005 0500013M026 06, IBAN fr1420041010050500013m02606, order 20041'),
    ).toEqual(['account 20041 01005 0500013M026 06', 'iban fr1420041010050500013m02606']);
  });
});
