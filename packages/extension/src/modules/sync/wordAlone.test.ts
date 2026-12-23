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

  it('lets it go once the line settles every job of the run, and not one of two', () => {
    const at = '2026-10-14T08:00:06.000Z';
    const jobs = ['750000000000001AAA', '750000000000002AAA'].map((job) => ({
      objectApiName: 'Contact',
      rows: 2,
      at,
      job,
    }));
    expect(wordGoesAlone({ jobs }, ['750000000000001AAA', '750000000000002AAA'])).toBe(true);
    expect(wordGoesAlone({ jobs }, ['750000000000001AAA'])).toBe(false);
  });
});
