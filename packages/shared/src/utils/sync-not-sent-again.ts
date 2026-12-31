/**
 * The records of a Sync the target refused as they were first sent, that the
 * run would have sent again without what was refused, and that its stop left
 * there: neither written nor refused for good.
 */

import type { SyncNotSentAgain, SyncObjectResult } from '../types/sync.types.js';

/**
 * Of an object's failures, those the target refused for good, or the run held
 * back: without the ones a stop left before they went again, whose way out is
 * the run made again and no change of a record.
 */
export function syncRefusedForGood(
  object: Pick<SyncObjectResult, 'failed'> & Partial<Pick<SyncObjectResult, 'notSentAgain'>>,
): number {
  return Math.max(0, object.failed - (object.notSentAgain?.records ?? 0));
}

/** The way out, as the line of the records ends: what the same run made again does. */
const RUN_AGAIN: Readonly<Record<NonNullable<SyncNotSentAgain['runAgain']>, string>> = {
  sets: ' Run it again: there is nothing to change first.',
  setsOnceSettled:
    ' Run it again once the call no answer came for is settled: until then it is refused.',
  copiesAgain:
    ' Run again, it would copy a second time what it created: delete that first, with --remove ' +
    "and this run's file, then run it again.",
};

/** What the command line and a pipeline say of them, under the counts of their object. */
export function syncNotSentAgainLine({ records, refusal, runAgain }: SyncNotSentAgain): string {
  return (
    `${records} record(s) not sent again: the target refused them as first sent (${refusal}), and ` +
    'the run was stopped before it sent them again without what was refused.' +
    (runAgain === undefined ? '' : RUN_AGAIN[runAgain])
  );
}
