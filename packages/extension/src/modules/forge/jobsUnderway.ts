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
 */
import type { ForgeJobUnderway, ForgeUndoStatus } from '@sandforge/shared';
import type { InFlightJobUnderway, InFlightReconciliation } from './ForgeInFlight.js';

/**
 * The jobs still to write, of what a removal, or its preview, found of the
 * calls under way. A job left open past its hour of grace, which only a
 * preview finds, is not one: the removal aborts it.
 */
export function jobsStillWriting(
  reconciled: Pick<InFlightReconciliation, 'underway'> | undefined,
): ForgeJobUnderway[] {
  return (reconciled?.underway ?? [])
    .filter(
      ({ state, graceLeftMs }) => state !== 'Open' || graceLeftMs === undefined || graceLeftMs > 0,
    )
    .map(({ graceLeftMs: _, ...job }: InFlightJobUnderway) => job);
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
  return jobs.map(({ objectApiName, jobId, rows, state, processed, openUntil }) =>
    state === 'Open'
      ? `Bulk API job ${jobId} is still open, with ${rows} ${objectApiName} row(s) it may ` +
        `write: ${again} ${openUntil !== undefined ? `from ${openUntil}` : 'an hour after it was opened'}, ` +
        'which aborts it, or deletes what it wrote if it has ended.'
      : `Bulk API job ${jobId} is still writing ${rows} ${objectApiName} row(s)` +
        `${processed !== undefined ? `, ${processed} processed so far` : ''}: ${again} once it ` +
        'has ended, which deletes what it wrote.',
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
