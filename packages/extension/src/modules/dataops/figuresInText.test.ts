import { describe, expect, it } from 'vitest';

import { figuresIn } from './figuresInText.js';
import { cpuTimer } from '../../test/cpuTime.js';

const read = (text: string): string[] =>
  figuresIn(text).map(([start, end]) => text.slice(start, end));

describe('figuresIn', () => {
  it('tells a day apart from the digits beside it', () => {
    expect(read('On 2026-12-31 14:30')).toEqual(['2026-12-31']);
    expect(read('12345678 2026-12-31 0612345678')).toEqual(['2026-12-31']);
    expect(read('2026-12-31 14.30.05.123')).toEqual(['2026-12-31', '14.30.05.123']);
    expect(read('2026-01-15 2026-02-15')).toEqual(['2026-01-15', '2026-02-15']);
  });

  it('tells an amount and a reference apart from the digits beside them', () => {
    expect(read('Total 250000.00 0612345678')).toEqual(['250000.00']);
    expect(read('10 12.50 125.00')).toEqual(['12.50', '125.00']);
    expect(read('06 12 34.56 250000.00')).toEqual(['250000.00']);
    expect(read('0612345678 48.85 2.35')).toEqual(['48.85', '2.35']);
    expect(read('2026-000123-01 0612345678')).toEqual(['2026-000123-01']);
    expect(figuresIn('2234567890')).toEqual([]);
    expect(figuresIn('2234567890', () => 'EUR ')).toEqual([[0, 10]]);
  });

  it('tells the numbers of a machine', () => {
    expect(read('{"id":7004512345,"at":1767225600000}')).toEqual(['7004512345', '1767225600000']);
    expect(read('created 1767225600, 1767225600000')).toEqual(['1767225600', '1767225600000']);
    expect(read('49 1512345678')).toEqual([]);
    expect(read('{"ref":4111111111111111}')).toEqual([]);
  });

  it('finds none in a phone, nor after a country code', () => {
    for (const text of ['06 12 34 56 78', '+31 12 2026 1234', '(212) 555-0123', '1234567']) {
      expect(read(text), text).toEqual([]);
    }
  });

  it('takes a time in proportion to the text', () => {
    for (const text of [
      '1',
      '12 ',
      '123 ',
      '2026 ',
      '2026-12-31 ',
      '1.',
      '12.',
      '1-',
      '31 12 ',
      '0,1',
      '123 456 ',
      '1.5 ',
      '12 500 000,',
      '$1 ',
    ]) {
      const spent = cpuTimer();
      figuresIn(text.repeat(131_072 / text.length));
      expect(spent(), text).toBeLessThan(2_000);
    }
  });
});
