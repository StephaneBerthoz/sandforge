/**
 * What `sandforge seed` says last of a seed stopped before its end, by a
 * signal, by its own file or by an error: the records it still had to write,
 * object by object, what deletes those it wrote, and that the same seed made
 * again takes nothing up. It draws every record anew: beside the accounts of
 * the first, a second lot of them.
 */

import { seedLeftToWrite, type SeedObjectRecords, type SeedObjectResult } from '@sandforge/shared';
import { typedWord } from './invocation.js';

/** What a stopped seed left: the line under `leftToWrite` of its JSON, too. */
export type SeedLeft = readonly SeedObjectRecords[];

/** What is left of `objects` once a run created `created` and stopped: what it was refused counts with it. */
export function leftOfCreated(
  objects: Parameters<typeof seedLeftToWrite>[0],
  created: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
): SeedLeft {
  return seedLeftToWrite(
    objects,
    created.map(
      ({
        objectApiName,
        ids,
      }): Pick<
        SeedObjectResult,
        'objectApiName' | 'recordsCreated' | 'recordsFailed' | 'errors'
      > => ({ objectApiName, recordsCreated: ids.length, recordsFailed: 0, errors: [] }),
    ),
  );
}

/** `left` in a line: "40 Contact, 12 Case". */
const countsOf = (left: SeedLeft): string =>
  left.map(({ objectApiName, recordCount }) => `${recordCount} ${objectApiName}`).join(', ');

/** What the same seed made again does, once this one wrote. */
const MADE_AGAIN =
  'the same seed made again takes nothing up: it writes every record anew, so delete these first';

/**
 * What a seed Ctrl-C stopped says last.
 *
 * @param run.runFile - The run's file, when it keeps what the run created.
 * @param run.created - The records it created.
 * @param run.left - What it still had to write.
 */
export function seedInterruptedLine(run: {
  runFile?: string | undefined;
  created: number;
  left: SeedLeft;
}): string {
  const { runFile, created, left } = run;
  const head =
    'interrupted: the seed stopped before it was through' +
    (left.length > 0 ? `, with ${countsOf(left)} still to write` : '');
  if (created === 0) return `${head}; it created nothing, and the same seed made again writes all`;
  const deletes =
    runFile !== undefined
      ? `${runFile} keeps what it wrote, and --remove ${typedWord(runFile)} deletes it`
      : 'the summary above says what it wrote, and --remove deletes it, given that summary saved ' +
        'to a file (--json)';
  return `${head}; ${deletes}; ${MADE_AGAIN}`;
}

/**
 * The same of a seed its own file or an error stopped, said under the line
 * that says so and what deletes what it wrote; nothing of one that had
 * nothing left.
 */
export function seedLeftLines(left: SeedLeft): string[] {
  return left.length > 0 ? [`not written, or refused: ${countsOf(left)}; ${MADE_AGAIN}`] : [];
}
