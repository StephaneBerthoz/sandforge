import type { AuditObjectCounts } from '@sandforge/shared';
import type { EndCount, LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';

/**
 * A run's entry in the Monitor's Live Operations, from its start to its end.
 *
 * A run ends once: the first of `complete`, `partial`, `fail` and `cancel` says
 * how, and the others change nothing. A restore that stopped at an object it may not
 * write, then reached the `finally` that ends every restore, would otherwise
 * be listed failed and then completed; a cancelled masking run listed
 * cancelled, then failed on the error the cancel left behind it.
 */
export interface LiveRun {
  /** How far the run is: ignored once it ended. */
  progress(percentage: number, processed: number, total: number, step: string): void;
  complete(count?: EndCount): void;
  /** It ended with part of its work not done. */
  partial(count?: EndCount): void;
  fail(reason: string, count?: EndCount): void;
  cancel(count?: EndCount): void;
}

/**
 * The records a run went through, summed over what the audit trail keeps of
 * each of its objects: written or deleted, and refused.
 *
 * @param of - The records it had to go through, when it knows.
 */
export function wentThrough(objects: readonly AuditObjectCounts[], of?: number): EndCount {
  const records = objects.reduce(
    (sum, o) => sum + o.created + o.updated + (o.upserted ?? 0) + o.deleted + o.failed,
    0,
  );
  return of === undefined ? { records } : { records, of };
}

/**
 * List a run in Live Operations, where its Cancel reaches the controller the
 * run registered in the background registry under the same id.
 *
 * @param tracker - The tracker the Monitor lists runs from; none in a test or
 *   at the command line, where nothing is listed.
 * @param operationId - The run's id: its registry entry's, and its `operation:*` messages'.
 * @param module - The module the run belongs to, which names its badge.
 * @param description - What the run does, as the list shows it.
 * @param total - The records, or the objects, the run expects; 0 when unknown.
 */
export function listLive(
  tracker: LiveOperationTracker | undefined,
  operationId: string,
  module: string,
  description: string,
  total = 0,
): LiveRun {
  tracker?.register(operationId, module, description, total);
  let ended = false;
  const end = (how: () => void): void => {
    if (ended) return;
    ended = true;
    how();
  };
  return {
    progress: (percentage, processed, all, step) => {
      if (!ended) tracker?.updateProgress(operationId, percentage, processed, all, step);
    },
    complete: (count) => end(() => tracker?.complete(operationId, count)),
    partial: (count) => end(() => tracker?.partial(operationId, undefined, count)),
    fail: (reason, count) => end(() => tracker?.fail(operationId, reason, count)),
    cancel: (count) => end(() => tracker?.cancel(operationId, count)),
  };
}
