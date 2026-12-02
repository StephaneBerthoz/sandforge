import { describe, it, expect } from 'vitest';

import { IBAN_PATTERN_SOURCE, ibanLengthAt, passesLuhn } from './paymentIdentifiers.js';

/** The examples the national registries publish, as written on paper and run together. */
const OFFICIAL_IBANS = [
  'DE89 3704 0044 0532 0130 00',
  'GB29 NWBK 6016 1331 9268 19',
  'FR14 2004 1010 0505 0001 3M02 606',
  'FR76 3000 6000 0112 3456 7890 189',
  'NO93 8601 1117 947',
  'BE68 5390 0754 7034',
  'NL91ABNA0417164300',
  'CH9300762011623852957',
  'IT60X0542811101000000123456',
  'ES9121000418450200051332',
  // The last country the registry added, in its release 99.
  'HN54PISA00000000000000123124',
];

describe('ibanLengthAt', () => {
  it.each(OFFICIAL_IBANS)('reads %s whole as an IBAN', (iban) => {
    expect(ibanLengthAt(iban)).toBe(iban.length);
  });

  it('takes no code that a country gives no IBAN, nor a code of the right shape whose check fails', () => {
    // The sample cases of a scratch org name their products so: a part
    // number, never an account.
    expect(ibanLengthAt('GC5060KW2B77810X4')).toBeUndefined();
    expect(ibanLengthAt('DB0000000K')).toBeUndefined();
    // One digit off: the check digits no longer hold.
    expect(ibanLengthAt('DE89370400440532013001')).toBeUndefined();
  });

  it('takes no IBAN shorter than its country writes them', () => {
    expect(ibanLengthAt('DE8937040044053201300')).toBeUndefined();
  });

  it('stops an IBAN where its country says it ends, a word written after it left out', () => {
    expect(ibanLengthAt('BE68 5390 0754 7034 THEN')).toBe('BE68 5390 0754 7034'.length);
    expect(ibanLengthAt('DE89370400440532013000ABCD')).toBe('DE89370400440532013000'.length);
  });

  it('finds the start of an IBAN only at a country a registry lists', () => {
    const pattern = new RegExp(IBAN_PATTERN_SOURCE);

    expect(pattern.test('Pay to DE89370400440532013000')).toBe(true);
    expect(pattern.test('Generator GC5060KW2B77810X4')).toBe(false);
    expect(pattern.test('Aemail00DB0000000KlV9Aemail')).toBe(false);
  });
});

describe('passesLuhn', () => {
  it('passes a card number and fails one with a digit off', () => {
    expect(passesLuhn('4111111111111111')).toBe(true);
    expect(passesLuhn('5500000000000004')).toBe(true);
    expect(passesLuhn('4111111111111112')).toBe(false);
  });
});
