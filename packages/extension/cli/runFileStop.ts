/**
 * A command line's run that its file stopped before a call: the disk refused
 * the line of the call (`RunFileLineError`), and the writer sent neither it
 * nor any after it, as after a cancel (`RUN_FILE_UNWRITTEN`).
 *
 * The run returns as a cancelled one: its orchestrator knows of no other
 * stop. Said so, a run nobody stopped read as cancelled, the reason in an
 * object's notes alone. Here it is said under its code: on its `refused (…)`
 * line, under `result.stopped` of `--json`, its status partial once it may
 * have written — it left rows unsent, and exits as a partial run does —, a
 * failure when nothing was written for certain, as a run of only failures
 * exits — or
 * refused, exit 1, its `--json` under `refused`, when it sent nothing that
 * could have written: no call answered, none that broke once out, no record
 * created, refused, deleted or written over. A run that sent a call whose
 * answer never came back is not refused: its result, which says the org may
 * hold those records (`MAY_HAVE_BEEN_WRITTEN`), is what its removal and its
 * user read; refused, it was thrown away with those words.
 */

import type { SeedExecutionResult } from '@sandforge/shared';
import { RUN_FILE_UNWRITTEN, runFileStoppedWords } from '../src/core/engine/callLines.js';
import type { SeedRunRecorder } from '../src/modules/seed/SeedRunCreations.js';

/** What a command says of such a stop: its code and why. */
export interface RunFileStopped {
  code: typeof RUN_FILE_UNWRITTEN;
  message: string;
}

/** A run its file stopped before a call, as the command says it. */
export interface RunFileStop<R> extends RunFileStopped {
  /**
   * The run's result, saying why it stopped (`stopped`), and no cancel it was
   * not: partial once it may have written, a failure when nothing was.
   */
  result: Omit<R, 'cancelled' | 'status'> & {
    status: 'partial' | 'failure';
    stopped: RunFileStopped;
  };
  /** Whether it sent nothing that could have written: refused, as a run its gate refused. */
  sentNothing: boolean;
}

/** What the run said of its file and its calls, as it returned. */
export interface RunFileState {
  /** Why the run's file could not take a line (`flush`), if it could not. */
  unkept: string | undefined;
  /** Whether a stop signal stopped it: a stop the person asked for. */
  interrupted: boolean;
  /** Whether the line of a call was refused, the call not sent (`callRefused`). */
  callRefused: boolean;
  /** Whether it sent nothing that could have written. */
  sentNothing: boolean;
  /**
   * Whether it may have written: a record written, or a call that broke once
   * out, whose records the org may hold. A run that wrote nothing for certain
   * is a failure, as a run of only failures is.
   */
  mayHaveWritten: boolean;
}

/**
 * Of a run that returned, the stop its file caused. Nothing for a run a
 * signal stopped, one whose refused line named no call — a line refused after
 * its last call stopped none —, or one whose file took every line.
 */
export function runFileStopOf<
  R extends { cancelled?: boolean; status: 'success' | 'partial' | 'failure' },
>(result: R, state: RunFileState): RunFileStop<R> | undefined {
  if (state.unkept === undefined || state.interrupted || !state.callRefused) return undefined;
  const stopped: RunFileStopped = {
    code: RUN_FILE_UNWRITTEN,
    message: runFileStoppedWords(state.unkept),
  };
  // No cancel stopped it: nobody asked for one. A seed's own word of its stop
  // (`stoppedByFile`), which the panel reads, is what `stopped` says here.
  const told: Omit<R, 'cancelled' | 'status'> & {
    cancelled?: boolean;
    stoppedByFile?: unknown;
    status: 'partial' | 'failure';
    stopped: RunFileStopped;
  } = { ...result, status: state.mayHaveWritten ? 'partial' : 'failure', stopped };
  delete told.cancelled;
  delete told.stoppedByFile;
  return { ...stopped, result: told, sentNothing: state.sentNothing };
}

/**
 * What a seed wrote, as it returned, for the stop its file caused: whether it
 * sent nothing that could have written — no record created, none refused,
 * none of a call that broke once out, which its result counts failed —, and
 * whether it may have written: a record created, or a call that broke once
 * out (`SeedRunRecorder.callBroke`).
 */
export function seedWrites(
  result: Pick<SeedExecutionResult, 'totalRecordsCreated' | 'totalRecordsFailed'>,
  kept: Pick<SeedRunRecorder, 'callBroke'> | undefined,
): Pick<RunFileState, 'sentNothing' | 'mayHaveWritten'> {
  return {
    sentNothing: result.totalRecordsCreated === 0 && result.totalRecordsFailed === 0,
    mayHaveWritten: result.totalRecordsCreated > 0 || kept?.callBroke?.() === true,
  };
}
