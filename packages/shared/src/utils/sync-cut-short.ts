import type { SyncExecutionResult } from '../types/sync.types.js';

/** What says how a Sync run ended, and what it had written by then. */
type SyncEnd = Pick<
  SyncExecutionResult,
  | 'status'
  | 'error'
  | 'cancelled'
  | 'stoppedByFile'
  | 'mayHaveWritten'
  | 'totalSuccess'
  | 'objectResults'
>;

/**
 * Whether a Sync run stopped before its end though nobody cancelled it: its
 * own file took no more lines, or an error ended it once it had written — a
 * session that expired, an org out of reach. Said by its counts alone, or by
 * a record refused before that, it read as one that had gone through.
 */
export function syncCutShort(result: SyncEnd): boolean {
  if (result.cancelled === true) return false;
  if (result.stoppedByFile === true) return true;
  const wrote =
    result.totalSuccess > 0 ||
    result.mayHaveWritten === true ||
    result.objectResults.some(
      (object) => (object.delta?.deleted ?? 0) > 0 || (object.lookupsFromEarlierRuns?.set ?? 0) > 0,
    );
  return result.status === 'failure' && result.error !== undefined && wrote;
}
