import { describe, expect, it } from 'vitest';
import { nearestWord } from './near-word.js';

const KEYS = ['staticValue', 'fakerMethod', 'minValue', 'maxValue'];

describe('nearestWord', () => {
  it.each([
    ['staticvalue', 'staticValue'],
    ['statcValue', 'staticValue'],
    ['staitcValue', 'staticValue'],
    ['fakerMethods', 'fakerMethod'],
  ])('reads %s as %s', (word, meant) => {
    expect(nearestWord(word, KEYS)).toBe(meant);
  });

  it('guesses nothing of a word near none, nor of one as near two', () => {
    expect(nearestWord('comment', KEYS)).toBeUndefined();
    expect(nearestWord('mxnValue', KEYS)).toBe('minValue');
    expect(nearestWord('mxValue', ['minValue', 'mazValue'])).toBeUndefined();
    expect(nearestWord('anything', [])).toBeUndefined();
  });
});
