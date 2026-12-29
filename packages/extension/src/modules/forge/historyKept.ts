/**
 * Which runs the history of clones keeps, once one more ended.
 *
 * It kept the twenty latest, of every org together: a clone of a whole org
 * stopped part way went from it after twenty clones of a record into other
 * orgs, its journal with it, and could no longer be taken up where it
 * stopped, without a word. A run that waits to be taken up is not counted
 * among the twenty: it stays, with the runs it was built on, until it is
 * taken up or its records are removed.
 */

import type { ForgeExecutionResult } from '@sandforge/shared';

import { stoppedByItsJournal } from './forgeAborted.js';
import { lineOfRuns, removedInItsLine } from './runRetried.js';

/** The most runs kept that ended, or were taken up since: the latest. */
export const ENDED_RUNS_KEPT = 20;

/** The most runs kept beside them that wait to be taken up: each holds the ids of what it wrote. */
export const STOPPED_RUNS_KEPT = 20;

/** Whether a run stopped part way, its journal kept for it to be taken up. */
function stopped(run: ForgeExecutionResult): boolean {
  if (run.journalId === undefined) return false;
  if (run.cancelled === true || run.interrupted === true || run.status === 'failure') return true;
  // A run past the bound keeps its journal for its ids, however it ended.
  return run.status === 'partial' && (run.remapInJournal !== true || stoppedByItsJournal(run));
}

/**
 * The runs of `history`, the latest first, that stay in it, and those it lets
 * go, whose records are then to remove from the plans kept of them.
 */
export function historyKept(history: readonly ForgeExecutionResult[]): {
  kept: ForgeExecutionResult[];
  dropped: ForgeExecutionResult[];
} {
  const staying = new Set(history.slice(0, ENDED_RUNS_KEPT));
  const lastParts = new Set<string>();
  let waiting = 0;
  for (const run of history) {
    if (run.journalId === undefined || lastParts.has(run.journalId)) continue;
    lastParts.add(run.journalId);
    if (staying.has(run) || !stopped(run)) continue;
    if (removedInItsLine(run, history) !== undefined) continue;
    waiting++;
    if (waiting > STOPPED_RUNS_KEPT) break;
    // What it took up, or retried, is read as it is taken up in its turn.
    for (const part of lineOfRuns(run, history)) if (part) staying.add(part);
  }
  return {
    kept: history.filter((run) => staying.has(run)),
    dropped: history.filter((run) => !staying.has(run)),
  };
}
