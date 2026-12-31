import { describe, expect, it } from 'vitest';

import { asTheTableWrites, TEXTS_LEFT, TEXTS_THAT_GO } from './numbersInTexts.js';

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
});
