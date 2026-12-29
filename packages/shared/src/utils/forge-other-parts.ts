/**
 * What the other parts of a clone hold in the org: a run stopped and taken
 * up, or retried, is listed, and removed, a part at a time, so that a part
 * that created nothing read as a run with nothing to take back while the part
 * before it still held every record.
 */
import type { ForgeExecutionResult, ForgeRemovalPlan } from '../types/forge.types.js';
import { forgeRemovalPlanCountsLeft, forgeRunCountsLeft } from './forge-run-records.js';
import { runsInItsLine, type RunInLine } from './runs-in-its-line.js';

/** A part of a run, and how many of its records a removal would still take. */
export interface ForgePartLeft {
  forgeId: string;
  records: number;
}

/** A history entry, or the plan kept of a run the history dropped, as its line of runs reads it. */
export function forgeRunInLine(run: ForgeExecutionResult | ForgeRemovalPlan): RunInLine {
  const journalId = 'objects' in run ? run.inJournal?.journalId : run.journalId;
  return {
    forgeId: run.forgeId,
    ...(run.retryOf !== undefined ? { retryOf: run.retryOf } : {}),
    ...(journalId !== undefined ? { journalId } : {}),
  };
}

/**
 * The runs of `run`'s line, itself left out, that wrote to the same org and
 * have records a removal would still take, each with how many.
 *
 * @param run - The run asked about, in `runs` or not.
 * @param runs - The history's entries, and the plans kept of the runs it dropped.
 */
export function forgeOtherPartsLeft(
  run: ForgeExecutionResult | ForgeRemovalPlan,
  runs: ReadonlyArray<ForgeExecutionResult | ForgeRemovalPlan>,
): ForgePartLeft[] {
  const { inLine } = runsInItsLine(run.forgeId, [run, ...runs].map(forgeRunInLine), new Map());
  return runs.flatMap((other) => {
    if (other.forgeId === run.forgeId || !inLine.has(other.forgeId)) return [];
    if (other.targetOrgId !== run.targetOrgId) return [];
    const left = 'objects' in other ? forgeRemovalPlanCountsLeft(other) : forgeRunCountsLeft(other);
    const records = left.reduce((sum, object) => sum + object.count, 0);
    return records > 0 ? [{ forgeId: other.forgeId, records }] : [];
  });
}
