/**
 * The records a stopped run of `sandforge seed` or `sandforge sync` sent that
 * no answer came for, as its last lines say them: those of a call that broke
 * once it was out, or of a Bulk API job not read back. The org may hold them
 * under ids no file names. A seed stopped as its first call broke said that it
 * had created nothing, and a Sync that running it again copied nothing twice.
 */

import type { UnansweredRows } from '../src/modules/forge/handWorkOfCalls.js';
import { unansweredRowsOf } from '../src/modules/sync/inFlightCall.js';
import type { SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import { typedWord } from './invocation.js';

export type { UnansweredRows };

/** The rows of `run` no answer came for, each object once; none of a run not kept. */
export function rowsUnansweredOf(
  run: Parameters<typeof unansweredRowsOf>[0] | undefined,
): UnansweredRows[] {
  const byObject = new Map<string, number>();
  for (const { objectApiName, rows } of unansweredRowsOf(run ?? {})) {
    byObject.set(objectApiName, (byObject.get(objectApiName) ?? 0) + rows);
  }
  return [...byObject].map(([objectApiName, rows]) => ({ objectApiName, rows }));
}

/** What a command keeps its runs in, a file each; absent of one that keeps none. */
type RunsKept = { get(runId: string): Promise<SyncRunKept | undefined> } | undefined;

/** The run as its file keeps it; undefined when it has none, or it cannot be read. */
export async function keptRunIn(runs: RunsKept, runId: string): Promise<SyncRunKept | undefined> {
  return runs?.get(runId).catch(() => undefined);
}

/** {@link rowsUnansweredOf} the run {@link keptRunIn} reads. */
export async function rowsUnansweredIn(runs: RunsKept, runId: string): Promise<UnansweredRows[]> {
  return rowsUnansweredOf(await keptRunIn(runs, runId));
}

/**
 * What a line says of them, and what settles them: the removal of the run,
 * its sweep given, looks for them in the window of the call.
 *
 * @param org - The org, as the line names it: `the org`, or its alias.
 * @param runFile - The run's file, which names the call: a run that sent one has it.
 * @param withTheRest - Whether that removal has records of the run to delete too.
 */
export function mayHoldWords(
  unanswered: readonly UnansweredRows[],
  org: string,
  runFile: string | undefined,
  withTheRest: boolean,
): string {
  const rows = unanswered.map((one) => `${one.rows} ${one.objectApiName}`).join(', ');
  const remove = `--remove ${runFile === undefined ? '<run file>' : typedWord(runFile)}`;
  return (
    `no answer came for ${rows} it sent, and ${org} may hold them: ${remove} --sweep-list ` +
    `lists them, deleting nothing, and ${remove} --sweep deletes them` +
    (withTheRest ? ' with the rest' : '')
  );
}
