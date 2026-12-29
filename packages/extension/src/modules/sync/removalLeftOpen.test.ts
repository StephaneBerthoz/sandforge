import { describe, expect, it } from 'vitest';
import {
  jobsNotRead,
  refusedWhileItsJobRuns,
  removalLeavesRunOpen,
  statusLeavingRunOpen,
} from './removalLeftOpen.js';

const call = { objectApiName: 'Contact', rows: 20, at: '2026-12-05T13:42:11.598Z' };

describe('removalLeavesRunOpen', () => {
  it('leaves the run open while a call it stopped during is not settled', () => {
    expect(removalLeavesRunOpen(call, 0)).toBe(true);
    expect(removalLeavesRunOpen({ ...call, settled: false }, 0)).toBe(true);
    expect(removalLeavesRunOpen({ ...call, settled: true }, 0)).toBe(false);
  });

  it('leaves the run open while a Bulk API job of it is not answered', () => {
    expect(removalLeavesRunOpen(undefined, 1)).toBe(true);
    expect(removalLeavesRunOpen({ ...call, settled: true }, 2)).toBe(true);
    expect(removalLeavesRunOpen(undefined, 0)).toBe(false);
  });
});

describe('statusLeavingRunOpen', () => {
  it('says partial a removal that took all it set out to while the run stays open', () => {
    expect(statusLeavingRunOpen('success', call, 0)).toBe('partial');
    expect(statusLeavingRunOpen('success', undefined, 1)).toBe('partial');
    expect(statusLeavingRunOpen('success', { ...call, settled: true }, 0)).toBe('success');
    expect(statusLeavingRunOpen('success', undefined, 0)).toBe('success');
  });

  it('keeps any other ending as it is', () => {
    expect(statusLeavingRunOpen('failure', call, 1)).toBe('failure');
    expect(statusLeavingRunOpen('cancelled', call, 1)).toBe('cancelled');
    expect(statusLeavingRunOpen('partial', undefined, 0)).toBe('partial');
  });
});

describe('a removal with nothing to take, a Bulk API job of the run unanswered', () => {
  const running = { job: '750000000000001AAA', objectApiName: 'Contact', rows: 2100 };
  const unread = { job: '750000000000002AAA', objectApiName: 'Case', rows: 12 };
  const states = new Map([
    [running.job, 'running'],
    [unread.job, 'unread'],
  ]);

  it('is refused while the job runs, the job named and when it is taken', () => {
    expect(refusedWhileItsJobRuns([running, unread], states, 'load')).toEqual({
      code: 'JOB_UNDERWAY',
      message:
        'Bulk API job 750000000000001AAA, of 2100 Contact row(s), has not ended in the org: ' +
        'start the removal of the load again once it has, which deletes what it wrote. Nothing was deleted.',
      facts: {
        jobsRunning: [{ jobId: '750000000000001AAA', objectApiName: 'Contact', rows: 2100 }],
      },
    });
    expect(refusedWhileItsJobRuns([unread], states)).toBeUndefined();
  });

  it('says of a job the org did not answer for that what it wrote is in no file', () => {
    expect(jobsNotRead([running, unread], states)).toEqual({
      words:
        ' Bulk API job 750000000000002AAA, of 12 Case row(s), could not be read back: what it ' +
        'wrote stays in the org, named in no file, until a removal reads it.',
      facts: {
        jobsUnread: [{ jobId: '750000000000002AAA', objectApiName: 'Case', rows: 12 }],
      },
    });
    expect(jobsNotRead([running], states)).toEqual({ words: '', facts: {} });
  });
});
