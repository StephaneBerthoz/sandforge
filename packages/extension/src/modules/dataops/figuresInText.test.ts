import { describe, expect, it } from 'vitest';

import { figuresIn } from './figuresInText.js';

const read = (text: string): string[] =>
  figuresIn(text).map(([start, end]) => text.slice(start, end));

describe('figuresIn', () => {
  it('tells a day apart from the digits beside it', () => {
    expect(read('On 2026-12-31 14:30')).toEqual(['2026-12-31']);
    expect(read('12345678 2026-12-31 0612345678')).toEqual(['2026-12-31']);
    expect(read('2026-12-31 14.30.05.123')).toEqual(['2026-12-31', '14.30.05.123']);
    expect(read('2026-01-15 2026-02-15')).toEqual(['2026-01-15', '2026-02-15']);
  });

  it('finds none in a phone, nor after a country code', () => {
    for (const text of ['06 12 34 56 78', '+31 12 2026 1234', '(212) 555-0123', '1234567']) {
      expect(read(text), text).toEqual([]);
    }
  });

  it('takes a time in proportion to the text', () => {
    for (const text of ['1', '12 ', '123 ', '2026 ', '2026-12-31 ', '1.', '12.', '1-', '31 12 ']) {
      const start = performance.now();
      figuresIn(text.repeat(131_072 / text.length));
      expect(performance.now() - start, text).toBeLessThan(2_000);
    }
  });
});
