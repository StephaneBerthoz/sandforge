import { mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkpointRefusalWords, dataOpsRefusalWords } from '@sandforge/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import {
  JOBS_SETTLED_FOLDER,
  jobSettled,
  settleUnreadJobs,
  withUnreadJobFlag,
} from './settledJobs.js';

const JOB = '750000000000001AAA';
const OTHER = '750000000000002AAA';
const FOLDER = join(process.env['SANDFORGE_JOURNAL_DIR'] as string, JOBS_SETTLED_FOLDER);

/** An org that answers a read of a job with its state, or with an error. */
function orgOf(answer: string | Error) {
  const abort = vi.fn(async () => undefined);
  const check = vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return { state: answer };
  });
  const org: IngestJobReading = {
    bulk2: { job: () => ({ check, abort, getSuccessfulResults: async () => [] }) },
  };
  return { org, check, abort };
}
const unasked = new Error('connect ETIMEDOUT');

describe('settleUnreadJobs', () => {
  afterEach(() => {
    rmSync(FOLDER, { recursive: true, force: true });
  });

  it('takes a person’s word that a job the org cannot be asked about has ended, whichever form its id has', async () => {
    const { org } = orgOf(unasked);
    expect(jobSettled(JOB)).toBe(false);

    await settleUnreadJobs([JOB, JOB], org);

    expect(jobSettled(JOB)).toBe(true);
    expect(jobSettled(JOB.slice(0, 15))).toBe(true);
    expect(jobSettled(OTHER)).toBe(false);
    if (process.platform !== 'win32') {
      expect(statSync(join(FOLDER, readdirSync(FOLDER)[0])).mode & 0o777).toBe(0o600);
    }
  });

  it.each([
    ['one still running', 'InProgress'],
    ['one still open, which it ends in no org', 'Open'],
    ['one that ended', 'JobComplete'],
    ['one the org says it does not hold', new Error('NOT_FOUND: no such job')],
  ])('takes no word of a job the org answers for: %s', async (_which, answer) => {
    const { org, abort } = orgOf(answer);

    await settleUnreadJobs([JOB], org);

    expect(jobSettled(JOB)).toBe(false);
    expect(abort).not.toHaveBeenCalled();
  });

  it('asks the org nothing without a word given', async () => {
    const { org, check } = orgOf(unasked);
    await settleUnreadJobs(undefined, org);
    expect(check).not.toHaveBeenCalled();
  });

  it('forgets a word once no act waits for its job any more', async () => {
    const { org } = orgOf(unasked);
    await settleUnreadJobs([JOB], org);
    const nineDaysAgo = new Date(Date.now() - 9 * 24 * 60 * 60_000);
    utimesSync(join(FOLDER, readdirSync(FOLDER)[0]), nineDaysAgo, nineDaysAgo);

    await settleUnreadJobs([OTHER], org);

    expect(jobSettled(JOB)).toBe(false);
    expect(jobSettled(OTHER)).toBe(true);
  });

  it('stops the act when it cannot keep the word, which the act would not know of', async () => {
    mkdirSync(join(FOLDER, '..'), { recursive: true });
    writeFileSync(FOLDER, 'a file in the place of the folder');

    const refused: unknown = await settleUnreadJobs([JOB], orgOf(unasked).org).catch(
      (err: unknown) => err,
    );
    const said = (refused as Error).message;
    expect(said).toMatch(
      new RegExp(`^Bulk API job ${JOB} could not be noted as ended on this machine \\(.*\\)\\. No`),
    );
    // Whichever page asked, it says so in its own language.
    expect(checkpointRefusalWords(said)?.map(({ key }) => key)).toEqual([
      'common.callsRunning.jobNotNoted',
      'checkpoint.refused.nothing.done',
    ]);
    expect(dataOpsRefusalWords(said)?.map(({ key }) => key)).toEqual([
      'common.callsRunning.jobNotNoted',
      'dataops.refused.nothingDone',
    ]);
  });
});

describe('withUnreadJobFlag', () => {
  it('names, after a refusal, the flag that settles each job it waits for', () => {
    const message = 'It may still be running. No record was written.';
    expect(withUnreadJobFlag({ code: 'RUN_WRITING', message, unreadJobs: [JOB] })).toEqual({
      code: 'RUN_WRITING',
      message:
        `${message} Once Bulk Data Load Jobs in the org's Setup says it has ended, ` +
        `--accept-unread-job ${JOB} says so to every command of this machine.`,
      unreadJobs: [JOB],
    });
    expect(withUnreadJobFlag({ message, unreadJobs: [JOB, OTHER] }).message).toContain(
      `they have ended, --accept-unread-job ${JOB} --accept-unread-job ${OTHER} says so`,
    );
    expect(withUnreadJobFlag({ message })).toEqual({ message });
  });
});
