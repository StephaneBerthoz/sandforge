import { describe, expect, it } from 'vitest';

import { labelledIn, namedNumbersIn } from './namedNumbers.js';

/** What is found in a text, each number with its kind. */
const read = (text: string, before?: string): string[] =>
  namedNumbersIn(text, before === undefined ? undefined : () => before).map(
    ({ start, end, kind }) => `${kind} ${text.slice(start, end)}`,
  );

describe('namedNumbersIn', () => {
  it('finds a number right after the word that names it, whatever signs stand between the two', () => {
    for (const text of [
      'SSN 219456789',
      'ssn#219456789',
      '**SSN:** 219456789',
      'SSN number is 219456789, she says',
      'SSN\n219456789',
      '"ssn" : "219456789"',
      '<Ssn__c>219456789</Ssn__c>',
    ]) {
      expect(read(text), text).toEqual(['ssn 219456789']);
    }
  });

  it('finds none a word stands before of another kind, nor one of another shape', () => {
    for (const text of [
      'Order 219456789',
      'SSN of the order 219456789',
      'SSN 21945678',
      'SSN 2194567890',
      'SSN 219456789-0001',
      'lesson 219456789',
      'Call Nino, 123456',
    ]) {
      expect(read(text), text).toEqual([]);
    }
  });

  it('reads a word that says another thing in a sentence where it is in capitals, or names a key', () => {
    expect(read('SIN 046 454 286')).toEqual(['ssn 046 454 286']);
    expect(read('customer_sin=046454286')).toEqual(['ssn 046454286']);
    expect(read('Envase sin 046 454 286 unidades')).toEqual([]);
  });

  it('reads the word that stands before the text, in the cell or on the label beside it', () => {
    expect(read('219456789', 'SSN\n')).toEqual(['ssn 219456789']);
    expect(read('219456789', 'Order ')).toEqual([]);
  });

  it('finds several, in the order they stand', () => {
    expect(read('SSN 219456789, NINO QQ123456C, SSN 219-45-6780')).toEqual([
      'ssn 219456789',
      'ssn QQ123456C',
      'ssn 219-45-6780',
    ]);
  });

  it('reads 100,000 digits in a row, and as many of its words, at once', () => {
    const start = performance.now();
    namedNumbersIn('1'.repeat(100_000));
    namedNumbersIn(`${'SSN '.repeat(25_000)}12345`);
    namedNumbersIn('219456789 '.repeat(10_000));
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe('labelledIn', () => {
  it('gives the words of a key whose name runs them together, and where its value starts', () => {
    const text = '{"customerSsn":"219456789"}';
    expect(
      [...labelledIn(text)].map(({ said, from, at }) => [said.slice(0, from), text.slice(at)]),
    ).toEqual([['customer ssn: ', '219456789"}']]);
    expect([...labelledIn('ssn: 219456789, a=1')]).toEqual([]);
  });
});
