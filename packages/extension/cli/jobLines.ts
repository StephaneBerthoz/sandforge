/**
 * What the removal of a run of `sandforge seed` or `sandforge sync` says of
 * the Bulk API jobs its file names that no line of it answers, once it read
 * each back by its id (`answerJobsInFlight`): a line per job, and the jobs
 * still unanswered under one `--json` key, `jobsUnanswered`.
 *
 * A job the run opened and never closed — the run killed as it uploaded —
 * stays `Open` on the org's side: it writes nothing unless it is closed, and
 * nothing closes it any more. Within its hour of grace it is not aborted, a
 * window may be uploading it still (`readJobResults`). Run for real, such a
 * job was said "still running" with no word of when it would be ended, and
 * the removal's JSON said `success` with no key for it, where a REST call cut
 * short has its `inFlightCall`.
 */

import type { ForgeUndoStatus } from '@sandforge/shared';
import type { JobAnswered } from '../src/modules/sync/inFlightJob.js';
import type { InFlightCall } from './inFlightCall.js';
import { sweepOptionWords } from './removal/sweepCli.js';

/** A job a removal read back and could not answer in the run's file, as its `--json` names it. */
export interface JobUnanswered {
  /** The job's id. */
  job: string;
  objectApiName: string;
  /** The rows the run sent it, and when it went by this machine's clock: as `audit --left` names it. */
  rows: number;
  at: string;
  /**
   * `open`: never closed, within its hour of grace; `running`: the org is
   * processing it; `unread`: the org could not be asked, or no longer holds
   * it; `ended`, `never-closed`: read, but the run's file could not take its
   * answer.
   */
  state: 'open' | 'running' | 'unread' | 'ended' | 'never-closed';
  /** Of an open job: when its hour of grace ends, on the org's clock; from then, the next removal ends it. */
  openUntil?: string;
}

/** `at`, an ISO date, as the hour and minute it says, in UTC. */
function hourOf(at: string): string {
  const date = new Date(at);
  return Number.isFinite(date.getTime()) ? `${date.toISOString().slice(11, 16)} UTC` : at;
}

/**
 * What reading back a run's Bulk API jobs came to, as the lines the command
 * prints: each job no line of the run's file answered, read back from the
 * target by its id.
 */
export function jobLines(answered: readonly JobAnswered[], target: string): string[] {
  return answered.map(({ job, objectApiName, read, answered: kept }) => {
    const of = `  Bulk API job ${job} (${objectApiName})`;
    switch (read.state) {
      case 'ended':
        return kept
          ? `${of}: the run's file holds no answer of it; it ended in ${target}, and the ` +
              `${read.created.length} record(s) it created are removed with the rest`
          : `${of}: it ended in ${target} with ${read.created.length} record(s) created, but ` +
              "the run's file could not take them: they stay, and the next --remove of the run " +
              'reads it again';
      case 'never-closed':
        return `${of}: never closed, it wrote nothing`;
      case 'running':
        return read.openUntil !== undefined
          ? `${of}: open, never closed: it writes nothing unless it is closed; from ` +
              `${hourOf(read.openUntil)} the next --remove ends it`
          : `${of}: still running in ${target}: what it creates stays, and the next --remove ` +
              'of the run reads it again';
      default:
        return (
          `${of}: could not be read back (${read.reason}): what it created stays, in no file; ` +
          `${sweepOptionWords('--sweep-list')} shows what the run's user created since the job ` +
          'went, and once the job is past the time it is priced to end and that listing or ' +
          `${sweepOptionWords('--sweep')} finds nothing of it there, the job is settled`
        );
    }
  });
}

/** The jobs read back whose answer the run's file does not hold now, in the order the run sent them. */
export function jobsUnanswered(answered: readonly JobAnswered[]): JobUnanswered[] {
  return answered.flatMap(
    ({ job, objectApiName, rows, at, read, answered: kept }): JobUnanswered[] => {
      if (kept) return [];
      const said = { job, objectApiName, rows, at };
      if (read.state === 'running') {
        return read.openUntil !== undefined
          ? [{ ...said, state: 'open', openUntil: read.openUntil }]
          : [{ ...said, state: 'running' }];
      }
      return [{ ...said, state: read.state }];
    },
  );
}

/**
 * Whether a removal leaves of its run a REST call no sweep settled, or a
 * Bulk API job the run's file holds no answer of: either may have left
 * records in the org that no file names, and the removal ends as one that
 * left records (exit 3), however its own deletes went. Ending 0, a removal
 * that could not say "nothing is left" read as one that took the run back.
 */
export function leavesCallsOpen(
  call: InFlightCall | undefined,
  answered: readonly JobAnswered[],
): boolean {
  return (call !== undefined && call.settled !== true) || jobsUnanswered(answered).length > 0;
}

/**
 * A removal's status once its run's calls and jobs are read: `partial` for a
 * removal that took all it set out to but leaves a call or a job unsettled
 * ({@link leavesCallsOpen}), as a sweep refused leaves it (`removalStatusWithSweep`):
 * read in the JSON, the status said success where the removal exited 3.
 */
export function statusWithCallsOpen(
  status: ForgeUndoStatus,
  call: InFlightCall | undefined,
  answered: readonly JobAnswered[],
): ForgeUndoStatus {
  return status === 'success' && leavesCallsOpen(call, answered) ? 'partial' : status;
}

/** A job the org could not be asked about that this command settled, as its `--json` names it. */
export interface JobSettled {
  job: string;
  objectApiName: string;
  rows: number;
  at: string;
  /** What settled it: the sweep, or its listing. */
  by: NonNullable<JobAnswered['settled']>;
}

/**
 * The jobs of a removal's `--json`: those still unanswered under
 * `jobsUnanswered`, and those this command settled under `jobsSettled`, as
 * a call it settled says `settled` and `by`; nothing when neither is.
 */
export function jobsJson(answered: readonly JobAnswered[]): {
  jobsUnanswered?: JobUnanswered[];
  jobsSettled?: JobSettled[];
} {
  const left = jobsUnanswered(answered);
  const settled = answered.flatMap(({ job, objectApiName, rows, at, settled: by }) =>
    by !== undefined ? [{ job, objectApiName, rows, at, by }] : [],
  );
  return {
    ...(left.length > 0 ? { jobsUnanswered: left } : {}),
    ...(settled.length > 0 ? { jobsSettled: settled } : {}),
  };
}
