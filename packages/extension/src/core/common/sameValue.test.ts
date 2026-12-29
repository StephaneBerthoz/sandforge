import { describe, it, expect } from 'vitest';
import { sameValue } from './sameValue.js';

describe('sameValue', () => {
  it('holds absent, null and no text for the same empty value, and none of them for a value', () => {
    expect(sameValue(undefined, null)).toBe(true);
    expect(sameValue('', null)).toBe(true);
    expect(sameValue(null, 'Oak')).toBe(false);
    expect(sameValue('Oak', undefined)).toBe(false);
    // Zero is a value, and so is the text of an empty one.
    expect(sameValue(0, null)).toBe(false);
    expect(sameValue('null', null)).toBe(false);
  });

  it('holds a number for the same however each side writes it', () => {
    expect(sameValue(2, '2')).toBe(true);
    expect(sameValue('2', 2.0)).toBe(true);
    expect(sameValue(2, '2.0')).toBe(true);
    expect(sameValue('2.50', 2.5)).toBe(true);
    expect(sameValue(2, 2.5)).toBe(false);
    expect(sameValue(2, 'two')).toBe(false);
  });

  it('holds two spellings of one instant for the same, and two dates for different', () => {
    expect(sameValue('2026-11-01T10:00:00.000+0000', '2026-11-01T10:00:00.000Z')).toBe(true);
    expect(sameValue('2026-11-01T10:00:00.000+0000', '2026-11-01T11:00:00.000+0000')).toBe(false);
    expect(sameValue('2026-11-01', '2026-11-02')).toBe(false);
  });

  it('holds texts for the same only when they are, and a flag for its text', () => {
    expect(sameValue('Oak', 'Oak')).toBe(true);
    expect(sameValue('Oak', 'oak')).toBe(false);
    expect(sameValue(true, 'true')).toBe(true);
    expect(sameValue(true, false)).toBe(false);
  });
});
