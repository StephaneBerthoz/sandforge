/**
 * What a reload's purge counts of the records the target no longer holds: the
 * ones it deleted, and the ones already gone before it deleted anything.
 *
 * Both answer a delete with ENTITY_IS_DELETED, or are found gone once the
 * purge is through: a child its parent took along a step earlier, and a
 * record someone deleted days before. Counted together, a purge said "3
 * deleted" of two records left and one emptied from the recycle bin since.
 * What the session read before the purge tells them apart.
 */

import type { OperationOutcome } from '../sync/DataSync.js';
import type { PurgeReport } from './loadTypes.js';

/** What the session read of the records to purge, before the purge deleted anything. */
export interface ReadBeforePurge {
  /** Keys of the records it read there. */
  inSight: Set<string>;
  /** Objects whose records could not be read: none of theirs is said gone. */
  unread: Set<string>;
}

/** The object's count, one record more. */
function oneMore(counts: Record<string, number>, objectApiName: string): void {
  counts[objectApiName] = (counts[objectApiName] ?? 0) + 1;
}

/**
 * Count a record the target answered it deleted, or no longer held.
 *
 * @param key - The record's key, as `before` holds it.
 */
export function countPurged(
  purge: Pick<PurgeReport, 'deleted' | 'alreadyGone'>,
  objectApiName: string,
  key: string,
  outcome: Pick<OperationOutcome, 'success'>,
  before: ReadBeforePurge,
): void {
  if (outcome.success || before.inSight.has(key) || before.unread.has(objectApiName)) {
    oneMore(purge.deleted, objectApiName);
    return;
  }
  purge.alreadyGone ??= {};
  oneMore(purge.alreadyGone, objectApiName);
}

/** The end of a purge's line, for the records already gone before it: '' when none was. */
export function alreadyGoneNote(purge: Pick<PurgeReport, 'alreadyGone'>): string {
  const gone = Object.values(purge.alreadyGone ?? {}).reduce((sum, n) => sum + n, 0);
  return gone > 0 ? `, ${gone} already gone` : '';
}
