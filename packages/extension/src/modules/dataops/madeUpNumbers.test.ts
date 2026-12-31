import { describe, expect, it } from 'vitest';

import {
  holdsNobodysNumber,
  isKeptForFiction,
  numberAsTyped,
  numberInPlaceOf,
  phoneAsTyped,
  phoneInPlaceOf,
} from './madeUpNumbers.js';

/** Draws spread over the 64 bits, the first and the last among them. */
const DRAWS = [0n, 1n, 9_999n, 10_000n, 123_456_789_012n, 2n ** 63n, 2n ** 64n - 1n];

describe('the number written in place of a phone', () => {
  it('is one kept for fiction, with its country code where the number had one and the field takes it', () => {
    for (const drawn of DRAWS) {
      const last = String(drawn % 10_000n).padStart(4, '0');
      expect(numberInPlaceOf('phone', 33_612_345_678, 18, drawn)).toBe(Number(`3363998${last}`));
      expect(numberInPlaceOf('phone', 612_345_678, 18, drawn)).toBe(Number(`63998${last}`));
      // Eleven digits read, a field that takes ten: the one without its code.
      expect(numberInPlaceOf('phone', 33_612_345_678, 10, drawn)).toBe(Number(`63998${last}`));
      // Too few typed to be a number, and room for one.
      expect(numberInPlaceOf('phone', 12, 18, drawn)).toBe(Number(`63998${last}`));
    }
  });

  it('is none where the field has no room for one, nor says it has', () => {
    expect(numberInPlaceOf('phone', 12_345_678, 8, 7n)).toBeNull();
    expect(numberInPlaceOf('phone', 12_345_678, undefined, 7n)).toBeNull();
    expect(numberInPlaceOf('phone', 612_345_678, undefined, 7n)).toBe(639_980_007);
  });
});

describe('the number written in place of one that identifies someone', () => {
  it('has as many digits, of those the field takes, and never one more once held as a number', () => {
    for (const drawn of DRAWS) {
      for (let digits = 1; digits <= 18; digits++) {
        const held = Number('1'.repeat(digits));
        const written = numberInPlaceOf('identity', held, 18, drawn);
        expect(BigInt(written ?? 0).toString(), `${digits} ${drawn}`).toHaveLength(digits);
      }
      expect(String(numberInPlaceOf('account', 4_111_111_111_111_111, 8, drawn))).toHaveLength(8);
      expect(String(numberInPlaceOf('identity', -185_077, 18, drawn))).toMatch(/^[1-9]\d{5}$/);
    }
  });

  it('has the digits of the number read where the describe does not say how many the field takes', () => {
    expect(String(numberInPlaceOf('identity', 123_456_789, undefined, 5n))).toHaveLength(9);
    expect(String(numberInPlaceOf('identity', 0, undefined, 5n))).toHaveLength(1);
  });
});

describe('a number kept for fiction', () => {
  it('is one of the ten thousand of the range, with its country code or without', () => {
    for (const held of [33_639_980_000, 33_639_989_999, 639_980_000, 639_989_999]) {
      expect(isKeptForFiction(held), String(held)).toBe(true);
    }
    for (const held of [33_639_979_999, 33_639_990_000, 639_990_000, 33_612_345_678, 0, NaN]) {
      expect(isKeptForFiction(held), String(held)).toBe(false);
    }
  });
});

describe('a number as a text of the record may say it', () => {
  it('is its digits, whichever way a read gave it', () => {
    for (const held of [33_612_345_678, '33612345678', '33612345678.0', '3.3612345678E10']) {
      expect(numberAsTyped(held), String(held)).toBe('33612345678');
    }
    expect(numberAsTyped('1.85077512345678E14')).toBe('185077512345678');
  });

  it('is none of few digits, with decimals, or that is no number', () => {
    for (const held of [2024, 1_234_567, 12_345_678.5, '', 'see Rémi', null, undefined, true]) {
      expect(numberAsTyped(held), String(held)).toBeUndefined();
    }
  });
});

describe('a 0 in a field named for a number of a person', () => {
  it('is nobody’s, however a read gives it, and a 0 of another field says nothing', () => {
    for (const held of [0, '0', '0.0']) {
      expect(holdsNobodysNumber('Mobile__c', held)).toBe(true);
      expect(holdsNobodysNumber('NIR__c', held)).toBe(true);
      expect(holdsNobodysNumber('Score__c', held)).toBe(false);
    }
    for (const held of [null, undefined, '', ' ', false, 7, '33612345678', 'see Rémi']) {
      expect(holdsNobodysNumber('Mobile__c', held), String(held)).toBe(false);
    }
  });
});

describe('the number a run gives a phone, in a field of numbers', () => {
  it('ends as the one of its phone fields, with its country code where the number had one', () => {
    for (const made of ['+33639981234', '06 39 98 12 34']) {
      expect(phoneInPlaceOf(33_198_765_432, 18, made)).toBe(33_639_981_234);
      expect(phoneInPlaceOf(198_765_432, 18, made)).toBe(639_981_234);
      expect(phoneInPlaceOf(198_765_432, 8, made)).toBeNull();
    }
  });

  it('is one no country gives whole where the field takes it, and one kept for fiction otherwise', () => {
    expect(phoneInPlaceOf(33_198_765_432, 18, '+34312345678901')).toBe(34_312_345_678_901);
    expect(phoneInPlaceOf(33_198_765_432, 13, '+34312345678901')).toBe(33_639_988_901);
    // The describe says no width: what the field held fits.
    expect(phoneInPlaceOf(33_198_765_432, undefined, '+34312345678901')).toBe(33_639_988_901);
    for (const held of [34_312_345_678_901, 33_639_988_901, 639_988_901]) {
      expect(isKeptForFiction(held)).toBe(true);
    }
    for (const held of [34_212_345_678_901, 3_431_234_567_890, 34_612_345_678]) {
      expect(isKeptForFiction(held)).toBe(false);
    }
  });

  it('is asked for as a text writes the one held, its country code said where it has one', () => {
    expect(phoneAsTyped(33_198_765_432)).toBe('+33198765432');
    expect(phoneAsTyped(198_765_432)).toBe('198765432');
    expect(phoneAsTyped(4_158_675_309)).toBe('4158675309');
    expect(phoneAsTyped(14_158_675_309.0)).toBe('+14158675309');
  });
});
