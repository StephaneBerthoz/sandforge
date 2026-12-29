import { describe, expect, it } from 'vitest';
import { cutShortAdvice, cutShortMark, limitMet } from './graphCutShort.js';

describe('a graph discovery cut short', () => {
  it('is said to be cut at its cap when that is the limit it met', () => {
    expect(limitMet({ truncated: true })).toBe('at its cap');
    expect(cutShortMark({ truncated: true })).toBe(' (TRUNCATED)');
    expect(cutShortAdvice({ truncated: true })).toBe(
      'The graph was truncated: discovery stopped at its cap, before it had walked everything. ' +
        'Raise --max-nodes if an object you need is missing.',
    );
  });

  it('is said to be cut at the objects it examined when its empty tables took it there', () => {
    const graph = { truncated: true, examined: 200 };

    expect(cutShortMark(graph)).toBe(
      ' (TRUNCATED) at the 200 objects it had examined, empty ones included, the most for this cap',
    );
    // The way out is the same: raising the cap raises how many are examined.
    expect(cutShortAdvice(graph)).toBe(
      'The graph was truncated: discovery stopped at the 200 objects it had examined, empty ones ' +
        'included, the most for this cap, before it had walked everything. Raise --max-nodes if ' +
        'an object you need is missing.',
    );
  });

  it('says nothing of a graph walked whole', () => {
    expect(cutShortMark({ truncated: false })).toBe('');
    expect(cutShortMark({})).toBe('');
  });
});
