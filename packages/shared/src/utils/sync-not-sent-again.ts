/**
 * The records of a Sync the target refused as they were first sent, that the
 * run would have sent again without what was refused, and that its stop left
 * there: neither written nor refused for good, and written by the next run.
 */

import type { SyncNotSentAgain, SyncObjectResult } from '../types/sync.types.js';

/**
 * Of an object's failures, those the target refused for good, or the run held
 * back: without the ones a stop left before they went again, whose advice is
 * to run the configuration again and not to change a record.
 */
export function syncRefusedForGood(
  object: Pick<SyncObjectResult, 'failed'> & Partial<Pick<SyncObjectResult, 'notSentAgain'>>,
): number {
  return Math.max(0, object.failed - (object.notSentAgain?.records ?? 0));
}

/** What the command line and a pipeline say of them, under the counts of their object. */
export function syncNotSentAgainLine({ records, refusal }: SyncNotSentAgain): string {
  return (
    `${records} record(s) not sent again: the target refused them as first sent (${refusal}), and ` +
    'the run was stopped before it sent them again without what was refused. Run it again: ' +
    'nothing is to change first.'
  );
}
