import { describe, expect, it } from 'vitest';
import { wordGoesAlone } from './wordAlone.js';

describe('wordGoesAlone', () => {
  it('lets the word go alone for a run with no Bulk API job left unanswered', () => {
    expect(wordGoesAlone({})).toBe(true);
    expect(wordGoesAlone({ jobs: [] })).toBe(true);
  });

  it('keeps it for a run whose file names a job no line answers, which only a removal reads back', () => {
    expect(
      wordGoesAlone({
        jobs: [{ objectApiName: 'Contact', rows: 2, at: '2026-10-14T08:00:06.000Z' }],
      } as Parameters<typeof wordGoesAlone>[0]),
    ).toBe(false);
  });
});
