import { describe, expect, it } from 'vitest';

import { reachesNobody, writtenAs } from './numberLayout.js';

const RANGE = '+33639981234';
const NO_ONES = '+34312345678901';

describe('writtenAs', () => {
  it.each([
    ['01 98 76 54 32', '06 39 98 12 34'],
    ['0198765432', '0639981234'],
    ['01.98.76.54.32', '06.39.98.12.34'],
    ['01-98-76-54-32', '06-39-98-12-34'],
    ['+33 1 98 76 54 32', '+33 6 39 98 12 34'],
    ['+33(0)1 98 76 54 32', '+33(0)6 39 98 12 34'],
    ['0033198765432', '0033639981234'],
    ['33198765432', '33639981234'],
    ['33 1 98 76 54 32', '33 6 39 98 12 34'],
    ['(415) 867-5309', '(063) 998-1234'],
    // The hyphens a word processor writes, and the spaces it never breaks at.
    ['01\u201198\u201176\u201154\u201132', '06-39-98-12-34'],
    ['01\u00a098\u00a076\u00a054\u00a032', '06\u00a039\u00a098\u00a012\u00a034'],
    // Its extension is no part of it.
    ['01 98 76 54 32 poste 12', '06 39 98 12 34'],
    ['01 98 76 54 32 x4', '06 39 98 12 34'],
    // No form of the fiction has as many digits.
    ['+49 1520 3920012', '+33639981234'],
  ])('writes over %s a number of the range kept for fiction as it is written', (found, written) => {
    expect(writtenAs(found, RANGE)).toBe(written);
    // Whatever the layout a field already gave it.
    expect(writtenAs(found, '06 39 98 12 34')).toBe(written);
    expect(writtenAs(found, '63998 1234')).toBe(written);
  });

  it.each([
    ['01 98 76 54 32', '+34 312 345 678 901'],
    ['01.98.76.54.32', '+34.312.345.678.901'],
    ['+44 20-7946-0958', '+34 312 345 678 901'],
    ['0198765432', '+34312345678901'],
    ['+33198765432', '+34312345678901'],
  ])('writes over %s a number no country gives, parted as it is', (found, written) => {
    expect(writtenAs(found, NO_ONES)).toBe(written);
    expect(writtenAs(found, written)).toBe(written);
    // As a field of numbers holds it.
    expect(writtenAs(found, '34312345678901')).toBe(written);
  });

  it('takes no more characters than the text has room for, one of the range where no other fits', () => {
    expect(writtenAs('01 98 76 54 32', NO_ONES, 5)).toBe('+34 312 345 678 901');
    expect(writtenAs('01 98 76 54 32', NO_ONES, 1)).toBe('+34312345678901');
    expect(writtenAs('01 98 76 54 32', NO_ONES, 0)).toBe('06 39 98 89 01');
    expect(writtenAs('0171/3920', RANGE, 0)).toBe('0639981234');
  });

  it('writes any other value a run gave a phone as it is', () => {
    for (const made of ['[REDACTED]', 'ab12cd34', '****5432', '', '12 34']) {
      expect(writtenAs('01 98 76 54 32', made)).toBe(made);
    }
  });

  it('writes a number that reaches nobody, whatever it stands for', () => {
    for (const found of ['01 98 76 54 32', '+33 1 98 76 54 32', '4012', '+44 20 7946 0958']) {
      for (const made of [RANGE, NO_ONES]) {
        expect(reachesNobody(writtenAs(found, made))).toBe(true);
        expect(reachesNobody(writtenAs(found, made, 0))).toBe(true);
      }
    }
  });
});
