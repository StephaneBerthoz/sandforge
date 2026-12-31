/**
 * What earlier runs between two orgs left in the target, as a run that
 * inserts the same objects again would meet it: what Quick Sync's preview and
 * a history entry's Run again say before they insert.
 *
 * Every re-run of a Sync inserted every record again, and no screen said so:
 * a Quick Sync run each week to refresh a sandbox added a full copy of every
 * record each time. A run of a saved configuration now leaves what earlier
 * runs of it copied as it is (`SyncOrchestrator`); any other insert — a
 * Quick Sync, which keeps no configuration, a run of one never saved or no
 * longer saved — writes every record again, and is told beforehand how many
 * the last run between the same orgs created that are still there.
 */

import type { SyncEarlierCopies, SyncRunCopies } from '@sandforge/shared';
import {
  runsStillThere,
  type CountInTarget,
  type CreatedLeft,
} from '../../core/common/earlierCopies.js';
import type { UnansweredRows } from '../forge/handWorkOfCalls.js';
import { unansweredRowsOf } from './inFlightCall.js';
import { syncRemovalPlan, type SyncRunKept } from './SyncRunCreations.js';

/** What {@link earlierCopiesOf} reads. */
export interface EarlierCopiesDeps {
  /** Every run kept on this machine, newest first. */
  runs: () => Promise<SyncRunKept[]>;
  /** Whether a configuration is saved under this id, so its runs leave what earlier ones copied. */
  isSaved: (configId: string) => boolean;
  /** Of these records of an object, how many the target still holds. */
  countInTarget: CountInTarget;
}

/**
 * What `run` created of `objects` that its removals did not take, in the
 * order it first wrote each object.
 */
export function leftOfRun(run: SyncRunKept, objects: ReadonlySet<string>): CreatedLeft[] {
  const order = run.created.map((object) => object.objectApiName);
  return syncRemovalPlan(run)
    .filter((object) => objects.has(object.objectApiName))
    .sort((a, b) => order.indexOf(a.objectApiName) - order.indexOf(b.objectApiName));
}

/** What `run` sent of `objects` no answer came for, its removal's sweep having settled none of it. */
export function unansweredOfRun(run: SyncRunKept, objects: ReadonlySet<string>): UnansweredRows[] {
  return unansweredRowsOf(run).filter(({ objectApiName }) => objects.has(objectApiName));
}

/**
 * What the last run kept between `sourceOrgId` and `targetOrgId` created of
 * `objects` that is still in the target, or that a run of the saved
 * configuration `configId` leaves as it is. What its removals took is not
 * counted, and the rest is asked of the target; when the target cannot be
 * asked, what the run kept less what its removals took is said, and why. What
 * it sent no answer came for is said apart: the target may hold it, and the
 * run before it whose copies are there is told besides.
 */
export async function earlierCopiesOf(
  input: {
    sourceOrgId: string;
    targetOrgId: string;
    objects: readonly string[];
    configId?: string;
  },
  deps: EarlierCopiesDeps,
): Promise<SyncEarlierCopies> {
  if (input.configId !== undefined && deps.isSaved(input.configId)) {
    return { leftAsIs: true, objects: [] };
  }
  const wanted = new Set(input.objects);
  if (wanted.size === 0) return { leftAsIs: false, objects: [] };
  const found = await runsStillThere(
    (await deps.runs()).filter(
      (kept) => kept.sourceOrgId === input.sourceOrgId && kept.targetOrgId === input.targetOrgId,
    ),
    (run) => leftOfRun(run, wanted),
    // Each of them is one the run is asked for: none comes with another.
    () => true,
    deps.countInTarget,
    (run) => unansweredOfRun(run, wanted),
  );
  const [last, ...olderRuns] = found.map(({ run, objects, mayHold, unread }): SyncRunCopies => ({
    run: {
      runId: run.runId,
      configName: run.configName,
      startedAt: run.startedAt,
      // A session's removal is on its tab: the history lists none.
      ...(run.realtime ? { realtime: true as const } : {}),
    },
    objects,
    ...(mayHold ? { mayHold } : {}),
    ...(unread !== undefined ? { unread } : {}),
  }));
  if (!last) return { leftAsIs: false, objects: [] };
  return { leftAsIs: false, ...last, ...(olderRuns.length > 0 ? { olderRuns } : {}) };
}
