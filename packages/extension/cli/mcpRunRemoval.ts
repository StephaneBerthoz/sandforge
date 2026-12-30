import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  asMadeAgain,
  nodeSyncRunCreations,
  readRunFile,
  syncRemovalPlan,
  syncRestorePlan,
  syncUndeletePlan,
} from '../src/modules/sync/SyncRunCreations.js';
import {
  DELETES_ALONE,
  removalDoesWords,
  type RemovalWrites,
} from '../src/modules/forge/removalWrites.js';
import { runFileOf } from './runFileOf.js';

/**
 * What the server says of the run `run_remove` is asked to take back, before
 * any script runs: read from this machine alone, never from the org.
 */

/** Records a summary names per object, as this file counts them. */
const recordsSchema = z
  .array(z.object({ ids: z.array(z.unknown()) }))
  .optional()
  .catch(undefined);

/** Of the summary a Sync run printed, what its removal does. */
const summarySchema = z.object({
  created: z.object({
    runFile: z.string().min(1).max(4096).optional().catch(undefined),
    objects: recordsSchema,
    overwritten: recordsSchema,
    deleted: recordsSchema,
  }),
});

/** What the removal of the run of the file `file` writes, less what earlier removals of it did. */
async function writesOfRunFile(file: string): Promise<RemovalWrites | undefined> {
  const read = readRunFile(readFileSync(file, 'utf8'));
  if (!read) return undefined;
  const run =
    (await nodeSyncRunCreations(dirname(file), '').get(read.runId)) ?? asMadeAgain({ ...read });
  // A Bulk API job no line of the file answers may have created records too:
  // the removal reads it back first, and deletes them.
  return {
    bringsBack: syncUndeletePlan(run).length > 0,
    givesBack: syncRestorePlan(run).length > 0,
    deletes: syncRemovalPlan(run).length > 0 || (run.jobs ?? []).length > 0,
  };
}

/** What the removal of the Sync run `named` writes; nothing when no file here tells. */
async function writesOfSyncRun(
  named: string,
  journalDir: string,
): Promise<RemovalWrites | undefined> {
  try {
    const file = runFileOf(named, journalDir);
    if (file !== undefined) return await writesOfRunFile(file);
    const summary = summarySchema.safeParse(JSON.parse(readFileSync(named, 'utf8')));
    if (!summary.success) return undefined;
    const { runFile, objects, overwritten, deleted } = summary.data.created;
    const kept = runFile !== undefined ? runFileOf(runFile, journalDir) : undefined;
    const ofFile = kept !== undefined ? await writesOfRunFile(kept) : undefined;
    if (ofFile !== undefined) return ofFile;
    const some = (records: ReadonlyArray<{ ids: unknown[] }> = []): boolean =>
      records.some(({ ids }) => ids.length > 0);
    return { bringsBack: some(deleted), givesBack: some(overwritten), deletes: some(objects) };
  } catch {
    // Not read here: the script says why once it runs, confirmed.
    return undefined;
  }
}

/**
 * What `run_remove` does of the run `named`, as its refusal for want of
 * `confirm` says it: a Sync run may have created records, written over some,
 * or deleted some, and its removal deletes only what it created. Told by its
 * file here; unread, both are said. A seed and a clone only create.
 */
export async function removalSaidOf(
  { module, run }: { module: 'seed' | 'forge' | 'sync'; run: string },
  journalDir: string,
): Promise<string> {
  if (module !== 'sync') return removalDoesWords(DELETES_ALONE);
  return removalDoesWords(
    (await writesOfSyncRun(run, journalDir)) ?? { ...DELETES_ALONE, givesBack: true },
  );
}

/** The refusal of a removal of a run the server still runs. */
export function runUnderWayRefusal(
  run: { handle: string; meta: { tool: string } },
  named: string,
): { code: string; message: string } {
  return {
    code: 'RUN_UNDER_WAY',
    message:
      `run_remove: ${named} is the run "${run.handle}" of ${run.meta.tool}, which this server ` +
      'still runs: a removal now would delete under it what it goes on writing. run_stop with ' +
      `run "${run.handle}" stops it, and run_status says when it has ended; then run_remove ` +
      'deletes what it wrote. Refused: nothing was read or written.',
  };
}
