/**
 * How a run that stopped before its end is listed: in Live Operations, among
 * the recent operations of Home and in the notification of a window with no
 * panel in view. A Seed, a CSV import and a clone from another org ended every
 * stopped run as cancelled, and one that stopped by itself, its own file
 * refusing a line, was listed as stopped by the person, with no word of why.
 */

import type { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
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
  /** Whether it wrote anything before it stopped. */
  wrote: boolean;
  /** What it wrote, counted, as the completion of a run that reached its end says it. */
  counts?: Record<string, number>;
}

/**
 * End a run that stopped short wherever it is listed: cancelled when the
 * person asked for it, and when nobody did, partial with why, or failed when
 * it had written nothing.
 *
 * @returns How it was ended. A run ended `failure` settles its own promise as
 *   a failed run's.
 */
export function endStoppedRun(
  deps: Pick<HandlerDeps, 'broker' | 'nextId'>,
  { registry, liveTracker }: RunLists,
  operationId: string,
  { why, wrote, counts = {} }: StoppedRun,
): 'cancelled' | 'partial' | 'failure' {
  if (why === undefined) {
    // Aborted in the registry already when the cancel came through it.
    registry?.abort(operationId);
    sendOperationCompleted(deps, operationId, { aborted: true, ...counts });
    liveTracker?.cancel(operationId);
    return 'cancelled';
  }
  const status = wrote ? 'partial' : 'failure';
  registry?.stoppedItself(operationId, why);
  sendOperationCompleted(deps, operationId, { status, ...counts });
  if (wrote) liveTracker?.partial(operationId, why);
  else liveTracker?.fail(operationId, why);
  return status;
}
