import { describe, expect, it } from 'vitest';

import { coordinatesIn } from './coordinatesInText.js';
import { cpuTimer } from '../../test/cpuTime.js';

const read = (text: string): string[] =>
  coordinatesIn(text).map(([start, end]) => text.slice(start, end));

describe('coordinatesIn', () => {
  it.each([
    ['48,8566140 2,3522219', '48,8566140 2,3522219'],
    ['(-33,8688197; 151,2092955)', '33,8688197; 151,2092955'],
    ['Latitude 48,8566140123', '48,8566140123'],
    ['48 51 24.012 N', '48 51 24.012 N'],
    ['2 21 08 E', '2 21 08 E'],
  ])('reads those of %s', (text, coordinates) => {
    expect(read(text)).toEqual([coordinates]);
  });

  it('reads none in cells that hold a phone, nor in the pairs of one', () => {
    for (const text of [
      '1,0612345678 2,0612345679',
      '1,234,567',
      '06 12 34 56 78 E',
      'Client 0612345678 E',
      'le 48,8566140123',
    ]) {
      expect(read(text), text).toEqual([]);
    }
  });

  it('takes a time in proportion to the text', () => {
    for (const text of ['1,23 ', '1,', '12 34 ', 'lat 1,2', '1,23 1']) {
      const spent = cpuTimer();
      coordinatesIn(text.repeat(131_072 / text.length));
      expect(spent(), text).toBeLessThan(2_000);
    }
  });
});
