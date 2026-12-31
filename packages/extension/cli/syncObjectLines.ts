/**
 * What `sandforge sync` prints of an object's records and refusals, in its
 * summary and in the last lines of a run that left records out.
 */

import {
  refusalAdviceLines,
  type SyncLookupsLeftOut,
  type SyncObjectResult,
  syncRefusedForGood,
} from '@sandforge/shared';
import { linkedOfTheResult } from '../src/modules/sync/directRelations.js';
import type { LeftOutOfTheRun } from './partialRun.js';
import { saysForGood, saysGoneAlong } from './syncForGoodLines.js';
import { refusedObjectLines } from './syncRefusedObjects.js';

/** A line of an object's result on what its write held back. */
const SAID_ONCE = /^(PARENT_REFUSED|RECORD_TYPE_UNAVAILABLE|RECORD_TYPE_UNMAPPED|MATCH_KEY_EMPTY):/;

/**
 * The lines the command prints of an object's errors: its first three, and
 * each line on what the write held back, its removal cannot bring back or
 * the target deleted along, wherever it comes — said once for every record it is about: an empty key is
 * refused row by row, in the same words for each.
 */
export function objectErrorLines(errors: readonly string[]): string[] {
  const unsaid = new Set(errors.filter((error) => SAID_ONCE.test(error)));
  const said = errors.filter((error) => !SAID_ONCE.test(error) || unsaid.delete(error));
  const lines = said.filter(
    (error, at) => at < 3 || SAID_ONCE.test(error) || saysForGood(error) || saysGoneAlong(error),
  );
  return [...lines, ...refusalAdviceLines(errors)];
}

/**
 * The line the command prints of an object's counts. The contact roles linked
 * to the ones the platform wrote with their opportunity, and the records the
 * target refused as a duplicate of one it holds and the run linked to it, are
 * counted linked, as the lines under it say them, not among the records
 * skipped: on a scratch org it read "0 processed, 0 succeeded, 0 failed, 1
 * skipped" over "1 record(s) linked to the contact role the platform wrote".
 * The result keeps them among its `skipped`. The records a stop left before
 * they were sent again are counted apart too: `failed` says refused for good.
 * Those it kept from an object are counted last, never sent.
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
        | 'notSentAgain'
      >
    >,
): string {
  const linked = linkedOfTheResult(result);
  const skipped = Math.max(0, (result.skipped ?? 0) - linked);
  return (
    `${result.objectApiName}: ${result.processed ?? 0} processed, ${result.success ?? 0} ` +
    `succeeded, ${syncRefusedForGood({ failed: result.failed ?? 0, notSentAgain: result.notSentAgain })} ` +
    `failed, ${skipped} skipped` +
    (linked > 0 ? `, ${linked} linked` : '') +
    (result.notSentAgain ? `, ${result.notSentAgain.records} not sent again` : '') +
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

/** Why records went without lookups they held, as a line says it after their count and fields. */
const LEFT_OUT_BECAUSE: Readonly<Record<SyncLookupsLeftOut['reason'], string>> = {
  notInTarget: ': the lookup held an id from the source org that the target does not have.',
  ownerRefusedEarlier:
    ', left out from the start: the target refused the same owner earlier in this run, an ' +
    'id from the source org that the target does not have.',
  parentRefused: ': the record it names, written after them, was refused in this run.',
  notSet: ': the target refused setting it once the record it names was written',
  whoseNotKnown:
    ': it names another record, and the target did not say if it did before the run. The next run sets it.',
  notReached: ': the run was stopped before it was set, once the record it names was written.',
};

/** What sets a lookup a stop left unset, as its line ends. */
const SET_BY: Readonly<Record<NonNullable<SyncLookupsLeftOut['runAgain']>, string>> = {
  sets: ' The same run made again sets it.',
  setsOnceSettled:
    ' The same run made again sets it once the call no answer came for is settled: until then ' +
    'it is refused.',
  copiesAgain:
    ' The same run made again would copy these records a second time: delete this one first, ' +
    'or set it by hand.',
};

/** What the command prints of the records of an object written without lookups they held. */
export function lookupsLeftOutLines({
  lookupsLeftOut,
}: Pick<SyncObjectResult, 'lookupsLeftOut'>): string[] {
  return (lookupsLeftOut ?? []).map(({ records, fields, reason, refusal, runAgain }) => {
    const said = reason === 'notSet' ? `${refusal ? ` (${refusal})` : ''}.` : '';
    return (
      `${records} record(s) written without ${fields.join(', ')}${LEFT_OUT_BECAUSE[reason]}` +
      `${said}${runAgain === undefined ? '' : SET_BY[runAgain]}`
    );
  });
}

/**
 * What the command says on stderr of the lookups a run an error ended leaves
 * unset, each after its object: that run prints no summary to say them in.
 */
export function leftToSetLines(results: readonly SyncObjectResult[]): string[] {
  return results.flatMap(({ objectApiName, lookupsLeftOut = [] }) =>
    lookupsLeftOutLines({
      lookupsLeftOut: lookupsLeftOut.filter(({ reason }) => reason === 'notReached'),
    }).map((line) => `${objectApiName}: ${line}`),
  );
}
