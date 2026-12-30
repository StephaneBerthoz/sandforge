import { describe, expect, it } from 'vitest';

import {
  COMPUTED_NUMBERS,
  IDENTITY_NUMBERS,
  isFictional,
  LOOK_ALIKES,
  PERSONAL_NUMBERS,
  PHONE_NUMBERS,
  rowOf,
} from './numberFields.js';

describe('the fields of numbers the engines are given', () => {
  it('names each field once, and holds in each a value its room takes', () => {
    const all = [...PERSONAL_NUMBERS, ...LOOK_ALIKES, ...COMPUTED_NUMBERS];
    expect(new Set(all.map((field) => field.name)).size).toBe(all.length);
    for (const { name, value, precision, scale } of [...PERSONAL_NUMBERS, ...LOOK_ALIKES]) {
      expect(String(Math.trunc(Number(value))).length, name).toBeLessThanOrEqual(precision - scale);
    }
    expect(Object.keys(rowOf(PERSONAL_NUMBERS))).toHaveLength(
      PHONE_NUMBERS.length + IDENTITY_NUMBERS.length,
    );
  });

  it('tells a number kept for fiction from one that rings', () => {
    expect(isFictional(33_639_981_234)).toBe(true);
    expect(isFictional(639_981_234)).toBe(true);
    for (const { value } of PHONE_NUMBERS) expect(isFictional(value)).toBe(false);
    expect(isFictional('33639981234')).toBe(false);
  });
});
