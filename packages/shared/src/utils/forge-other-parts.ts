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
  forgeRunCreatedSome,
  removalTookAll,
} from './forge-run-records.js';
import type { RewoundNow, RewoundRun } from './rewound-marks.js';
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
 * A run as a rewind's mark reads it: the target it wrote to, from its start
 * to its record, and the objects it created records of — those its graph set
 * out to clone, for a run recorded before it kept them. Nothing for a run
 * that wrote nothing, or whose target or date is not known.
 */
export function forgeRewoundRun(
  run: ForgeExecutionResult | ForgeRemovalPlan,
): RewoundRun | undefined {
  const ended = Date.parse(run.timestamp);
  if (!run.targetOrgId || !Number.isFinite(ended)) return undefined;
  let objects: string[];
  if ('objects' in run) {
    objects = run.objects.map((object) => object.objectApiName);
  } else {
    if ((run.createdCount ?? run.idRemapCount) === 0 && !run.updatedCount) return undefined;
    const created = run.idRemapCreated ?? [];
    objects = (created.length > 0 ? created : run.graph.nodes).map(
      (object) => object.objectApiName,
    );
  }
  const duration = Number.isFinite(run.duration) && run.duration > 0 ? run.duration : 0;
  const taken = 'checkpoint' in run && run.checkpoint?.state === 'taken' ? run.checkpoint : null;
  return {
    orgId: run.targetOrgId,
    startedAt: new Date(ended - duration).toISOString(),
    endedAt: run.timestamp,
    objects,
    ...(taken ? { checkpointId: taken.checkpointId } : {}),
  };
}

/** What the rewinds of its target did of a run (`rewoundNow`), as the ledger this machine keeps says. */
export type ForgeRewoundOf = (run: ForgeExecutionResult) => RewoundNow | undefined;

/** Where no rewind is known of. */
const NONE_REWOUND: ForgeRewoundOf = () => undefined;

/**
 * The entry of `history` in the line of runs `entry` was built on whose
 * records a removal or a rewind took, whole or in part: what goes on from
 * `entry` would link to records that are gone. Undefined when none was.
 */
export function forgeCutInItsLine(
  entry: ForgeExecutionResult,
  history: readonly ForgeExecutionResult[],
  rewound: ForgeRewoundOf = NONE_REWOUND,
): ForgeExecutionResult | undefined {
  return forgeLineOfRuns(entry, history).find(
    (run) => run !== undefined && (run.undo !== undefined || rewound(run) !== undefined),
  );
}

/** Whether a run created no record, as far as it is known: a call never answered may have. */
function createdNothing(run: ForgeExecutionResult): boolean {
  if ((run.mayHaveBeenWritten ?? []).some(({ sourceIds }) => sourceIds.length > 0)) return false;
  return run.idRemapCreated === undefined
    ? (run.createdCount ?? run.idRemapCount) === 0
    : !forgeRunCreatedSome(run);
}

/**
 * The run of `history` that went on from `run` last, a retry of it or the part
 * that took it up, or one built on those: what is left of the clone is that
 * one's to write. Run again from `run`, the records it wrote since go in a
 * second time. Undefined when none did, or when the records of each that did
 * were deleted since, or taken back by a rewind.
 *
 * One that can be gone on with comes first. Where none can, records of their
 * line being gone ({@link forgeCutInItsLine}), the last that has some of its
 * own left is named: they are to delete before `run` is gone on from. Such a
 * one that created none holds nothing, and is left out: `run` named it, and
 * neither of the two was ever retried again.
 */
export function forgeWentOnSince(
  run: Pick<ForgeExecutionResult, 'forgeId'>,
  history: readonly ForgeExecutionResult[],
  rewound: ForgeRewoundOf = NONE_REWOUND,
): ForgeExecutionResult | undefined {
  const later = history.filter(
    (entry) =>
      entry.forgeId !== run.forgeId &&
      forgeLineOfRuns(entry, history).some((part) => part?.retryOf === run.forgeId) &&
      !removalTookAll(entry.undo) &&
      rewound(entry)?.whole !== true,
  );
  const cut = (entry: ForgeExecutionResult): boolean =>
    forgeCutInItsLine(entry, history, rewound) !== undefined;
  const last = (runs: readonly ForgeExecutionResult[]): ForgeExecutionResult | undefined =>
    [...runs].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))[0];
  return (
    last(later.filter((entry) => !cut(entry))) ??
    last(later.filter((entry) => cut(entry) && !createdNothing(entry)))
  );
}
