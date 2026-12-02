import { describe, expect, it } from 'vitest';
import { DEFAULT_READ_BUDGET, MAX_READ_COMPONENTS, readBudgetOf, readCallsOf } from './readBudget';

describe('readBudgetOf', () => {
  it('is the default bound when no number of components is asked for', () => {
    expect(readBudgetOf()).toEqual({ components: 500, seconds: 90 });
    expect(readBudgetOf()).toBe(DEFAULT_READ_BUDGET);
  });

  it('gives a run that reads more the time to read it, ninety seconds per five hundred', () => {
    expect(readBudgetOf(2000)).toEqual({ components: 2000, seconds: 360 });
    expect(readBudgetOf(13_425)).toEqual({ components: 13_425, seconds: 2417 });
  });

  it('keeps the default time for a run that reads fewer components than the default', () => {
    expect(readBudgetOf(50)).toEqual({ components: 50, seconds: 90 });
  });

  it('reads at most the largest listing measured between two sandboxes, with room to spare', () => {
    // "Select all" between two sandboxes listed 25,484 components.
    expect(MAX_READ_COMPONENTS).toBe(30_000);
    expect(MAX_READ_COMPONENTS).toBeGreaterThan(25_484);
  });
});

describe('readCallsOf', () => {
  it('counts a readMetadata call per ten components in each org, the dearest way a component is read', () => {
    expect(readCallsOf(500)).toBe(50);
    expect(readCallsOf(13_425)).toBe(1343);
    expect(readCallsOf(MAX_READ_COMPONENTS)).toBe(3000);
  });
});
