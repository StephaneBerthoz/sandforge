import { describe, expect, it } from 'vitest';
import { leftWithoutCreating, resultWroteSome, wroteSome } from './wroteSome.js';

const LOST = [{ objectApiName: 'Account', sourceIds: ['001000000000001AAA'] }];

describe('wroteSome', () => {
  it.each([
    ['a record it created', { successCount: 1, updatedCount: 0 }, true],
    ['a record it wrote over', { successCount: 0, updatedCount: 1 }, true],
    [
      'a call whose answer was lost',
      { successCount: 0, updatedCount: 0, mayHaveBeenWritten: LOST },
      true,
    ],
    ['nothing', { successCount: 0, updatedCount: 0, mayHaveBeenWritten: [] }, false],
  ])('reads a run of %s', (_name, run, wrote) => {
    expect(wroteSome(run)).toBe(wrote);
  });
});

describe('resultWroteSome', () => {
  it.each([
    ['records it created', { idRemapCount: 3, createdCount: 1 }, true],
    ['records it linked to alone', { idRemapCount: 3, linkedExistingCount: 3 }, false],
    ['records it linked to and one it wrote', { idRemapCount: 3, linkedExistingCount: 2 }, true],
    ['a record it wrote over', { idRemapCount: 0, updatedCount: 1 }, true],
    ['a call whose answer was lost', { idRemapCount: 0, mayHaveBeenWritten: LOST }, true],
    ['nothing', { idRemapCount: 0 }, false],
  ])('reads a run of %s', (_name, run, wrote) => {
    expect(resultWroteSome(run)).toBe(wrote);
  });
});

describe('leftWithoutCreating', () => {
  const draft = {
    objectApiName: 'Order',
    stage: 'insert' as const,
    failedCount: 1,
    attemptedCount: 1,
    samples: [],
    leftDraft: true,
  };

  it.each([
    ['a call whose answer was lost', { errors: [], mayHaveBeenWritten: LOST }, false, true],
    [
      'the same, of a part that took a run up',
      { errors: [], mayHaveBeenWritten: LOST },
      true,
      true,
    ],
    ['an order it set back to Draft', { errors: [draft] }, false, true],
    ['the draft of a part before it', { errors: [draft] }, true, false],
    ['records the target refused', { errors: [{ ...draft, leftDraft: undefined }] }, false, false],
  ])('reads %s', (_name, run, resumed, left) => {
    expect(leftWithoutCreating(run, resumed)).toBe(left);
  });
});
