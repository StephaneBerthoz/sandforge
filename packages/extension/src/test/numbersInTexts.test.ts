import { describe, expect, it } from 'vitest';

import { asAnEngineWrites, asTheTableWrites, TEXTS_LEFT, TEXTS_THAT_GO } from './numbersInTexts.js';

describe('the table of numbers in texts', () => {
  it('names each text once, and none as both changed and left', () => {
    const goes = Object.values(TEXTS_THAT_GO).flat();
    const all = [...goes.map(({ says }) => says), ...Object.values(TEXTS_LEFT).flat()];

    expect(new Set(all).size).toBe(all.length);
    expect(
      goes.filter(
        ({ says, becomes, inALongText = becomes }) => says === becomes && says === inALongText,
      ),
    ).toEqual([]);
  });

  it('writes the made-up phone and address of any run in one way', () => {
    expect(asTheTableWrites('Tel +33639981234, a-b1c2@example.invalid')).toBe(
      'Tel {phone}, {email}',
    );
  });

  it('writes the phone of an engine in one way, whatever its layout', () => {
    for (const phone of [
      '+33639981234',
      '06 39 98 12 34',
      '(063) 998-1234',
      '+33 (0)6.39.98.12.34',
      '0033639981234',
      '639981234',
      '+34 312 345 678 901',
      '34312345678901',
    ]) {
      expect(asAnEngineWrites(`Tel ${phone} / ${phone}, x`)).toBe('Tel {phone} / {phone}, x');
    }
    for (const other of ['01 98 76 54 32', '+33 6 39 97 12 34']) {
      expect(asAnEngineWrites(other)).toBe(other);
    }
  });
});
