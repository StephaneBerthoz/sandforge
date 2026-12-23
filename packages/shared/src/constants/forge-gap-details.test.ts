import { describe, it, expect } from 'vitest';
import {
  FORGE_GAP_DETAIL_KEYS,
  forgeGapDetailShown,
  isForgeGapDetailValue,
} from './forge-gap-details.js';

describe('forgeGapDetailShown', () => {
  it('says how Review shows each entry a read gives, and nothing for another', () => {
    expect(forgeGapDetailShown('notLinked')).toBe('sentence');
    expect(forgeGapDetailShown('rule')).toBe('label');
    expect(forgeGapDetailShown('assign')).toBe('apart');
    expect(forgeGapDetailShown('toString')).toBeUndefined();
    expect(forgeGapDetailShown('somethingElse')).toBeUndefined();
  });

  it('lists the entries in order, each once', () => {
    const keys = Object.keys(FORGE_GAP_DETAIL_KEYS);
    expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b)));
  });
});

describe('isForgeGapDetailValue', () => {
  it('is true of the code words a read gives an entry, and of nothing a reader wrote', () => {
    expect(isForgeGapDetailValue('action', 'block')).toBe(true);
    expect(isForgeGapDetailValue('reason', 'not-in-target')).toBe(true);
    expect(isForgeGapDetailValue('reason', 'QUERY_TIMEOUT: too long')).toBe(false);
    expect(isForgeGapDetailValue('rule', 'block')).toBe(false);
    expect(isForgeGapDetailValue('toString', 'block')).toBe(false);
    expect(isForgeGapDetailValue('action', ['block'])).toBe(false);
  });
});
