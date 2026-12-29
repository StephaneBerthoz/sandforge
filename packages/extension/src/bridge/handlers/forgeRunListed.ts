/**
 * How a Forge run that ended is listed in Live Operations: as it ended, with
 * the records it went through. The objects it had settled counted alone, one
 * a cancel stopped in the middle of the opportunities said the accounts and
 * the contacts, and none of the opportunities it had written.
 */

import type { ForgeExecutionResult } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { auditTalliesOf, forgeAuditObjects } from '../../modules/forge/forgeAudit.js';
import type { ExecutionSummary } from '../../modules/forge/ForgeExecutor.js';
import type { EndCount, LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { wentThrough } from './liveRun.js';

/** The records written or lost, and those linked to one the target held. */
function countOf(tallies: Parameters<typeof forgeAuditObjects>[0], linked = 0): EndCount {
  return { records: wentThrough(forgeAuditObjects(tallies)).records + linked };
}

/**
 * List a run the executor ended. A simulation wrote nothing, and a result that
 * says nothing per object counts none: both keep the count of their progress.
 */
export function listForgeRunEnded(
  tracker: LiveOperationTracker | undefined,
  operationId: string,
  result: ForgeExecutionResult,
  dryRun: boolean,
): void {
  const count =
    dryRun || result.idRemapByObject === undefined
      ? undefined
      : countOf(result, result.linkedExistingCount);
  if (result.status === 'failure') {
    tracker?.fail(operationId, 'Forge execution finished with a failure status.', count);
  } else if (result.status === 'partial') {
    tracker?.partial(operationId, undefined, count);
  } else {
    tracker?.complete(operationId, count);
  }
}

/**
 * List a run that threw: cancelled, or failed on `error`.
 *
 * @param partial - What it had done by then, when it says; nothing of a
 *   simulation, or of a run stopped before its first record.
 * @param resumeRun - The run of the history it can be taken up from, offered
 *   on its entry.
 */
export function listForgeRunStopped(
  tracker: LiveOperationTracker | undefined,
  operationId: string,
  stopped: { cancelled: boolean; error: unknown },
  partial: ExecutionSummary | undefined,
  resumeRun: string | undefined,
): void {
  const count = partial && countOf(auditTalliesOf(partial), partial.linkedCount);
  if (stopped.cancelled) tracker?.cancel(operationId, count);
  else tracker?.fail(operationId, extractErrorMessage(stopped.error), count);
  if (resumeRun !== undefined) tracker?.offerResume(operationId, resumeRun);
}
