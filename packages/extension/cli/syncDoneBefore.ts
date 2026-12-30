/**
 * What a run of `sandforge sync` created, wrote over and deleted, under the
 * `created` of its JSON: of a run that went to its end, in its summary; of
 * one an error ended once it had written, in the answer of its failure, with
 * its counts object by object, said on stderr too.
 *
 * A sync whose source stopped answering before its last object said that it
 * had stopped on an error and where what it had created was kept. How much
 * that was, `--json` nor the terminal said, where the panel's history had it.
 */

import type { RunCheckpointInfo, SyncExecutionResult } from '@sandforge/shared';
import type { syncMatchFieldsOf } from '../src/modules/sync/SyncRunCreations.js';
import { typedWord } from './invocation.js';
import { noteDoneBefore } from './jsonFailure.js';
import { objectCountsLine } from './syncObjectLines.js';
import type { memoryCreations } from './syncRecorders.js';

/** What a run kept in memory of what it wrote. */
type Kept = ReturnType<typeof memoryCreations>;

/** What `created` says beside the records: the run's file, and what each object matched on. */
interface CreatedOf {
  /** The run's file, once it holds a line: which --remove takes the run back from too. */
  runFile?: string | undefined;
  matchFields: ReturnType<typeof syncMatchFieldsOf>;
}

/** What the answer of a run an error ended says of it, as its summary would. */
interface RunOf {
  source: string;
  target: string;
  /** The org written to, by its own id, which a removal goes to and no other. */
  targetOrgId?: string;
  /** The saved configuration that ran. */
  configId?: string;
  startedAt: string;
  finishedAt: string;
  /** The checkpoint it took of what it writes before its first write. */
  checkpoint?: RunCheckpointInfo;
}

/** The `created` of a run's JSON, which `--remove` and `--verify` read. */
export function syncCreatedJson(kept: Kept, { runFile, matchFields }: CreatedOf): object {
  const lastWrittenAt = kept.lastWrittenAt();
  const firstWrittenAt = kept.firstWrittenAt();
  const lastWriteAt = kept.lastWriteAt();
  const pauses = kept.pauses();
  const overwritten = kept.overwritten();
  const deleted = kept.deletions();
  const lost = kept.broughtBackNoMore();
  const relationsKept = kept.keptRelations();
  return {
    runId: kept.runId,
    ...(lastWrittenAt ? { lastWrittenAt } : {}),
    // When it first and last wrote, by this machine's clock: where
    // the sweep of its removal starts and stops looking.
    ...(firstWrittenAt ? { firstWrittenAt } : {}),
    ...(lastWriteAt ? { lastWriteAt } : {}),
    // When it was not writing since its last creation: --remove keeps
    // what was changed then, and takes back what it wrote again.
    ...(pauses ? { pauses } : {}),
    ...(runFile !== undefined ? { runFile } : {}),
    // The key each object matched on, written as read: --verify
    // counts no address of it as one the run should have hidden.
    matchFields,
    objects: kept.created(),
    // What it wrote over, by id, and the backup its values went to.
    ...(overwritten.length > 0 ? { overwritten } : {}),
    // Of all of them, those someone changed as it wrote: --remove keeps them.
    ...kept.theirs(),
    // What it deleted as the source had, by id: what --remove brings
    // back from the recycle bin, and which of those it no longer can.
    ...(deleted.length > 0 ? { deleted } : {}),
    ...(lost.length > 0 ? { notComingBack: lost } : {}),
    // Of relations of contacts among them, those it can make again.
    ...(relationsKept ? { relationsKept } : {}),
    // Those someone changed before it wrote to them again: --remove keeps them too.
    ...kept.foundChanged(),
  };
}

/**
 * What the command says on stderr of a run an error ended, `result` what the
 * run had done by then: the counts of each object it had reached, then what
 * takes back what it wrote. Noted too for the answer of its failure under
 * `--json`. Nothing of a run whose file holds no line: it wrote nothing.
 */
export function syncStoppedLines(
  kept: Kept,
  run: RunOf & CreatedOf,
  result: SyncExecutionResult | undefined,
): string[] {
  const { runFile, matchFields, ...asked } = run;
  if (runFile === undefined) return [];
  noteDoneBefore({
    ...asked,
    dryRun: false,
    result: result ?? { status: 'failure', objectResults: [] },
    created: syncCreatedJson(kept, { runFile, matchFields }),
  });
  return [
    ...(result?.objectResults ?? []).map((entry) => `  ${objectCountsLine(entry)}`),
    `the run stopped on an error; what it created is kept in ${runFile}, and ` +
      `--remove ${typedWord(runFile)} deletes it, and gives back what it wrote over`,
  ];
}
