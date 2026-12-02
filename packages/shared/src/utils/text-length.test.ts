import { describe, expect, it } from 'vitest';
import * as z from 'zod';

import { textLength, textLengthWithin } from './text-length.js';

const EMOJI = '😀';
const LONE_HIGH = '\uD83D';
const LONE_LOW = '\uDE00';

const TEXTS = [
  '',
  'a',
  'ab',
  'abc',
  EMOJI,
  `a${EMOJI}`,
  EMOJI.repeat(2),
  EMOJI.repeat(3),
  LONE_HIGH,
  LONE_LOW,
  `${LONE_LOW}${LONE_HIGH}`,
  `${LONE_HIGH}a`,
  `a${LONE_HIGH}`,
  'é',
  'é',
  '👍🏽',
  '\u0000',
];

describe('the length of a text, as zod measures a string', () => {
  it('counts code points: a pair of surrogates one, a lone surrogate one', () => {
    expect(textLength('')).toBe(0);
    expect(textLength('abc')).toBe(3);
    expect(textLength(EMOJI)).toBe(1);
    expect(textLength(EMOJI.repeat(256))).toBe(256);
    expect(textLength(`${LONE_LOW}${LONE_HIGH}`)).toBe(2);
    expect(textLength(`a${LONE_HIGH}`)).toBe(2);
    for (const text of TEXTS) expect(textLength(text), JSON.stringify(text)).toBe([...text].length);
  });

  it.each([
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 2],
    [2, 2],
    [2, 3],
    [1, 255],
    [3, 4],
  ])('takes within %i to %i what z.string().min().max() takes', (least, most) => {
    const schema = z.string().min(least).max(most);
    for (const text of TEXTS) {
      expect(textLengthWithin(text, least, most), JSON.stringify(text)).toBe(
        schema.safeParse(text).success,
      );
    }
    for (const length of [most - 1, most, most + 1, 2 * most, 2 * most + 1]) {
      for (const unit of ['a', EMOJI, LONE_HIGH]) {
        const text = unit.repeat(Math.max(0, length));
        expect(textLengthWithin(text, least, most), `${length} × ${JSON.stringify(unit)}`).toBe(
          schema.safeParse(text).success,
        );
      }
    }
  });
});
