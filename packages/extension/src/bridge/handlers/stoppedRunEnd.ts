/**
 * How a run that stopped before its end is listed: in Live Operations, among
 * the recent operations of Home and in the notification of a window with no
 * panel in view. A Seed, a CSV import and a clone from another org ended every
 * stopped run as cancelled, and one that stopped by itself, its own file
 * refusing a line, was listed as stopped by the person, with no word of why.
 */

import type { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import type { EndCount, LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { sendOperationCompleted, type HandlerDeps } from './HandlerTypes.js';

/** Where a run is listed while it goes: each absent where the host has none. */
export interface RunLists {
  registry?: Pick<BackgroundOperationRegistry, 'abort' | 'stoppedItself'>;
  liveTracker?: Pick<LiveOperationTracker, 'cancel' | 'partial' | 'fail'>;
}

/** A run that stopped before its end. */
export interface StoppedRun {
  /** Why it stopped by itself, in a sentence; undefined when the person cancelled it. */
  why: string | undefined;
  /** Whether it wrote anything before it stopped, or may have: see {@link endedByItsFile}. */
  wrote: boolean;
  /** What it wrote, counted, as the completion of a run that reached its end says it. */
  counts?: Record<string, number>;
  /** The records it went through, for its entry in Live Operations to say. */
  wentThrough?: EndCount;
}

/**
 * Why a run its own file stopped did, then what gives the file its place back,
 * which the disk's words do not say.
 */
export function withTheWayOut(why: string): string {
  return (
    `${why} Free some disk space, or restore the right to write in SandForge's storage ` +
    'folder, before you run it again.'
  );
}

/**
 * How a run its own file stopped ended: partial once it wrote, or sent a call
 * whose answer never came back, whose records the org may hold; failed
 * otherwise, as the command lines say theirs (`runFileStopOf`). Read once, as
 * the run ends, for its page, its history, the audit trail and the lists of
 * runs to say the same: an object with no result left a run that wrote
 * nothing partial in some of them.
 *
 * @param wrote - Whether the org took anything of it.
 * @param callBroke - Whether a call of it broke once it was out.
 */
export function endedByItsFile(wrote: boolean, callBroke = false): 'partial' | 'failure' {
  return wrote || callBroke ? 'partial' : 'failure';
}

/**
 * End a run that stopped short wherever it is listed: cancelled when the
 * person asked for it, and when nobody did, partial with why and what to do
 * ({@link withTheWayOut}), or failed when it had written nothing.
 *
 * @returns How it was ended. A run ended `failure` settles its own promise as
 *   a failed run's.
 */
export function endStoppedRun(
  deps: Pick<HandlerDeps, 'broker' | 'nextId'>,
  { registry, liveTracker }: RunLists,
  operationId: string,
  { why, wrote, counts = {}, wentThrough }: StoppedRun,
): 'cancelled' | 'partial' | 'failure' {
  if (why === undefined) {
    // Aborted in the registry already when the cancel came through it.
    registry?.abort(operationId);
    sendOperationCompleted(deps, operationId, { aborted: true, ...counts });
    liveTracker?.cancel(operationId, wentThrough);
    return 'cancelled';
  }
  const status = wrote ? 'partial' : 'failure';
  const said = withTheWayOut(why);
  registry?.stoppedItself(operationId, said);
  sendOperationCompleted(deps, operationId, { status, ...counts });
  if (wrote) liveTracker?.partial(operationId, said, wentThrough);
  else liveTracker?.fail(operationId, said, wentThrough);
  return status;
}
