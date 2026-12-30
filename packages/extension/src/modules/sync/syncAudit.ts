/**
 * What a Sync run's entry in the audit trail says of it, the same from the
 * panel (`SyncOpsHandler`) and from the command line (`sandforge sync`),
 * which recorded nothing.
 */

import type {
  AuditObjectCounts,
  AuditOutcome,
  SyncExecutionResult,
  SyncObjectResult,
} from '@sandforge/shared';

import { emptyCounts } from '../audit/auditTrail.js';

/**
 * What a sync did per object, for the audit trail. Each object runs one
 * operation, so its successes are created, updated or deleted — for an upsert,
 * created or updated as the org said for each record, and upserted when it
 * did not say.
 */
export function syncAuditObjects(results: readonly SyncObjectResult[]): AuditObjectCounts[] {
  return results.map((result) => {
    // The deletions a delta run carried for the source's are this object's
    // deletes, beside what its operation wrote.
    const counts = {
      ...emptyCounts(result.objectApiName),
      failed: result.failed + (result.delta?.deleteFailed ?? 0),
      deleted: result.delta?.deleted ?? 0,
      ...(result.notSent ? { notSent: result.notSent } : {}),
      // The fields an object matched on fields found its records by: the
      // records found are its updated, those found by none its created.
      ...(result.matchKey ? { matchedOn: [...result.matchKey.fields] } : {}),
    };
    switch (result.operation) {
      case 'insert':
        return { ...counts, created: result.success };
      case 'update':
        return { ...counts, updated: result.success };
      case 'delete':
        return { ...counts, deleted: result.success };
      case 'upsert': {
        // Created and updated as the org said for each record; a record it
        // said neither of is counted apart, not guessed into either.
        const split = result.upsertSplit ?? { created: 0, updated: 0 };
        const unsaid = result.success - split.created - split.updated;
        return {
          ...counts,
          created: split.created,
          updated: split.updated,
          ...(unsaid > 0 ? { upserted: unsaid } : {}),
        };
      }
    }
  });
}

/**
 * How a run ended, in the trail's words: as its status says, but cancelled
 * once a run the user stopped wrote a record, carried a deletion or had one
 * refused, and stopped when it had done none.
 *
 * @param objects - What it did per object ({@link syncAuditObjects}).
 */
export function syncAuditOutcome(
  result: Pick<SyncExecutionResult, 'status' | 'cancelled'>,
  objects: readonly AuditObjectCounts[],
): AuditOutcome {
  const touched = objects.some(
    (o) => o.created + o.updated + o.deleted + o.failed + (o.upserted ?? 0) > 0,
  );
  return result.cancelled === true ? (touched ? 'cancelled' : 'stopped') : result.status;
}
