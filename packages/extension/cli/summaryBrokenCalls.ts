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
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  nodeSyncRunCreations,
  readRunFile,
  type SyncRunCreations,
  type SyncRunKept,
} from '../src/modules/sync/SyncRunCreations.js';

/** The earlier, or the later, of two dates; the one there when the other is not. */
function dateOf(a: string | undefined, b: string | undefined, later: boolean): string | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return Date.parse(a) > Date.parse(b) === later ? a : b;
}

/**
 * `run`, built from its summary, with the calls that broke once out its file
 * names, and dated by the file's writes too: such a call may have written
 * past the last record the summary names. The file's store comes with them,
 * which settles a call (`SyncRunCreations.settleInFlight`).
 *
 * @param file - The run's file, as the summary names it.
 */
export function withBrokenCallsOfRunFile(
  run: SyncRunKept,
  file: string | undefined,
): { run: SyncRunKept; callStore?: Pick<SyncRunCreations, 'settleInFlight'> } {
  if (file === undefined || !existsSync(file)) return { run };
  let read: ReturnType<typeof readRunFile>;
  try {
    read = readRunFile(readFileSync(file, 'utf8'));
  } catch {
    return { run };
  }
  if (!read || read.runId !== run.runId || (read.brokenCalls ?? []).length === 0) return { run };
  const store = nodeSyncRunCreations(dirname(resolve(file)), '');
  if (store.pathOf(run.runId) !== resolve(file)) return { run };
  const firstWrittenAt = dateOf(run.firstWrittenAt, read.firstWrittenAt, false);
  const lastWriteAt = dateOf(run.lastWriteAt, read.lastWriteAt, true);
  return {
    run: {
      ...run,
      brokenCalls: read.brokenCalls,
      ...(firstWrittenAt !== undefined ? { firstWrittenAt } : {}),
      ...(lastWriteAt !== undefined ? { lastWriteAt } : {}),
    },
    callStore: store,
  };
}
