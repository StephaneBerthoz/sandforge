/**
 * The runs of the target before one being taken back, of every module that
 * keeps its runs as Sync does, and where each keeps what is noted on it.
 *
 * A Sync that writes over records a seed, a CSV import or a copy from another
 * org had created gives them back once it is taken back: they hold that run's
 * values again, dated by the removal. Noted on the earlier Sync runs alone,
 * it left the seed's own removal to read them as changed since it, and to
 * keep every one of them in the org.
 */

import {
  earlierRunsOf,
  type SyncRunCreations,
  type SyncRunKept,
  type SyncRunRemovalState,
} from './SyncRunCreations.js';

/** The runs one module keeps, as much of them as a removal reads and notes. */
export type RunsOfAModule = Pick<SyncRunCreations, 'list' | 'updateRemoval'>;

/** What a removal of a run is told of the runs before it. */
export interface EarlierRunsOfTarget {
  /** The runs of the same target before it that are not settled, of every module. */
  earlierRuns: SyncRunKept[];
  /** Keeps what a removal did of a run, with the module that keeps that run. */
  updateRemoval: (
    runId: string,
    change: (state: SyncRunRemovalState) => SyncRunRemovalState,
  ) => Promise<void>;
}

/**
 * Read the runs of `run`'s target before it.
 *
 * @param own - The runs of the module `run` is of, which keep it.
 * @param others - Those of the other modules. One whose runs cannot be read
 *   is left out: its removals keep as changed what this one gives back.
 */
export async function earlierRunsOfTarget(
  run: SyncRunKept,
  own: RunsOfAModule,
  others: readonly RunsOfAModule[],
): Promise<EarlierRunsOfTarget> {
  const earlierRuns = earlierRunsOf(run, await own.list());
  const keptBy = new Map<string, RunsOfAModule>();
  for (const other of others) {
    for (const earlier of earlierRunsOf(run, await other.list().catch(() => []))) {
      earlierRuns.push(earlier);
      keptBy.set(earlier.runId, other);
    }
  }
  return {
    earlierRuns,
    updateRemoval: (runId, change) => (keptBy.get(runId) ?? own).updateRemoval(runId, change),
  };
}
