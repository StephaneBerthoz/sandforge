import { describe, expect, it } from 'vitest';

import {
  inTheRangeOfFiction,
  isNumberOfNoOne,
  numberOfNoOne,
  numberWithin,
} from './numbersOfNoOne.js';

const KEY = 'a-team-salt-of-sixteen-characters';

describe('numberOfNoOne', () => {
  it('writes the country code of Spain, a 3 and eleven digits', () => {
    expect(numberOfNoOne('198765432', KEY)).toMatch(/^\+343\d{11}$/);
    expect(numberOfNoOne('4012', KEY)).toMatch(/^\+343\d{11}$/);
    expect(numberOfNoOne('01987654321234', KEY)).toMatch(/^\+343\d{11}$/);
  });

  it('gives one number the same one under one key, and another under another', () => {
    expect(numberOfNoOne('198765432', KEY)).toBe(numberOfNoOne('198765432', KEY));
    expect(numberOfNoOne('198765432', KEY)).not.toBe(numberOfNoOne('198765432', 'another salt'));
  });

  it('never gives two numbers one, next to each other or not', () => {
    const read = Array.from({ length: 60_000 }, (_, at) => String(198_000_000 + at * 7));
    expect(new Set(read.map((number) => numberOfNoOne(number, KEY))).size).toBe(read.length);
  });

  it('draws one for a text that holds no number, and for a run of more digits', () => {
    const read = ['ask for Mrs Quill', 'ask for Mr Quill', '198765432123', '198765432124'];
    expect(new Set(read.map((text) => numberOfNoOne(text, KEY))).size).toBe(4);
  });
});

describe('isNumberOfNoOne', () => {
  it('knows one however it is spaced, and no number of someone', () => {
    const made = numberOfNoOne('198765432', KEY);
    expect(isNumberOfNoOne(made)).toBe(true);
    expect(isNumberOfNoOne('+34 312 345 678 901')).toBe(true);
    expect(isNumberOfNoOne('0034 312345678901')).toBe(true);
    for (const other of [
      '+34 612 345 678',
      '34312345678901',
      '+34312345678',
      '+343123456789012',
      '+33639981234',
      '',
    ]) {
      expect(isNumberOfNoOne(other), other).toBe(false);
    }
  });
});

describe('numberWithin', () => {
  it('writes one whole, else in the range kept for fiction, else nothing', () => {
    const made = '+34312345678901';
    expect(numberWithin(made, undefined)).toBe(made);
    expect(numberWithin(made, 15)).toBe(made);
    expect(numberWithin(made, 14)).toBe('+33639988901');
    expect(numberWithin(made, 11)).toBe('0639988901');
    expect(numberWithin(made, 9)).toBe('');
    expect(inTheRangeOfFiction('+34 312 345 678 901')).toBe('+33639988901');
  });
});
