/**
 * Whether a run wrote to its target: one record it created, one an upsert
 * wrote over, or one of a call whose answer was lost, which the target may
 * hold. A checkpoint taken before a run that wrote none is deleted again:
 * there is nothing for it to take back.
 */

import type { ForgeExecutionResult } from '@sandforge/shared';
import type { ExecutionSummary } from './ForgeExecutor.js';

/** Of a run's summary, as the executor gives it or keeps it of a run that stopped. */
export function wroteSome(
  run: Pick<ExecutionSummary, 'successCount' | 'updatedCount' | 'mayHaveBeenWritten'>,
): boolean {
  return run.successCount + run.updatedCount > 0 || mayHaveWritten(run);
}

/** Of a run's result, as the panel shows it and keeps it. */
export function resultWroteSome(
  run: Pick<
    ForgeExecutionResult,
    'createdCount' | 'idRemapCount' | 'linkedExistingCount' | 'updatedCount' | 'mayHaveBeenWritten'
  >,
): boolean {
  const created = run.createdCount ?? run.idRemapCount - (run.linkedExistingCount ?? 0);
  return created + (run.updatedCount ?? 0) > 0 || mayHaveWritten(run);
}

/** Whether a call of the run lost its answer once it was out: the target may hold its records. */
export function mayHaveWritten(run: Pick<ExecutionSummary, 'mayHaveBeenWritten'>): boolean {
  return (run.mayHaveBeenWritten ?? []).length > 0;
}
