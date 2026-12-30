/**
 * What `sandforge seed` says last of a seed stopped before its end, by a
 * signal, by its own file or by an error: the records it still had to write,
 * object by object, what deletes those it wrote, and that the same seed made
 * again takes nothing up. It draws every record anew: beside the accounts of
 * the first, a second lot of them.
 */

import {
  seedObjectRecords,
  type SeedObjectConfig,
  type SeedObjectRecords,
} from '@sandforge/shared';
import { typedWord } from './invocation.js';
import { mayHoldWords, type UnansweredRows } from './unansweredRows.js';

/** What a stopped seed never sent, by object: `notSent` of its result. */
export type SeedLeft = readonly SeedObjectRecords[];

/**
 * What a seed an error ended, which has no result to give, did not write of
 * `objects`: what is left of each once the records it created, and those no
 * answer came for, which the org may hold, are taken off. Those the org
 * refused are among them: the error took their count with it.
 */
export function leftOfCreated(
  objects: ReadonlyArray<Pick<SeedObjectConfig, 'objectApiName' | 'recordCount'>>,
  created: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
  unanswered: readonly UnansweredRows[] = [],
): SeedLeft {
  const sent = new Map(created.map(({ objectApiName, ids }) => [objectApiName, ids.length]));
  for (const { objectApiName, rows } of unanswered) {
    sent.set(objectApiName, (sent.get(objectApiName) ?? 0) + rows);
  }
  return seedObjectRecords(objects)
    .map(({ objectApiName, recordCount }) => ({
      objectApiName,
      recordCount: recordCount - (sent.get(objectApiName) ?? 0),
    }))
    .filter(({ recordCount }) => recordCount > 0);
}

/** `left` in a line: "40 Contact, 12 Case". */
const countsOf = (left: SeedLeft): string =>
  left.map(({ objectApiName, recordCount }) => `${recordCount} ${objectApiName}`).join(', ');

/** What the same seed made again does, once this one wrote, or may have. */
const madeAgain = (first: string): string =>
  `the same seed made again takes nothing up: it writes every record anew, so ${first}`;

/**
 * What a seed Ctrl-C stopped says last.
 *
 * @param run.runFile - The run's file, when it keeps what the run created.
 * @param run.created - The records it created.
 * @param run.left - What it still had to write.
 * @param run.unanswered - The records it sent that no answer came for.
 */
export function seedInterruptedLine(run: {
  runFile?: string | undefined;
  created: number;
  left: SeedLeft;
  unanswered?: readonly UnansweredRows[];
}): string {
  const { runFile, created, left, unanswered = [] } = run;
  const head =
    'interrupted: the seed stopped before it was through' +
    (left.length > 0 ? `, with ${countsOf(left)} still to write` : '');
  const mayHold =
    unanswered.length > 0 ? mayHoldWords(unanswered, 'the org', runFile, created > 0) : undefined;
  if (created === 0) {
    return mayHold === undefined
      ? `${head}; it created nothing, and the same seed made again writes all`
      : `${head}; ${mayHold}; ${madeAgain('settle that first')}`;
  }
  const deletes =
    runFile !== undefined
      ? `${runFile} keeps what it wrote, and --remove ${typedWord(runFile)} deletes it`
      : 'the summary above says what it wrote, and --remove deletes it, given that summary saved ' +
        'to a file (--json)';
  return mayHold === undefined
    ? `${head}; ${deletes}; ${madeAgain('delete these first')}`
    : `${head}; ${deletes}; ${mayHold}; ${madeAgain('delete these and settle that first')}`;
}

/**
 * The same of a seed its own file or an error stopped, said under the line
 * that says so and what deletes what it wrote; nothing of one that had
 * nothing left, and an answer for each record it sent.
 */
export function seedLeftLines(
  left: SeedLeft,
  sent: { unanswered?: readonly UnansweredRows[]; runFile?: string | undefined } = {},
): string[] {
  const { unanswered = [], runFile } = sent;
  const open = unanswered.length > 0;
  const first = open ? 'delete these and settle that first' : 'delete these first';
  return [
    ...(open ? [mayHoldWords(unanswered, 'the org', runFile, true)] : []),
    ...(left.length > 0 ? [`not written, or refused: ${countsOf(left)}; ${madeAgain(first)}`] : []),
  ];
}
