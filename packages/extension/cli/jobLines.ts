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
import { minuteOf, type InFlightCall } from './inFlightCall.js';
import { sweepOptionWords } from './removal/sweepCli.js';
import { bulkJobSeconds } from '../src/core/engine/bulkJobCost.js';
import { SWEEP_TRAIL_MS } from '../src/modules/forge/ForgeRunSweep.js';
import type { SyncRunCall, SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import { removalLeavesRunOpen, statusLeavingRunOpen } from '../src/modules/sync/removalLeftOpen.js';

/** The flag that settles, at the person's word, a job the org can no longer be asked about (`unreadJobs.ts`). */
export const ACCEPT_UNREAD_JOB = '--accept-unread-job';

/** How long after its line a Bulk API job is priced to write: its wait and 60 records saved a second. */
export function jobSpanMs(rows: number): number {
  return Math.ceil(bulkJobSeconds(rows, 'save') * 1000);
}

/**
 * When a job is priced to have ended, a minute's trail on, rounded up to the
 * minute: on the org's clock when `ahead` says how far it stands from this
 * machine's, in epoch milliseconds.
 */
export function jobPricedEnd(job: Pick<SyncRunCall, 'at' | 'rows'>, ahead = 0): number {
  const ends = Date.parse(job.at) + ahead + jobSpanMs(job.rows) + SWEEP_TRAIL_MS;
  return Math.ceil(ends / 60_000) * 60_000;
}

/** `at`, epoch milliseconds or an ISO date, as the hour and minute it says, in UTC. */
export function hourOf(at: number | string): string {
  const date = new Date(at);
  return Number.isFinite(date.getTime()) ? `${date.toISOString().slice(11, 16)} UTC` : String(at);
}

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

/**
 * What reading back a run's Bulk API jobs came to, as the lines the command
 * prints: each job no line of the run's file answered, read back from the
 * target by its id.
 */
/** What the line of a job the org can no longer be asked about is told of its run and the org's clock. */
export interface JobLinesContext {
  /**
   * The run: whether it ended, and whether it created records of its own.
   * A run killed is swept from its first write to a minute after its last; a
   * run that ended, through the window of its records alone, which may end
   * before the job went, or be none.
   */
  run?: Pick<SyncRunKept, 'end' | 'created'>;
  /** The org's clock as read, and how far it stands ahead of this machine's, in milliseconds. */
  clock?: { now: number; ahead: number };
  /** Set when the run is swept through its writes whether it ended or not: a Sync run's. */
  byWrites?: true;
}

/**
 * The line of a job the org could not be asked about: what `--sweep-list`
 * looks at and what it cannot see, and the flag that settles it, from when.
 */
function unreadLine(
  of: string,
  job: Pick<JobAnswered, 'job' | 'objectApiName' | 'rows' | 'at'>,
  reason: string,
  context: JobLinesContext,
): string {
  const { run, clock, byWrites } = context;
  const listing = sweepOptionWords('--sweep-list');
  const unseen =
    'it cannot see a record the job dated later, nor one created since a removal of the run began';
  const sees =
    run === undefined || run.end === undefined || byWrites
      ? `${listing} shows what the run's user created on ${job.objectApiName} in the run's ` +
        `window, from its first write to a minute after its last: ${unseen}`
      : run.created.some((object) => object.ids.length > 0)
        ? `${listing} shows what the run's user created on ${job.objectApiName} in the window ` +
          "of the run's records, which ends a minute after the last of them and may end before " +
          `the job went: ${unseen}`
        : `${listing} has no window to look in: the run ended with no record of its own to date it`;
  const ends = jobPricedEnd(job, clock?.ahead ?? 0);
  const now = clock?.now ?? Date.now();
  const on = clock ? "on the org's clock" : "by this machine's clock";
  const when = !Number.isFinite(ends)
    ? `cannot settle it: its line names no date it went, and when it is priced to end cannot be told`
    : ends <= now
      ? `${job.job} settles it: it is priced to have ended since ${minuteOf(ends)} ${on}`
      : `${job.job} settles it from ${hourOf(ends)} ${on}, when it is priced to have ended`;
  return (
    `${of}: could not be read back (${reason}): what it created stays, in no file. It went ` +
    `${minuteOf(job.at)} by this machine's clock; ${sees}. Once you are sure nothing of it is ` +
    `left, ${ACCEPT_UNREAD_JOB} ${when}`
  );
}

/**
 * The lines of the jobs a removal read back.
 *
 * @param context - Of a seed's removal, its run and the org's clock as read;
 *   without them, a job the org could not be asked about is said of a run
 *   killed, its time by this machine's clock.
 */
export function jobLines(
  answered: readonly JobAnswered[],
  target: string,
  context: JobLinesContext = {},
): string[] {
  return answered.map(({ job, objectApiName, rows, at, read, answered: kept }) => {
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
        return unreadLine(of, { job, objectApiName, rows, at }, read.reason, context);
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
 * left records (exit 3), however its own deletes went. The rule is the one
 * of every removal of a Seed or a Sync run (`removalLeavesRunOpen`), told
 * the jobs this command left unanswered.
 */
export function leavesCallsOpen(
  call: InFlightCall | undefined,
  answered: readonly JobAnswered[],
): boolean {
  return removalLeavesRunOpen(call, jobsUnanswered(answered).length);
}

/**
 * A removal's status once its run's calls and jobs are read: `partial` for a
 * removal that took all it set out to but leaves a call or a job unsettled
 * ({@link leavesCallsOpen}), as `statusLeavingRunOpen` says it.
 */
export function statusWithCallsOpen(
  status: ForgeUndoStatus,
  call: InFlightCall | undefined,
  answered: readonly JobAnswered[],
): ForgeUndoStatus {
  return statusLeavingRunOpen(status, call, jobsUnanswered(answered).length);
}

/** A job the org could not be asked about that this command settled at the person's word, as its `--json` names it. */
export interface JobSettled {
  job: string;
  objectApiName: string;
  rows: number;
  at: string;
  /** Who settled it: the person (`--accept-unread-job`). */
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
