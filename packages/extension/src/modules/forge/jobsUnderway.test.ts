import { describe, expect, it } from 'vitest';
import {
  jobsStillWriting,
  jobsStillWritingWords,
  removalStatusWithJobs,
  removalWaitsForJobs,
} from './jobsUnderway.js';

const RUNNING = {
  objectApiName: 'Product2',
  jobId: '750000000000001AAA',
  rows: 2100,
  state: 'InProgress',
  processed: 600,
};
const OPEN = {
  objectApiName: 'Case',
  jobId: '750000000000002AAA',
  rows: 12,
  state: 'Open',
  openUntil: '2026-01-05T10:00:00.000Z',
};

describe('the Bulk API jobs of a run the org has not ended, as its removal says them', () => {
  it('are those running, and those left open within their hour', () => {
    expect(jobsStillWriting({ underway: [RUNNING, { ...OPEN, graceLeftMs: 60_000 }] })).toEqual([
      RUNNING,
      OPEN,
    ]);
  });

  it('are none where the removal aborts the job, its hour past, or found no job at all', () => {
    expect(jobsStillWriting({ underway: [{ ...OPEN, graceLeftMs: 0 }] })).toEqual([]);
    expect(jobsStillWriting({})).toEqual([]);
    expect(jobsStillWriting(undefined)).toEqual([]);
  });

  it('make partial a removal that ended in success, and no other', () => {
    expect(removalStatusWithJobs('success', [RUNNING])).toBe('partial');
    expect(removalStatusWithJobs('success', [])).toBe('success');
    expect(removalStatusWithJobs('failure', [RUNNING])).toBe('failure');
    expect(removalStatusWithJobs('cancelled', [RUNNING])).toBe('cancelled');
  });

  it('are named with when the removal takes what they write', () => {
    expect(jobsStillWritingWords([RUNNING, OPEN], 'run this line again')).toEqual([
      'Bulk API job 750000000000001AAA is still writing 2100 Product2 row(s), 600 processed so ' +
        'far: run this line again once it has ended, which deletes what it wrote.',
      'Bulk API job 750000000000002AAA is still open, with 12 Case row(s) it may write: run this ' +
        'line again from 2026-01-05T10:00:00.000Z, which aborts it, or deletes what it wrote if it ' +
        'has ended.',
    ]);
    const unknownEnd = { ...OPEN, openUntil: undefined };
    expect(jobsStillWritingWords([unknownEnd], 'run this line again')[0]).toContain(
      'run this line again an hour after it was opened, which aborts it',
    );
  });

  it('hold the panel’s removal back, which says when to run the removal again', () => {
    expect(removalWaitsForJobs([RUNNING])).toBe(
      'Bulk API job 750000000000001AAA is still writing 2100 Product2 row(s), 600 processed so ' +
        'far: run the removal again once it has ended, which deletes what it wrote. Nothing was ' +
        'deleted.',
    );
  });
});
