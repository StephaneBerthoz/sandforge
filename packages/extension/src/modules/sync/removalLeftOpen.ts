/**
 * Whether the removal of a Seed or a Sync run leaves the run open, and the
 * status it ends on then: one rule for the Seed and Sync pages and for
 * `sandforge seed --remove` and `sandforge sync --remove`.
 *
 * A REST call the run stopped during that no sweep settled may have left
 * records the org gave no id of, and a Bulk API job of the run that no line
 * answers may have written records no file names: a removal that took every
 * record the file names says `partial` while either stays, in its answer and
 * in the audit trail, as one whose sweep was refused does
 * (`removalStatusWithSweep`). Written once per caller, the rule was fixed on
 * the Sync page and not on the Seed page, which said `success` with a call
 * still open.
 */

import type { ForgeUndoStatus, RunRemovalJob, RunRemovalRefusalFacts } from '@sandforge/shared';
import { JOB_UNDERWAY } from '../forge/jobsUnderway.js';

/** A call as the removal leaves it: `settled` once its sweep, or its listing, settled it. */
export type CallLeft = { objectApiName: string; settled?: boolean } | undefined;

/**
 * Whether the removal leaves the run open.
 *
 * @param call - The REST call the run stopped during, as the removal leaves it.
 * @param jobs - The Bulk API jobs of the run no line answers, once the removal
 *   read them back.
 */
export function removalLeavesRunOpen(call: CallLeft, jobs: number): boolean {
  return (call !== undefined && call.settled !== true) || jobs > 0;
}

/**
 * The status of a removal that ended on `status`: `partial` for one that
 * otherwise succeeded while it leaves the run open ({@link removalLeavesRunOpen}),
 * any other status as it is.
 */
export function statusLeavingRunOpen(
  status: ForgeUndoStatus,
  call: CallLeft,
  jobs: number,
): ForgeUndoStatus {
  return status === 'success' && removalLeavesRunOpen(call, jobs) ? 'partial' : status;
}

/** A Bulk API job of a run that no line of its file answers, as its removal names it. */
export interface JobLeftOpen {
  job?: string;
  objectApiName: string;
  rows: number;
}

/** A job as the page is told it. */
const toldOf = ({ job, objectApiName, rows }: JobLeftOpen): RunRemovalJob => ({
  ...(job !== undefined ? { jobId: job } : {}),
  objectApiName,
  rows,
});

const jobWords = (job: JobLeftOpen): string =>
  `Bulk API job ${job.job ?? ''}, of ${job.rows} ${job.objectApiName} row(s),`;

/**
 * The refusal of a removal that has nothing to take while a Bulk API job of
 * the run has not ended: the job, and when the removal takes what it writes.
 * Killed during its first job, a run was said to have created nothing, and
 * one whose other records had gone, to be removed already, while the org
 * wrote on. Undefined when no job of it runs.
 *
 * @param states - What the org said of each job, by its id.
 * @param what - What is removed: a run, a load.
 */
export function refusedWhileItsJobRuns(
  jobs: readonly JobLeftOpen[],
  states: ReadonlyMap<string, string>,
  what = 'run',
): { message: string; code: typeof JOB_UNDERWAY; facts: RunRemovalRefusalFacts } | undefined {
  const running = jobs.filter((job) => states.get(job.job ?? '') === 'running');
  if (running.length === 0) return undefined;
  return {
    message: [
      ...running.map(
        (job) =>
          `${jobWords(job)} has not ended in the org: start the removal of the ${what} again once it has, ` +
          'which deletes what it wrote.',
      ),
      'Nothing was deleted.',
    ].join(' '),
    code: JOB_UNDERWAY,
    facts: { jobsRunning: running.map(toldOf) },
  };
}

/**
 * What the refusal of a removal with nothing to take adds of the jobs the
 * org did not answer for: what they wrote is in no file. In words for the
 * log, and by what they are for the page; both empty without one.
 */
export function jobsNotRead(
  jobs: readonly JobLeftOpen[],
  states: ReadonlyMap<string, string>,
): { words: string; facts: RunRemovalRefusalFacts } {
  const unread = jobs.filter((job) => states.get(job.job ?? '') !== 'running');
  return {
    words: unread
      .map(
        (job) =>
          ` ${jobWords(job)} could not be read back: what it wrote stays in the org, named in no ` +
          'file, until a removal reads it.',
      )
      .join(''),
    facts: unread.length > 0 ? { jobsUnread: unread.map(toldOf) } : {},
  };
}
