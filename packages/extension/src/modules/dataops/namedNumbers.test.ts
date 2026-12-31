import { describe, expect, it } from 'vitest';

import { labelledIn, namedNumbersIn } from './namedNumbers.js';
import { cpuTimer } from '../../test/cpuTime.js';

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
    const spent = cpuTimer();
    namedNumbersIn('1'.repeat(100_000));
    namedNumbersIn(`${'SSN '.repeat(25_000)}12345`);
    namedNumbersIn('219456789 '.repeat(10_000));
    expect(spent()).toBeLessThan(1_000);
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

  it('finds the number of an identity card, a passport or a tax register after its word', () => {
    for (const [text, number] of [
      ['DNI 12345678Z', '12345678Z'],
      ['Passport No: 12AB34567, issued 2020', '12AB34567'],
      ['Passport AB 123456 for', 'AB 123456'],
      ['Passport 123456789 files a claim', '123456789'],
      ['Passports AB1234500', 'AB1234500'],
      ['Reisepass C4VK5JR7T', 'C4VK5JR7T'],
      ['RUN 12345678-5', '12345678-5'],
      ['RUT 12.345.678', '12.345.678'],
      ["Driver's license D123-4567-8901", 'D123-4567-8901'],
      ['"passportNumber":"12AB34567"', '12AB34567'],
      ['\u65c5\u5238\u756a\u53f7\u306fTK1234567\u3067\u3059', 'TK1234567'],
      ['RSSMRA85M01H501Z', 'RSSMRA85M01H501Z'],
    ]) {
      expect(read(text), text).toEqual([`identity ${number}`]);
    }
  });

  it('takes no day, no year and no company for one', () => {
    for (const text of [
      'Passport 20271231',
      'Passport 31122027',
      'Passport 12312027',
      'Passport 2027-2037',
      'CNI - RIB DE89 3704 0044 0532 0130 00',
      'Passport OK 4111 1111 1111 1111',
      'BSN 20271231',
      'Passport 12345',
      'Passports 1234500',
      'ID card 2500000',
      'Passport 1234500 KB',
      'DNI 12345678 personas',
      'RUN 12345678',
      'Passport 2027',
      'Passport AB12',
      'Passport 12345678901234567',
      'NIF B12345678',
      'NIF 501234567',
      'RUT 76.123.456-7',
      'test run 12.345.678-9',
    ]) {
      expect(read(text), text).toEqual([]);
    }
  });

  it('takes a time in proportion to the text', () => {
    for (const text of ['SSN ', 'passport 1', 'passport a-', '1', '219456789 ', 'abc', 'dni:']) {
      const spent = cpuTimer();
      namedNumbersIn(`${text.repeat(131_072 / text.length)}12345`);
      expect(spent(), text).toBeLessThan(2_000);
    }
  });
});
