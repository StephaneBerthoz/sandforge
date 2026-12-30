import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JOBS_SETTLED_FOLDER, settleUnreadJobs } from '../sync/settledJobs.js';
import { storageWrittenDirOf } from './storageWritten.js';
import {
  jobsHeldFacts,
  jobsStillWriting,
  jobsStillWritingWords,
  removalStatusWithJobs,
  removalWaitsForJobs,
  rowsInJobs,
  unreadJobsIn,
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

describe('a Bulk API job of a run that could not be read back', () => {
  const JOB = '750000000000003AAA';
  const SENT = Date.parse('2026-12-30T10:00:00.000Z');
  const DAY = 86_400_000;
  /** Sent with 600 rows by a machine an hour behind the org: eleven seconds of work, and its wait. */
  const NOT_READ = {
    objectApiName: 'Case',
    jobId: JOB,
    rows: 600,
    reason: 'INSUFFICIENT_ACCESS',
    sentAt: SENT,
    ahead: 3_600_000,
  };

  afterEach(() => {
    rmSync(join(dirname(storageWrittenDirOf()), JOBS_SETTLED_FOLDER), {
      recursive: true,
      force: true,
    });
  });

  it('is waited for as long as the org keeps a job, its rows with it, and settled by a person', () => {
    const jobs = jobsStillWriting({ jobsNotRead: [NOT_READ] }, SENT + DAY);

    expect(jobs).toEqual([
      {
        objectApiName: 'Case',
        jobId: JOB,
        rows: 600,
        notRead: 'INSUFFICIENT_ACCESS',
        retryAt: '2027-01-06T10:10:00Z',
      },
    ]);
    expect(unreadJobsIn(jobs)).toEqual({ unreadJobs: [JOB] });
    // For the page, apart from a job the org says is running, whose rows the next removal takes.
    expect(jobsHeldFacts([RUNNING, ...jobs])).toEqual({
      jobsRunning: [RUNNING],
      jobsUnread: jobs,
      unreadJobs: [JOB],
    });
    expect(jobsHeldFacts(jobs)).toEqual({ jobsUnread: jobs, unreadJobs: [JOB] });
    expect(removalStatusWithJobs('success', jobs)).toBe('partial');
    expect(rowsInJobs({ underway: [RUNNING], jobsNotRead: [NOT_READ] }, SENT + DAY)).toBe(2_700);
    expect(jobsStillWritingWords(jobs, 'run this line again')).toEqual([
      `Bulk API job ${JOB}, sent with 600 Case row(s), could not be read back ` +
        '(INSUFFICIENT_ACCESS), and may still be writing them: run this line again once the org ' +
        'answers for it, which deletes what it wrote, or from 2027-01-06T10:10:00Z, when no ' +
        'job of that day is left, with the sweep for what it wrote.',
    ]);
    expect(jobsStillWriting({ jobsNotRead: [NOT_READ] }, SENT + 8 * DAY)).toEqual([]);
  });

  it('is waited for only until it is priced to have ended, once the org holds it no longer or a person said it has ended', async () => {
    const unread = {
      bulk2: { job: () => ({ check: () => Promise.reject(new Error('INSUFFICIENT_ACCESS')) }) },
    } as unknown as Parameters<typeof settleUnreadJobs>[1];
    const gone = { ...NOT_READ, gone: true as const };
    const early = jobsStillWriting({ jobsNotRead: [gone] }, SENT + 1_000);
    expect(early).toEqual([expect.objectContaining({ jobId: JOB, settled: true })]);
    expect(unreadJobsIn(early)).toEqual({});
    expect(jobsHeldFacts(early)).toEqual({ jobsUnread: early });
    expect(jobsStillWritingWords(early, 'run this line again')[0]).toMatch(
      /and is priced to have ended by \S+Z: run this line again from then, with the sweep for what it wrote\.$/,
    );
    expect(jobsStillWriting({ jobsNotRead: [gone] }, SENT + DAY)).toEqual([]);

    await settleUnreadJobs([JOB], unread);

    expect(jobsStillWriting({ jobsNotRead: [NOT_READ] }, SENT + 1_000)).toEqual(early);
    expect(jobsStillWriting({ jobsNotRead: [NOT_READ] }, SENT + DAY)).toEqual([]);
    expect(rowsInJobs({ jobsNotRead: [NOT_READ] }, SENT + DAY)).toBe(0);
  });
});
