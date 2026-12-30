/**
 * The other runs of this machine that wrote to an org in the time of the
 * calls a clone left open, as the panel reads them: those of its own history
 * and plans, and those of the other modules and of the terminals. What the
 * target holds of those calls is told beside them (`InFlightTarget.otherRuns`).
 */
import type { ForgeWrittenBetween } from '@sandforge/shared';
import type { RunsDuring } from '../../modules/forge/runsBesideCalls.js';
import { runNotRead } from '../../modules/forge/runsNotRead.js';
import { otherRunsInSweep, type LocalRun } from './removalSweep.js';

/**
 * @param sources - Where the runs are read, each asked for those of the time
 *   of the calls; one that fails may hold a run that wrote then.
 */
export function runsDuringCalls(
  ...sources: ReadonlyArray<(written: ForgeWrittenBetween) => Promise<LocalRun[]>>
): RunsDuring {
  return async (calls) => {
    const iso = (at: number): string => new Date(at).toISOString();
    const written = { first: iso(calls.from), last: iso(calls.to) };
    const runs = await Promise.all(
      sources.map(async (read) => read(written).catch((): LocalRun[] => [runNotRead()])),
    );
    return otherRunsInSweep(written, runs.flat(), [calls]);
  };
}
