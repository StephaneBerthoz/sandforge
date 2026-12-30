/**
 * What `sandforge sync` prints of an object's records and refusals, in its
 * summary and in the last lines of a run that left records out.
 */

import { refusalAdviceLines, type SyncObjectResult } from '@sandforge/shared';
import { linkedOfTheResult } from '../src/modules/sync/directRelations.js';
import type { LeftOutOfTheRun } from './partialRun.js';
import { saysForGood } from './syncForGoodLines.js';
import { refusedObjectLines } from './syncRefusedObjects.js';

/** A line of an object's result on what its write held back. */
const SAID_ONCE = /^(PARENT_REFUSED|RECORD_TYPE_UNAVAILABLE|RECORD_TYPE_UNMAPPED|MATCH_KEY_EMPTY):/;

/**
 * The lines the command prints of an object's errors: its first three, and
 * each line on what the write held back or its removal cannot bring back,
 * wherever it comes — said once for every record it is about: an empty key is
 * refused row by row, in the same words for each.
 */
export function objectErrorLines(errors: readonly string[]): string[] {
  const unsaid = new Set(errors.filter((error) => SAID_ONCE.test(error)));
  const said = errors.filter((error) => !SAID_ONCE.test(error) || unsaid.delete(error));
  const lines = said.filter((error, at) => at < 3 || SAID_ONCE.test(error) || saysForGood(error));
  return [...lines, ...refusalAdviceLines(errors)];
}

/**
 * The line the command prints of an object's counts. The contact roles linked
 * to the ones the platform wrote with their opportunity, and the records the
 * target refused as a duplicate of one it holds and the run linked to it, are
 * counted linked, as the lines under it say them, not among the records
 * skipped: on a scratch org it read "0 processed, 0 succeeded, 0 failed, 1
 * skipped" over "1 record(s) linked to the contact role the platform wrote".
 * The result keeps them among its `skipped`. Those a stop kept from an object
 * are counted last, never sent.
 */
export function objectCountsLine(
  result: Pick<SyncObjectResult, 'objectApiName'> &
    Partial<
      Pick<
        SyncObjectResult,
        | 'processed'
        | 'success'
        | 'failed'
        | 'skipped'
        | 'notSent'
        | 'writtenByThePlatform'
        | 'directRelations'
        | 'linkedToExisting'
        | 'linkedToCreated'
      >
    >,
): string {
  const linked = linkedOfTheResult(result);
  const skipped = Math.max(0, (result.skipped ?? 0) - linked);
  return (
    `${result.objectApiName}: ${result.processed ?? 0} processed, ${result.success ?? 0} ` +
    `succeeded, ${result.failed ?? 0} failed, ${skipped} skipped` +
    (linked > 0 ? `, ${linked} linked` : '') +
    (result.notSent ? `, ${result.notSent} never sent` : '')
  );
}

/** Of `results`, those with a refusal: the counts and the refusals of each, as the summary prints them. */
export function refusedLinesOf(results: readonly SyncObjectResult[]): string[] {
  return refusedObjectLines(results, { counts: objectCountsLine, errors: objectErrorLines });
}

/**
 * What the last lines of a partial run say of the records it left out: per
 * object, how many the target refused, and under its counts the lines its
 * summary prints of them.
 */
export function leftOutOfTheSync(results: readonly SyncObjectResult[]): LeftOutOfTheRun[] {
  return results.map((object) => ({
    objectApiName: object.objectApiName,
    count: object.failed,
    lines: refusedLinesOf([object]),
    ...(object.errors.some(saysForGood) ? { lostForGood: true } : {}),
  }));
}
