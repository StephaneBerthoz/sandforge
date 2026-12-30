/**
 * What the other parts of a clone hold in the org: a run stopped and taken
 * up, or retried, is listed, and removed, a part at a time, so that a part
 * that created nothing read as a run with nothing to take back while the part
 * before it still held every record.
 */
import type { ForgeExecutionResult, ForgeRemovalPlan } from '../types/forge.types.js';
import {
  forgeRemovalPlanCountsLeft,
  forgeRunCountsLeft,
  removalTookAll,
} from './forge-run-records.js';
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

/**
 * The runs `run` was built on, as the history keeps them: itself, the run it
 * retried or resumed, and so on back. Ends on `undefined` when the history no
 * longer holds the run the last one names.
 */
export function forgeLineOfRuns<Run extends Pick<ForgeExecutionResult, 'forgeId' | 'retryOf'>>(
  run: Run | undefined,
  history: readonly Run[],
): Array<Run | undefined> {
  const line: Array<Run | undefined> = [];
  const seen = new Set<string>();
  let at = run;
  while (at && !seen.has(at.forgeId)) {
    seen.add(at.forgeId);
    line.push(at);
    const { retryOf }: Pick<Run, 'retryOf'> = at;
    if (retryOf === undefined) break;
    at = history.find((entry) => entry.forgeId === retryOf);
    if (!at) line.push(undefined);
  }
  return line;
}

/**
 * The entry of `history` in the line of runs `entry` was built on whose
 * records a removal took, or undefined when none was removed.
 */
export function forgeRemovedInItsLine<
  Run extends Pick<ForgeExecutionResult, 'forgeId' | 'retryOf' | 'undo'>,
>(entry: Run, history: readonly Run[]): Run | undefined {
  return forgeLineOfRuns(entry, history).find((run) => run?.undo !== undefined);
}

/**
 * The run of `history` that went on from `run` last, a retry of it or the part
 * that took it up, or one built on those: what is left of the clone is that
 * one's to write. Run again from `run`, the records it wrote since go in a
 * second time. Undefined when none did, or when the records of each that did
 * were deleted since.
 */
export function forgeWentOnSince<
  Run extends Pick<ForgeExecutionResult, 'forgeId' | 'retryOf' | 'timestamp' | 'undo'>,
>(run: Pick<Run, 'forgeId'>, history: readonly Run[]): Run | undefined {
  return history
    .filter(
      (entry) =>
        entry.forgeId !== run.forgeId &&
        !removalTookAll(entry.undo) &&
        forgeLineOfRuns(entry, history).some((part) => part?.retryOf === run.forgeId),
    )
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))[0];
}
