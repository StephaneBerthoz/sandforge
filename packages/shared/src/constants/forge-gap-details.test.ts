import { describe, it, expect } from 'vitest';
import { FORGE_GAP_DETAIL_KEYS, forgeGapDetailShown } from './forge-gap-details.js';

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
