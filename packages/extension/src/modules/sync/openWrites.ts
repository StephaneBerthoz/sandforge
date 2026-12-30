/**
 * What another run of this machine is told of a Sync or a Seed run kept in a
 * file (`SyncRunCreations`), beside the records it names: what it does, and
 * the calls and Bulk API jobs whose records its file names none of.
 *
 * Told by its records alone, a run killed in its first call named nothing and
 * was no run at all: the removal of the run before it took for its own what
 * the second had written of the same rows.
 */

import { unansweredWrite, type UnansweredWrite } from '../forge/runsBesideCalls.js';
import { restCallsOpen, type InFlightCall } from './inFlightCall.js';
import type { SyncRunKept } from './SyncRunCreations.js';

/** When the org may have run a call, from the first of its sends on. */
const whenItRan = ({
  objectApiName,
  at,
  firstAt,
}: Pick<InFlightCall, 'objectApiName' | 'at' | 'firstAt'>): UnansweredWrite =>
  unansweredWrite({ objectApiName, at, ...(firstAt !== undefined ? { firstAt } : {}) });

/**
 * The calls and the jobs of a run that name no record they made: those no
 * answer came for, still open, and those the person settled at a word, which
 * says their records are looked at and names none.
 */
export function openWritesOf(
  run: Partial<
    Pick<
      SyncRunKept,
      'end' | 'inFlight' | 'brokenCalls' | 'callsAccepted' | 'jobs' | 'jobsAccepted'
    >
  >,
): UnansweredWrite[] {
  const calls = [...restCallsOpen(run), ...(run.callsAccepted ?? [])];
  const jobs = [...(run.jobs ?? []), ...(run.jobsAccepted ?? [])];
  return [
    ...calls.map(whenItRan),
    ...jobs.map(({ objectApiName, at, job = '' }) => unansweredWrite({ objectApiName, at, job })),
  ];
}

/** When the org may have run each of the run's own REST calls no answer came for. */
export function callSpansOf(
  run: Pick<SyncRunKept, 'end' | 'inFlight' | 'brokenCalls'>,
): UnansweredWrite[] {
  return restCallsOpen(run).map(whenItRan);
}

/** The configuration a seed's file names, the panel's and the command line's. */
const SEED_CONFIGURATION = 'sandforge-seed';

/** What a run does, by its action in the audit trail: what a list names it by. */
export function actionOfRun(run: Pick<SyncRunKept, 'configId' | 'origin' | 'realtime'>): string {
  if (run.origin !== undefined) return run.origin === 'csv' ? 'seed_csv_import' : 'seed_clone';
  if (run.realtime) return 'realtime_sync';
  return run.configId === SEED_CONFIGURATION ? 'seed_execute' : 'sync_execute';
}
