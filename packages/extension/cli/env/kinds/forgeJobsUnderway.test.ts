import { describe, expect, it } from 'vitest';
import type { EnvStepObject } from '@sandforge/shared';
import { commandOf, typedWord } from '../../invocation.js';
import { readForgeRemoval } from './forge.js';
import { withJobsStillWriting } from './forgeJobsUnderway.js';

const JOB = { objectApiName: 'Case', jobId: '750000000000004AAA', rows: 600, processed: 200 };
const ACCOUNT: EnvStepObject = { object: 'Account', created: 0, refused: 0, deleted: 2, kept: 0 };
const WORDS =
  'Bulk API job 750000000000004AAA is still writing 600 Case row(s), 200 processed so far: run ' +
  'this command again once it has ended, which deletes what it wrote.';

/** What `sandforge-clone --remove --json` answers, read as an environment reads it. */
const removal = (underway?: unknown, summary = 's.json') =>
  readForgeRemoval(
    JSON.stringify({
      tool: 'sandforge-clone',
      version: 1,
      action: 'remove',
      summary,
      target: 'TGT',
      includeChanged: false,
      result: { status: 'partial', planned: 0, objects: [], ...(underway ? { underway } : {}) },
      elapsedMs: 1,
    }),
  );

describe('the Bulk API jobs a clone left writing, as an environment reads them', () => {
  it('says why a removal that kept no record ended partial: the job, its rows, and what takes them', () => {
    expect(withJobsStillWriting([ACCOUNT], removal([{ ...JOB, state: 'InProgress' }]))).toEqual([
      ACCOUNT,
      { object: 'Case', created: 0, refused: 0, deleted: 0, kept: 0, reason: WORDS },
    ]);
  });

  it('says it beside what became of the records of the same object', () => {
    const own = { ...ACCOUNT, object: 'Case', kept: 1, reason: '1 changed since the run, kept' };

    expect(withJobsStillWriting([own, ACCOUNT], removal([JOB]))).toEqual([
      ACCOUNT,
      { ...own, reason: `1 changed since the run, kept; ${WORDS}` },
    ]);
  });

  it('says of a job the org would not let be read the whole line that takes the word that it has ended, then to run the command again', () => {
    const notRead = {
      ...JOB,
      processed: undefined,
      notRead: 'INSUFFICIENT_ACCESS',
      retryAt: '2026-12-30T10:10:00.000Z',
    };

    // As the state keeps it, under a folder whose name a shell would split.
    const summary = '/home/me/my envs/dev/accounts.json';
    const [said] = withJobsStillWriting([], removal([notRead], summary));

    expect(said.reason).toContain('could not be read back (INSUFFICIENT_ACCESS), and may still be');
    expect(said.reason).toContain(
      "Once Bulk Data Load Jobs in the org's Setup says it has ended, " +
        `${commandOf('clone')} --remove ${typedWord(summary)} --target TGT --accept-unread-job ` +
        '750000000000004AAA says so to every command of this machine. Then run this command again.',
    );
    const [settled] = withJobsStillWriting([], removal([{ ...notRead, settled: true }]));
    expect(settled.reason).not.toContain('--accept-unread-job');
  });

  it('adds nothing to a removal that found none, nor to an answer it cannot read them in', () => {
    expect(withJobsStillWriting([ACCOUNT], removal())).toEqual([ACCOUNT]);
    expect(withJobsStillWriting([ACCOUNT], removal([{ rows: 'many' }]))).toEqual([ACCOUNT]);
    expect(withJobsStillWriting([ACCOUNT], undefined)).toEqual([ACCOUNT]);
  });
});
