/**
 * The Bulk API jobs a run left that the org has not ended, as a removal of
 * the run says them.
 *
 * A run killed once its job was closed leaves the org writing it to its end:
 * a removal played meanwhile found no record of it to take, said the run had
 * created none and ended in success — run for real, 600 products were in the
 * org by then and 2 100 at the end of the job. What a removal finds of such a
 * job is said: it ends partial, it names the job, and played again once the
 * job has ended it takes what the job wrote.
 *
 * One the org would not let be read, as a job another user sent, may still be
 * writing too: a removal took it for ended, and what it wrote after it stayed
 * in the org. It is waited for as a rewind waits for one (`unansweredCalls`):
 * until the org keeps no job of that day, or, once a person says it has ended
 * or the org that it holds no such job, until it is priced to have.
 */
import type { ForgeJobUnderway, ForgeUndoStatus, RunRemovalRefusalFacts } from '@sandforge/shared';
import { endsAt, LONGEST_CALL_MS } from '../../core/common/callStillRunning.js';
import { jobPricedEnd } from '../sync/jobPricedEnd.js';
import { jobSettled } from '../sync/settledJobs.js';
import { JOB_KEPT_MS } from '../sync/unansweredCalls.js';
import type {
  InFlightJobNotRead,
  InFlightJobUnderway,
  InFlightReconciliation,
} from './ForgeInFlight.js';

/** What is known of a run's jobs once its calls were looked for. */
type JobsFound = Pick<InFlightReconciliation, 'underway' | 'jobsNotRead'>;

/** A job that could not be read back, while the org may still be running it. */
function notReadYet(
  { objectApiName, jobId, rows, reason, gone, sentAt, ahead }: InFlightJobNotRead,
  now: number,
): ForgeJobUnderway[] {
  const settled = gone === true || jobSettled(jobId);
  const ends = settled
    ? jobPricedEnd({ at: new Date(sentAt).toISOString(), rows }, ahead)
    : sentAt + ahead + JOB_KEPT_MS + LONGEST_CALL_MS;
  const leftMs = ends - (now + ahead);
  if (leftMs <= 0) return [];
  return [
    {
      objectApiName,
      jobId,
      rows,
      notRead: reason,
      retryAt: endsAt(leftMs, now),
      ...(settled ? { settled } : {}),
    },
  ];
}

/**
 * The jobs still to write, of what a removal, or its preview, found of the
 * calls under way. A job left open past its hour of grace, which only a
 * preview finds, is not one: the removal aborts it.
 */
export function jobsStillWriting(
  reconciled: JobsFound | undefined,
  now: number = Date.now(),
): ForgeJobUnderway[] {
  const running = (reconciled?.underway ?? [])
    .filter(
      ({ state, graceLeftMs }) => state !== 'Open' || graceLeftMs === undefined || graceLeftMs > 0,
    )
    .map(({ graceLeftMs: _, ...job }: InFlightJobUnderway) => job);
  return [...running, ...(reconciled?.jobsNotRead ?? []).flatMap((job) => notReadYet(job, now))];
}

/** The rows of those jobs, a job a removal aborts included: said with the job, not as out of reach. */
export function rowsInJobs(reconciled: JobsFound | undefined, now: number = Date.now()): number {
  return [
    ...(reconciled?.underway ?? []),
    ...(reconciled?.jobsNotRead ?? []).flatMap((job) => notReadYet(job, now)),
  ].reduce((sum, { rows }) => sum + rows, 0);
}

/** Of `jobs`, those a person's word settles (`settleUnreadJobs`); no key when there is none. */
export function unreadJobsIn(jobs: readonly ForgeJobUnderway[]): { unreadJobs?: string[] } {
  const unread = jobs.filter(({ notRead, settled }) => notRead !== undefined && !settled);
  return unread.length > 0 ? { unreadJobs: unread.map(({ jobId }) => jobId) } : {};
}

/**
 * What a removal held back by `jobs` names of them, for the page to say in its
 * language: those the org says are running, whose rows the next removal
 * takes, apart from those it would not let be read, whose rows it does not.
 */
export function jobsHeldFacts(
  jobs: readonly ForgeJobUnderway[],
): RunRemovalRefusalFacts & { unreadJobs?: string[] } {
  const running = jobs.filter(({ notRead }) => notRead === undefined);
  const unread = jobs.filter(({ notRead }) => notRead !== undefined);
  return {
    ...(running.length > 0 ? { jobsRunning: running } : {}),
    ...(unread.length > 0 ? { jobsUnread: unread } : {}),
    ...unreadJobsIn(jobs),
  };
}

/** How a removal ended, once the jobs still writing are counted: records of the run come after it. */
export function removalStatusWithJobs(
  status: ForgeUndoStatus,
  jobs: readonly ForgeJobUnderway[],
): ForgeUndoStatus {
  return status === 'success' && jobs.length > 0 ? 'partial' : status;
}

/**
 * What a removal says of each job still writing, and what takes what it
 * writes: the removal again, once the job has ended, or, of a job its run
 * never closed, once its hour is past.
 *
 * @param again - How the removal is played again: "run this line again".
 */
export function jobsStillWritingWords(jobs: readonly ForgeJobUnderway[], again: string): string[] {
  return jobs.map((job) => {
    const { objectApiName, jobId, rows, state, processed, openUntil } = job;
    if (job.notRead !== undefined) return notReadWords(job, again);
    return state === 'Open'
      ? `Bulk API job ${jobId} is still open, with ${rows} ${objectApiName} row(s) it may ` +
          `write: ${again} ${openUntil !== undefined ? `from ${openUntil}` : 'an hour after it was opened'}, ` +
          'which aborts it, or deletes what it wrote if it has ended.'
      : `Bulk API job ${jobId} is still writing ${rows} ${objectApiName} row(s)` +
          `${processed !== undefined ? `, ${processed} processed so far` : ''}: ${again} once it ` +
          'has ended, which deletes what it wrote.';
  });
}

/** The same, of a job that could not be read back. */
function notReadWords(
  { objectApiName, jobId, rows, notRead, retryAt, settled }: ForgeJobUnderway,
  again: string,
): string {
  return (
    `Bulk API job ${jobId}, sent with ${rows} ${objectApiName} row(s), could not be read back ` +
    `(${notRead}), and ` +
    (settled
      ? `is priced to have ended by ${retryAt}: ${again} from then, with the sweep for what it wrote.`
      : `may still be writing them: ${again} once the org answers for it, which deletes what it ` +
        `wrote, or from ${retryAt}, when no job of that day is left, with the sweep for what it wrote.`)
  );
}

/** The code of a removal the panel refuses while a job of the run is not ended. */
export const JOB_UNDERWAY = 'JOB_UNDERWAY';

/**
 * Why the panel removes nothing of a run while a job of it is not ended. Its
 * removal marks the run, and the next one looks for no call again: made now,
 * what the job writes after it would stay in the org, out of its reach.
 */
export function removalWaitsForJobs(jobs: readonly ForgeJobUnderway[]): string {
  return [...jobsStillWritingWords(jobs, 'run the removal again'), 'Nothing was deleted.'].join(
    ' ',
  );
}
