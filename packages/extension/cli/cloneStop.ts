/**
 * What a clone a stop came to says, and the code it ends on: Ctrl-C, or the
 * SIGTERM of a CI job cancelled or timed out.
 *
 * A stop that comes before the last write is through stops the clone, which
 * says what it created and how it is taken back. One that comes since has
 * nothing left to stop: ended on the signal's code, a clone that had written
 * every record read as one stopped part way, and a pipeline ran it again.
 */
import { finishedRunStatus, type ForgeRunStatus } from '../src/modules/forge/runResult.js';
import { interruptedLine } from './cloneTakeUp.js';
import {
  sayInterrupted,
  stopCutNothingLine,
  stopExitCode,
  workOverWords,
  type StopSignal,
} from './stopSignals.js';

/** Say that `signal` came, and what it does: stop the clone, or nothing once it is `over`. */
export function sayCloneStop(signal: StopSignal, over: boolean): void {
  sayInterrupted(
    over
      ? workOverWords('the clone')
      : 'the clone stops after the call under way, and says what it created',
    signal,
  );
}

/**
 * How a clone that did not go to its end ended, as Sync, Seed and Autopilot
 * say it of theirs: of one the user stopped, `failure` when it produced only
 * failures and `partial` otherwise, never `success`, since what came after the
 * stop was not written; of one an error stopped, `failure`. Its summary said
 * `interrupted: true` and no status, and a script that reads `result.status`
 * found none.
 */
export function statusOfACutClone(
  summary: Parameters<typeof finishedRunStatus>[0],
  byTheUser: boolean,
): ForgeRunStatus {
  if (!byTheUser) return 'failure';
  return finishedRunStatus(summary) === 'failure' ? 'failure' : 'partial';
}

/** A stop that came to a clone whose executor went through all the same. */
export interface StopOfAClone {
  /** The signal, when one came. */
  signal?: StopSignal;
  /** Whether it came once the last write was through. */
  afterwards: boolean;
  /** Whether the clone left something to a run that takes it up: orders still drafts. */
  leftSome: boolean;
  /** The file --summary wrote, when it was given. */
  summaryPath?: string;
  /** The run's journal, for a run that takes it up; none of a run nothing takes up. */
  journal?: string;
}

/**
 * The code of a clone whose executor went through, and what it says of the
 * stop that came to it, when one did: the signal's when the stop came as the
 * orders and the articles took their status back, and left some drafts; the
 * code of its work otherwise.
 *
 * @param code - The code of its work, as with no stop.
 * @param say - Says a line on stderr.
 */
export function codeOfAStoppedClone(
  { signal, afterwards, leftSome, summaryPath, journal }: StopOfAClone,
  code: number,
  say: (line: string) => void,
): number {
  if (signal === undefined) return code;
  if (!afterwards && leftSome) {
    say(interruptedLine(summaryPath, journal));
    return stopExitCode(signal);
  }
  say(stopCutNothingLine('the clone'));
  return code;
}
