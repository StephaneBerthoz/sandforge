/**
 * The REST calls that broke once out (`SyncRunKept.brokenCalls`) of a run of
 * `sandforge seed` or `sandforge sync` taken back from its summary, read from
 * the run's file the summary names (`runFile`), as the user the run wrote as
 * is read there (`runUserOfRunFile`).
 *
 * The summary names no call: a run that ended with a call that broke was
 * taken back from it on 0, `success`, nothing said, while the same removal
 * from the run's file ended on 3 and named the call. Read from the file, the
 * calls are named and keep the removal at 3 (LD2), and the file's store
 * settles each once a sweep, or its listing, finds nothing of it left
 * (`callAfterSweep`). Only of the file of that same run, under its own name;
 * of any other file, or one that cannot be read, nothing.
 *
 * With them, how far the org's clock stood from this machine's as the run
 * wrote (`SyncRunKept.clock`), which the summary does not say either, the
 * updates and the deletes no line answers, whose records the org may have
 * dated after the run ended, and the prints of the rows of those calls, kept
 * beside the file, which tell their records (`callPrints`).
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { CALL_PRINTS, readCallPrints, type CallPrints } from '../src/core/common/callPrints.js';
import {
  nodeSyncRunCreations,
  readRunFile,
  type SyncRunCreations,
  type SyncRunKept,
} from '../src/modules/sync/SyncRunCreations.js';

/** What the file of a run says of its writes that its summary does not, whether a call broke or not. */
function saidByTheFile({
  clock,
  deletesOpen,
  overwritesOpen,
  updatesOpen,
}: SyncRunKept): Partial<SyncRunKept> {
  return {
    ...(clock ? { clock } : {}),
    ...(deletesOpen ? { deletesOpen } : {}),
    ...(overwritesOpen ? { overwritesOpen } : {}),
    ...(updatesOpen ? { updatesOpen } : {}),
  };
}

/** The earlier, or the later, of two dates; the one there when the other is not. */
function dateOf(a: string | undefined, b: string | undefined, later: boolean): string | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return Date.parse(a) > Date.parse(b) === later ? a : b;
}

/** The prints of the rows of a run's calls, kept beside its file; none when there is none. */
function printsKeptIn(file: string): CallPrints[] {
  try {
    return readCallPrints(readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

/**
 * `run`, built from its summary, with the calls that broke once out its file
 * names, and dated by the file's writes too: such a call may have written
 * past the last record the summary names. The file's store comes with them,
 * which settles a call (`SyncRunCreations.settleInFlight`). And with the
 * readings of the org's clock its file keeps and the updates and the deletes
 * it had no answer of, whether an insert broke or not.
 *
 * @param file - The run's file, as the summary names it.
 */
export function withBrokenCallsOfRunFile(
  summary: SyncRunKept,
  file: string | undefined,
): {
  run: SyncRunKept;
  callStore?: Pick<SyncRunCreations, 'settleInFlight' | 'keepUpsertLookedFor'>;
} {
  if (file === undefined || !existsSync(file)) return { run: summary };
  let read: ReturnType<typeof readRunFile>;
  try {
    read = readRunFile(readFileSync(file, 'utf8'));
  } catch {
    return { run: summary };
  }
  if (!read || read.runId !== summary.runId) return { run: summary };
  const run: SyncRunKept = { ...summary, ...saidByTheFile(read) };
  const { brokenCalls = [], upsertsNamed = [] } = read;
  if (brokenCalls.length + upsertsNamed.length === 0) return { run };
  const store = nodeSyncRunCreations(dirname(resolve(file)), '');
  if (store.pathOf(run.runId) !== resolve(file)) return { run };
  const firstWrittenAt = dateOf(run.firstWrittenAt, read.firstWrittenAt, false);
  const lastWriteAt = dateOf(run.lastWriteAt, read.lastWriteAt, true);
  const prints = printsKeptIn(store.printsPathOf(run.runId));
  return {
    run: {
      ...run,
      ...(brokenCalls.length > 0 ? { brokenCalls } : {}),
      ...(upsertsNamed.length > 0 ? { upsertsNamed } : {}),
      ...(firstWrittenAt !== undefined ? { firstWrittenAt } : {}),
      ...(lastWriteAt !== undefined ? { lastWriteAt } : {}),
      ...(prints.length > 0 ? { [CALL_PRINTS]: prints } : {}),
    },
    callStore: store,
  };
}
