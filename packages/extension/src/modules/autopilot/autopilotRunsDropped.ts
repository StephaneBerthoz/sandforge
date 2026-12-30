/**
 * The Autopilot runs whose file the bound on the bytes these files take
 * dropped, each on one line of an index beside their folder, as a dropped
 * Seed run is (`seedRunsDropped`): what it left in its org, nothing when its
 * removal had taken it all.
 *
 * What a run created is told of it twice, by its file and by its entry in the
 * audit trail, which outlives the file: a run whose records were all deleted
 * was listed as one never tracked once its file went, with a cleanup of its
 * day to run for records that are gone.
 */

import { join } from 'node:path';
import type { SeedRunDropped } from '@sandforge/shared';
import type { SyncRunKept } from '../sync/SyncRunCreations.js';
import { droppedCleanupLine, droppedOf, SeedRunsDropped } from '../seed/seedRunsDropped.js';

/** The file, under the folder the runs' folder is in, that keeps the dropped runs. */
export const AUTOPILOT_RUNS_DROPPED_FILE = 'autopilot-runs-dropped.ndjson';

/** Dropped runs kept at most: the oldest goes first past it. */
export const AUTOPILOT_RUNS_DROPPED_KEPT = 1_000;

/** The index of the dropped runs kept under `storagePath`. */
export function autopilotRunsDropped(storagePath: string): SeedRunsDropped {
  return new SeedRunsDropped(
    join(storagePath, AUTOPILOT_RUNS_DROPPED_FILE),
    undefined,
    AUTOPILOT_RUNS_DROPPED_KEPT,
  );
}

/** A run dropped while its records are still in its org, by the names its target is known by. */
export type AutopilotRunDropped = SeedRunDropped & Pick<SyncRunKept, 'targetAlias'>;

/** {@link AutopilotRunDropped} of a run, or nothing when it left nothing. */
export function autopilotRunDropped(run: SyncRunKept): AutopilotRunDropped | undefined {
  const dropped = droppedOf(run, new Date().toISOString());
  if (dropped.left.length === 0) return undefined;
  return { ...dropped, ...(run.targetAlias !== undefined ? { targetAlias: run.targetAlias } : {}) };
}

/** What is said of it, in a command's output and a log. `command` is the cleanup as its reader runs it. */
export function autopilotRunDroppedWords(dropped: AutopilotRunDropped, command: string): string {
  const { runId, startedAt, left, targetOrgId, targetAlias = targetOrgId } = dropped;
  const records = left.reduce((sum, { count }) => sum + count, 0);
  const objects = left.map(({ objectApiName, count }) => `${objectApiName} (${count})`).join(', ');
  return (
    `the record of the Autopilot run ${runId}, started ${startedAt}, was dropped to keep the runs ` +
    `kept on this machine within their bound, ${records} of its records still in ${targetAlias}: ` +
    `${objects}. This line lists, deleting nothing, every record you created there since that ` +
    `day, its own among them: ${droppedCleanupLine(dropped, command, targetAlias)}`
  );
}
