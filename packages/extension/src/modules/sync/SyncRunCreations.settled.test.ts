import { describe, expect, it } from 'vitest';
import { readRunFile } from './SyncRunCreations.js';

/*
 * The answer of a Bulk API job the person settled (`--accept-unread-job`):
 * a line the run's file reader takes as the job's answer, who settled it and
 * when among its keys, and no other word for who.
 */

const JOB = '750000000000001AAA';
const AT = '2026-12-05T13:36:48.904Z';

/** A run killed during its job, then the line `answer`. */
const fileWith = (answer: Record<string, unknown>): string =>
  [
    {
      run: {
        runId: 'run',
        configId: 'sandforge-seed',
        configName: 'sandforge-seed',
        sourceOrgId: 'TGT',
        targetOrgId: 'TGT',
        startedAt: AT,
        answersNameJobs: true,
      },
    },
    { sending: { object: 'Task', rows: 250, at: AT, job: JOB } },
    answer,
  ]
    .map((line) => JSON.stringify(line))
    .join('\n');

describe('the answer of a job the person settled', () => {
  const settled = { object: 'Task', created: [], at: AT, job: JOB, readBack: true };

  it('answers the job, settled by the person', () => {
    const run = readRunFile(
      fileWith({ ...settled, settledBy: 'accepted', settledAt: '2026-12-06T09:00:00.000Z' }),
    );

    expect(run?.jobs).toBeUndefined();
  });

  it('answers nothing under another word for who settled it', () => {
    expect(readRunFile(fileWith({ ...settled, settledBy: 'sweep' }))?.jobs).toHaveLength(1);
  });
});
