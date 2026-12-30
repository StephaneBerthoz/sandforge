import { describe, expect, it } from 'vitest';

import { isNumberOfASender, NumbersOfPeople } from './numbersOfPeople.js';

const HERS = '+33 6 39 98 12 34';

function bookOf(held = '+33 1 23 45 67 81'): NumbersOfPeople {
  const numbers = new NumbersOfPeople();
  numbers.note('Contact', held, HERS);
  return numbers;
}

describe('NumbersOfPeople', () => {
  it.each([
    '+33 1 23 45 67 81',
    '+33123456781',
    '0033 1 23 45 67 81',
    '01 23 45 67 81',
    '01.23.45.67.81',
    '01 23 45 67 81 ext. 4',
  ])(
    'gives back what the contact was given for their number, however it was typed: %s',
    (typed) => {
      expect(bookOf().of(typed)).toBe(HERS);
    },
  );

  it('knows it as well where the contact holds it without its country', () => {
    expect(bookOf('01 23 45 67 81').of('+33 1 23 45 67 81')).toBe(HERS);
  });

  it.each([
    // The same last eight digits, of another country or another area.
    '+32 4 23 45 67 81',
    '04 23 45 67 81',
    '+33 1 23 45 67 82',
    // Two numbers, none, or no text.
    '+33 1 23 45 67 81 / +33 6 12 34 56 78',
    'Front desk',
    '',
    null,
    123456781,
  ])('gives nothing for another number, or for none: %s', (typed) => {
    expect(bookOf().of(typed)).toBeUndefined();
  });

  it("keeps the contact's before the account's they share, whichever came first, and no other object's", () => {
    for (const order of [
      ['Account', 'Contact'],
      ['Contact', 'Account'],
    ]) {
      const numbers = new NumbersOfPeople();
      for (const objectApiName of order)
        numbers.note(objectApiName, '01 23 45 67 81', objectApiName);
      expect(numbers.of('01 23 45 67 81')).toBe('Contact');
    }
    const numbers = new NumbersOfPeople();
    numbers.note('Case', '01 23 45 67 81', HERS);
    numbers.note('Contact', '01 23 45 67 82', null);
    expect(numbers.of('01 23 45 67 81')).toBeUndefined();
    expect(numbers.of('01 23 45 67 82')).toBeUndefined();
  });
});

describe('isNumberOfASender', () => {
  it('is the number typed on the web form of a case, and no other field', () => {
    expect(isNumberOfASender('SuppliedPhone')).toBe(true);
    expect(isNumberOfASender('suppliedphone')).toBe(true);
    expect(isNumberOfASender('Phone')).toBe(false);
    expect(isNumberOfASender('SuppliedEmail')).toBe(false);
  });
});
