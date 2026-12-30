/**
 * The Bulk API jobs a person says have ended, where the org cannot be asked:
 * the user who asks may not read a job someone else sent, or every read of it
 * fails. Such a job held a rewind, an undo or a restore for the seven days the
 * org keeps it, though its state is in the org's Setup for its administrator
 * to read.
 *
 * Said once, in the editor or on a command line, it holds for every act of
 * this machine: a mark per job, kept beside the notes of the calls out
 * (`callsOut.ts`). It holds back nothing the org says: a job it answers for is
 * read, marked or not; and one marked is waited for until it is priced to have
 * ended all the same (`jobPricedEnd`).
 */

import { readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  BULK_JOB_ID,
  readJobResults,
  type IngestJobReading,
} from '../../core/engine/ingestJobRead.js';
import { makeOwnerOnlyDirSync, OWNER_ONLY_FILE_MODE } from '../../core/storage/ownerOnlyFiles.js';
import { storageWrittenDirOf } from '../forge/storageWritten.js';

/** The flag that says, on a command line, that a job the org cannot be asked about has ended. */
export const ACCEPT_UNREAD_JOB = '--accept-unread-job';

/** The folder of the marks, in the one the editor and the command lines share. */
export const JOBS_SETTLED_FOLDER = 'jobs-settled';

/** Past this no act waits for a job, marked or not: the org keeps one seven days. */
const MARK_KEPT_MS = 8 * 24 * 60 * 60_000;

const folderOf = (): string => join(dirname(storageWrittenDirOf()), JOBS_SETTLED_FOLDER);

/** The mark of a job, by its id in either of its forms. */
const markOf = (job: string): string => join(folderOf(), `${job.slice(0, 15)}.json`);

/** Whether a person said `job` has ended. */
export function jobSettled(job: string): boolean {
  return BULK_JOB_ID.test(job) && statSync(markOf(job), { throwIfNoEntry: false }) !== undefined;
}

/** Remove the marks no act looks for any more. */
function forgetOld(folder: string): void {
  for (const name of readdirSync(folder)) {
    const file = join(folder, name);
    const kept = statSync(file, { throwIfNoEntry: false });
    if (kept && Date.now() - kept.mtimeMs > MARK_KEPT_MS) rmSync(file, { force: true });
  }
}

/**
 * Take the word of a person that each of `jobs` has ended, for those the org
 * cannot be asked about: one it answers for is left to be read, and so is one
 * it says it does not hold. Before the act that waits for them.
 *
 * @throws Error naming a job whose mark could not be kept: the act would wait for it.
 */
export async function settleUnreadJobs(
  jobs: readonly string[] | undefined,
  org: IngestJobReading,
): Promise<void> {
  for (const job of new Set(jobs ?? [])) {
    const read = await readJobResults(org, job, { successfulOnly: true, leaveOpen: true });
    if (read.state !== 'unread' || read.gone) continue;
    try {
      const folder = folderOf();
      makeOwnerOnlyDirSync(folder);
      forgetOld(folder);
      const mark = JSON.stringify({ job, settledAt: new Date().toISOString() });
      writeFileSync(markOf(job), mark, { mode: OWNER_ONLY_FILE_MODE });
    } catch (err: unknown) {
      throw new Error(
        `Bulk API job ${job} could not be noted as ended on this machine ` +
          `(${extractErrorMessage(err)}). No record was read or written.`,
        { cause: err },
      );
    }
  }
}

/** What a person looks at, and says, to settle `jobs`, by the `flags` that say it on a command line. */
export function endedJobsWords(jobs: readonly string[], flags: string): string {
  return (
    `Once Bulk Data Load Jobs in the org's Setup says ${jobs.length > 1 ? 'they have' : 'it has'} ` +
    `ended, ${flags} says so to every command of this machine.`
  );
}

/** The flags that say each of `jobs` has ended, as a command's line takes them. */
export function unreadJobFlags(jobs: readonly string[]): string {
  return jobs.map((job) => `${ACCEPT_UNREAD_JOB} ${job}`).join(' ');
}

/**
 * A refusal, in the words of a command line: with the flag that settles the
 * jobs it waits for that the org cannot be asked about. The panel has a button.
 */
export function withUnreadJobFlag<
  Refusal extends { message: string; unreadJobs?: readonly string[] },
>(refusal: Refusal): Refusal {
  const { message, unreadJobs: jobs = [] } = refusal;
  if (jobs.length === 0) return refusal;
  return { ...refusal, message: `${message} ${endedJobsWords(jobs, unreadJobFlags(jobs))}` };
}
