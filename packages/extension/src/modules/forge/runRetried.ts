/**
 * What the run a retry retries left in the target, beside the ids of its
 * records: which of them it only linked to, and whether it filled in every
 * lookup between the ones it wrote.
 *
 * The ids alone (`ExecuteOptions.writtenBefore`) say neither. A record the
 * target held before the clone is mapped as one the clone wrote is, and a
 * retry that takes the one for the other writes over a record the run
 * promised to leave as it was.
 *
 * Kept apart from the executor, for the handler to read it from the history
 * without loading it.
 */
import {
  forgeRunCreatedRecords,
  type ForgeExecutionResult,
  type ForgeRelationWrites,
  type ForgeRunObjectRecords,
} from '@sandforge/shared';

/** What is known of the run a retry retries: see `ExecuteOptions.retried`. */
export interface RunRetried {
  /**
   * The source ids mapped onto a record the target already held: linked to,
   * never written, and never to be. Absent when the caller knows of none.
   */
  linkedOnly?: readonly string[];
  /**
   * Whether every lookup between two records it wrote was filled in. Absent
   * or false, the retry reads them back: its second pass may have been
   * refused some, or never have run.
   */
  lookupsFilledIn?: boolean;
  /**
   * Set when a run of the line is gone from the history, or its ids are, and
   * some of `linkedOnly` may be records it wrote: their lookups are left as
   * they are, and those found empty are said.
   */
  lineCut?: true;
  /**
   * The records the runs of the line created, by target id: the retry keeps
   * how its writes date them (`resumeStamps`), for the removal of the run that
   * wrote them to read as the run's doing. Absent when none is known.
   */
  created?: readonly ForgeRunObjectRecords[];
  /**
   * When the target dated the updates of the relations of contacts the runs
   * of the line gave part of what they lacked, a field refused
   * (`ForgeDirectRelations.givenShort`): one last written then is the run's
   * still, and takes that field once the target does. Absent when none was.
   */
  relationsGivenShort?: readonly ForgeRelationWrites[];
  /** When the target dated the first write of the line: what Salesforce wrote with it is no older. */
  wroteFrom?: string;
}

/** What is read of a run of the history. */
export type RunInItsLine = Pick<
  ForgeExecutionResult,
  | 'idRemapTable'
  | 'idRemapExisting'
  | 'idRemapCreated'
  | 'unattributed'
  | 'status'
  | 'cancelled'
  | 'interrupted'
  | 'resumed'
  | 'errors'
  | 'lookupsLeftEmptyByFilter'
  | 'mayHaveBeenWritten'
  | 'directRelations'
  | 'writtenBetween'
>;

/**
 * The runs `run` was built on, as the history keeps them: itself, the run it
 * retried or resumed, and so on back. Ends on `undefined` when the history no
 * longer holds the run the last one names.
 */
export function lineOfRuns<Run extends Pick<ForgeExecutionResult, 'forgeId' | 'retryOf'>>(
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
export function removedInItsLine<
  Run extends Pick<ForgeExecutionResult, 'forgeId' | 'retryOf' | 'undo'>,
>(entry: Run, history: readonly Run[]): Run | undefined {
  return lineOfRuns(entry, history).find((run) => run?.undo !== undefined);
}

/** Whether a run went through its second pass, and every lookup it owed was taken. */
function filledInItsLookups(run: RunInItsLine): boolean {
  return (
    run.cancelled !== true &&
    run.interrupted !== true &&
    run.status !== 'failure' &&
    (run.lookupsLeftEmptyByFilter ?? []).length === 0 &&
    // A row found in the target since went through no second pass.
    run.mayHaveBeenWritten === undefined &&
    !(run.errors ?? []).some(
      (error) => error.objectApiName === '__pass2__' && error.failedCount > 0,
    )
  );
}

/**
 * What a retry is to know of the runs it is built on.
 *
 * A retry lists the records of the run before it among those the target
 * already held, so only the whole line tells a record one of them wrote from
 * one none did. A record no run of the line is known to have written — the
 * run that may have is gone from the history, or its ids are — is taken for
 * one the target held: left as it is, rather than written over.
 *
 * @param line - The run retried, the run it retried or resumed, and so on
 *   back; `undefined` where a run or its ids are gone.
 */
export function whatTheLineLeft(line: ReadonlyArray<RunInItsLine | undefined>): RunRetried {
  const written = new Set<string>();
  let lookupsFilledIn = true;
  /** Whether the run read next was taken up by the one read last, which settles what it owed. */
  let takenUp = false;
  for (const run of line) {
    if (!run) {
      lookupsFilledIn = false;
      takenUp = false;
      continue;
    }
    const existing = new Set(run.idRemapExisting ?? []);
    for (const sourceId of Object.keys(run.idRemapTable ?? {})) {
      if (!existing.has(sourceId)) written.add(sourceId);
    }
    if (!takenUp && !filledInItsLookups(run)) lookupsFilledIn = false;
    takenUp = run.resumed === true;
  }
  const created = line.flatMap((run) => (run ? forgeRunCreatedRecords(run) : []));
  const givenShort = line.flatMap((run) => run?.directRelations?.givenShort ?? []);
  const linkedOnly = Object.keys(line[0]?.idRemapTable ?? {}).filter((id) => !written.has(id));
  const [wroteFrom] = line
    .flatMap((run) => (run?.writtenBetween ? [run.writtenBetween.first] : []))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    ...(linkedOnly.length > 0 ? { linkedOnly } : {}),
    lookupsFilledIn,
    ...(linkedOnly.length > 0 && line.includes(undefined) ? { lineCut: true as const } : {}),
    ...(created.length > 0 ? { created } : {}),
    ...(givenShort.length > 0 ? { relationsGivenShort: givenShort } : {}),
    ...(wroteFrom !== undefined ? { wroteFrom } : {}),
  };
}

/** Reads the ids of a run the history holds, from its journal when they stayed there. */
type IdsOf<Run> = (run: Run) => Promise<{ entry: RunInItsLine } | { gone: string }>;

/** {@link whatTheLineLeft} of a line whose runs keep some of their ids in their journals. */
export async function leftByTheLine<Run>(
  line: ReadonlyArray<Run | undefined>,
  idsOf: IdsOf<Run>,
): Promise<RunRetried> {
  const read: Array<RunInItsLine | undefined> = [];
  for (const run of line) {
    const ids = run && (await idsOf(run));
    read.push(ids && 'entry' in ids ? ids.entry : undefined);
  }
  return whatTheLineLeft(read);
}

/**
 * The same for a run taken up where it stopped, when it was a retry: its
 * journal keeps the ids it was handed, not which of them the runs before it
 * only linked to. Undefined for a run that retried none.
 */
export async function leftBeforeTheRetry<
  Run extends Pick<ForgeExecutionResult, 'forgeId' | 'retryOf' | 'resumed'>,
>(forgeId: string, history: readonly Run[], idsOf: IdsOf<Run>): Promise<RunRetried | undefined> {
  const line = lineOfRuns(
    history.find((run) => run.forgeId === forgeId),
    history,
  );
  const retry = line.findIndex((run) => run?.retryOf !== undefined && run.resumed !== true);
  return retry < 0 ? undefined : leftByTheLine(line.slice(retry + 1), idsOf);
}
