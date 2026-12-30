/**
 * What a run that left records out says last, on stderr, with `--json` or
 * without: how many, of which objects, why, and the code it ends on.
 *
 * A run the target refused part of exits 0 unless `--fail-on-partial`, and
 * under `--json` its summary alone said so: on a real org a sync lost the
 * products of an order, exited 0, and said nothing on stderr. A job that
 * kept both streams apart, and whoever read its log, took it for done.
 */

import { countsOf, type DryRunObjectCount } from './dryRunVerdict.js';
import { FAILED_EXIT, PARTIAL_EXIT, type RunStatus } from './exitCodes.js';
import { relayedBy } from './relayWords.js';
import { saidLine } from './saidLine.js';

/** What a command knows of the records its run left out, of one object. */
export interface LeftOutOfTheRun extends DryRunObjectCount {
  /** The lines the command says of them, as its summary words them; none, and it said no reason. */
  lines: readonly string[];
  /** Whether one of those lines names records lost for good: said whatever the object's rank. */
  lostForGood?: true;
}

/** How a run that wrote ended. */
export interface RunEnd {
  status: RunStatus;
  /** The code it ends on (`runExitCode`). */
  exit: number;
  /** Per object, how many of its records the target refused or the run held back. */
  leftOut: readonly LeftOutOfTheRun[];
}

/**
 * The objects whose lines are said, with those of the others that lost records
 * for good; the rest are named in the counts and in the summary.
 */
const OBJECTS_SAID = 10;

/** What is counted per object, an object said several times — refused, and brought along — once. */
function countedOnce(leftOut: readonly LeftOutOfTheRun[]): DryRunObjectCount[] {
  const counts = new Map<string, number>();
  for (const { objectApiName, count } of leftOut) {
    counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + count);
  }
  return [...counts].map(([objectApiName, count]) => ({ objectApiName, count }));
}

/** What the code a run ends on means, and what makes a partial one stop a job. */
function exitWords(exit: number): string {
  if (exit === FAILED_EXIT) return 'Exit 1: the run ended in failure.';
  if (exit === PARTIAL_EXIT) return 'Exit 3: the run did part of its work.';
  return 'Exit 0: the run did part of its work. --fail-on-partial makes it exit 3.';
}

/** The lines a partial or a failed run ends on; none for one that did all of its work. */
export function partialRunLines({ status, exit, leftOut }: RunEnd): string[] {
  if (status === 'success') return [];
  const counted = countsOf(countedOnce(leftOut));
  const said = leftOut.filter(({ lines }) => lines.length > 0);
  const shown = said.filter(({ lostForGood }, at) => at < OBJECTS_SAID || lostForGood === true);
  const more = said.length - shown.length;
  return [
    '',
    `${status === 'partial' ? 'Partial run' : 'Failed run'}: ` +
      // A lookup left empty, a read cut short: something is missing, and no record refused.
      (counted !== undefined
        ? `${counted} refused or held back`
        : `no record refused, ${said.length > 0 ? 'and something is missing' : 'and its summary says what is missing'}`) +
      (said.length > 0 ? ':' : '.'),
    ...shown.flatMap(({ lines }) => lines),
    ...(more > 0 ? [`  and ${more} more object(s), which its summary names`] : []),
    exitWords(exit),
  ];
}

/**
 * Say how a run ended when it left records out, last on stderr: unless
 * another command relays this script's lines, whose reader is told by it, and
 * types no flag of this one.
 *
 * @returns Whether it said anything.
 */
export function sayPartialRun(end: RunEnd): boolean {
  if (relayedBy() !== undefined) return false;
  const lines = partialRunLines(end);
  for (const line of lines) process.stderr.write(`${saidLine(line)}\n`);
  return lines.length > 0;
}
