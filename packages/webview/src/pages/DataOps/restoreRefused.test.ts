import { describe, expect, it } from 'vitest';
import { latestErased, restoreRefusedOf, type RestoreAsked } from './restoreRefused';

const asked: RestoreAsked = {
  id: 'op-1',
  ofSet: false,
  options: { rewriteAll: true, includeChanged: false },
};
const FIRST = { objects: ['Contact'], at: '2026-12-28T10:00:00.000Z' };
const LATER = { objects: ['Account', 'Contact'], at: '2026-12-28T11:30:00.000Z' };

describe('restoreRefusedOf', () => {
  it('takes up a restore refused for a person erased since, with what was asked', () => {
    expect(restoreRefusedOf(asked, 'RESTORE_PREDATES_ERASURE', { erasedSince: LATER })).toEqual({
      asked,
      erasedSince: LATER,
    });
  });

  it('leaves alone any other refusal, one that names nothing erased, and a restore not asked here', () => {
    expect(restoreRefusedOf(asked, 'BACKUP_BUSY', { erasedSince: LATER })).toBeNull();
    expect(restoreRefusedOf(asked, null, null)).toBeNull();
    expect(restoreRefusedOf(asked, 'RESTORE_PREDATES_ERASURE', {})).toBeNull();
    expect(restoreRefusedOf(null, 'RESTORE_PREDATES_ERASURE', { erasedSince: LATER })).toBeNull();
  });
});

describe('latestErased', () => {
  it('shows what the refusal says until the listing says as much', () => {
    expect(latestErased(undefined, LATER)).toBe(LATER);
    expect(latestErased(FIRST, LATER)).toBe(LATER);
    expect(latestErased({ ...LATER }, LATER)).toEqual(LATER);
  });

  it('shows the listing once it knows of an erasure the refusal came before', () => {
    expect(latestErased(LATER, FIRST)).toBe(LATER);
    expect(latestErased(FIRST, undefined)).toBe(FIRST);
    expect(latestErased(undefined, undefined)).toBeUndefined();
  });
});
