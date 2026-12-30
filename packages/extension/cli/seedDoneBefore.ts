/**
 * What the command says of a seed an error ended once it had written: the
 * records it created, object by object, and what deletes them, on stderr and,
 * under `--json`, in the answer of its failure, under the keys of its summary.
 */

import type { SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import { typedWord } from './invocation.js';
import { noteDoneBefore } from './jsonFailure.js';

/** What the answer says of the run beside the records it created, as its summary would. */
interface RunOf {
  target: string;
  /** The org written to, by its own id, which a removal goes to and no other. */
  targetOrgId?: string | undefined;
  /** What its draws were seeded with. */
  seed: number;
  startedAt: string;
  finishedAt: string;
  /** Its file, which --remove takes it back from too. */
  runFile: string;
  /** Of what it created, the records someone changed as it wrote: --remove keeps them. */
  changedAsItWrote?: readonly string[];
}

/**
 * The lines of a seed an error ended, `runId` its operation and `created` what
 * its file keeps of it, noted for the answer of its failure. What the org
 * refused of it is in the lines it said as it went: its file keeps the records
 * created alone.
 */
export function seedStoppedLines(
  runId: string,
  run: RunOf,
  created: SyncRunKept['created'],
): string[] {
  const { targetOrgId, ...asked } = run;
  noteDoneBefore({
    ...asked,
    ...(targetOrgId !== undefined ? { targetOrgId } : {}),
    dryRun: false,
    result: {
      operationId: runId,
      status: 'failure',
      objectResults: created.map(({ objectApiName, ids }) => ({
        objectApiName,
        recordsCreated: ids.length,
        createdIds: ids,
      })),
      totalRecordsCreated: created.reduce((sum, { ids }) => sum + ids.length, 0),
    },
  });
  return [
    ...created.map(({ objectApiName, ids }) => `  ${objectApiName}: ${ids.length} created`),
    `the seed stopped on an error; what it created is kept in ${run.runFile}, and ` +
      `--remove ${typedWord(run.runFile)} deletes it`,
  ];
}
