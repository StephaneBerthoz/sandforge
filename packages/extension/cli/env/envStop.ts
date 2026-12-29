/**
 * What a stop signal cut of an apply, a destroy or a reset, and the exit code
 * the verb ends with.
 *
 * A signal heard was the verb's end, whatever was left of it: one that came
 * as the last resource was taken back ended a destroy that had taken every
 * record back on 143, `cancelled`, and a CI job ran again, or failed, for
 * work that was done. The signal's code is now that of a verb it left
 * something undone of: a resource it kept from its turn, a script it stopped,
 * a checkpoint not taken or not deleted. One that cut nothing is said, and
 * the verb ends as its work did.
 */

import { DONE_EXIT, PARTIAL_EXIT, UNSTABLE_EXIT } from '../exitCodes.js';
import { stopCutNothingLine, stopExitCode, type StopSignal } from '../stopSignals.js';

/** What a verb heard of a stop, and what the stop left undone. */
export interface VerbStop {
  /** The signal the verb heard, once one came. */
  by?: StopSignal | undefined;
  /** The code a script it runs ended with, stopped. */
  code?: number | undefined;
  /** Whether the signal left something of the verb undone, beside a script it stopped. */
  cut: boolean;
}

/** Whether a script that ended on `code` went through its work, whatever the org refused of it. */
export function wentThrough(code: number): boolean {
  return code === DONE_EXIT || code === PARTIAL_EXIT || code === UNSTABLE_EXIT;
}

/** Whether a stop left something of the verb undone. */
export function stopCut(stop: VerbStop): boolean {
  return stop.code !== undefined || (stop.by !== undefined && stop.cut);
}

/**
 * The exit code a verb ends with: the code of the signal it heard, or of the
 * script a signal of its own stopped, when that left something undone; else
 * `work`, what its work came to. A stop that cut nothing is said.
 *
 * @param what - The verb, as a line names it: `the apply`.
 */
export function verbExit(
  stop: VerbStop,
  work: number,
  what: string,
  say: (line: string) => void,
): number {
  if (stopCut(stop)) return stop.by !== undefined ? stopExitCode(stop.by) : (stop.code ?? work);
  if (stop.by !== undefined) say(stopCutNothingLine(what));
  return work;
}
