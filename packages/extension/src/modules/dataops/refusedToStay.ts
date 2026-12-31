/**
 * The records the org refused as a masking wrote them, by whether a resume
 * would have them refused again. A run that ended on such records offered
 * Resume; it sent the same values to the same rule, was refused the same way,
 * and offered Resume.
 */

import { limitIn } from '@sandforge/shared';
import {
  codeAndMessage,
  saveErrorDetail,
  type SaveErrorDetail,
} from '../../core/common/existingRecordMatch.js';
import { CHANGED_SINCE_SENT, mayHoldWhatWasSent } from '../../core/common/changedSinceSent.js';
import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import { CHANGED_SINCE_REFUSAL } from '../../core/common/updateUnlessChanged.js';
import { noteChangedMeanwhile } from './changedMeanwhile.js';
import { firstNamed } from './heldBySnapshot.js';
import type { MaskingProgress } from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import { neverTakenCodes } from './neverChanged.js';

/** The codes of a refusal that says nothing of what was sent: the record was held, or the org was short. */
const OF_THE_MOMENT: ReadonlySet<string> = new Set([
  'UNABLE_TO_LOCK_ROW',
  'STORAGE_LIMIT_EXCEEDED',
  'LIMIT_EXCEEDED',
  'TXN_SECURITY_METERING_ERROR',
  'SERVER_UNAVAILABLE',
  CHANGED_SINCE_SENT,
  CHANGED_SINCE_REFUSAL.statusCode,
]);

/** Whether an org that refused a record for `detail` would refuse the same values again. */
export function comesAgain(detail: SaveErrorDetail): boolean {
  const { statusCode, message } = detail;
  if (OF_THE_MOMENT.has(statusCode) || mayHoldWhatWasSent([detail])) return false;
  const said = codeAndMessage(detail);
  return (
    !mayPassByTheNextRun({ errorCode: statusCode, message: said }) &&
    limitIn([message]) === undefined
  );
}

/**
 * Note a record the org refused of an object, named by its Id, whether it
 * would be again, and whether it may be masked all the same.
 *
 * @returns Whether a resume has it to try again: not one the org refused any
 *   change of, whatever the rules write.
 */
export function noteRefused(
  tally: MaskingTally,
  id: unknown,
  errors: readonly unknown[] | undefined,
): boolean {
  if (typeof id === 'string') tally.refusedIds = firstNamed([...(tally.refusedIds ?? []), id]);
  const details = (errors ?? []).map(saveErrorDetail);
  const codes = neverTakenCodes(details);
  if (codes.length > 0) {
    const { records = 0, codes: before = [], ids = [] } = tally.refusedForGood ?? {};
    tally.refusedForGood = {
      records: records + 1,
      codes: [...new Set([...before, ...codes])],
      ids: typeof id === 'string' ? firstNamed([...ids, id]) : ids,
    };
    return false;
  }
  if (details.some(comesAgain)) tally.refusedToStay = (tally.refusedToStay ?? 0) + 1;
  noteChangedMeanwhile(tally, id, errors);
  if (mayHoldWhatWasSent(errors)) {
    tally.mayBeMasked = (tally.mayBeMasked ?? 0) + 1;
    if (typeof id === 'string') {
      tally.mayBeMaskedIds = firstNamed([...(tally.mayBeMaskedIds ?? []), id]);
    }
  }
  return true;
}

/** Note the records of `ids` a text of which the org took before it refused the rest, or gave no answer. */
export function noteTextsAlone(tally: MaskingTally, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const { records = 0, ids: named = [] } = tally.textsAlone ?? {};
  tally.textsAlone = { records: records + ids.length, ids: firstNamed([...named, ...ids]) };
}

/** How many records of a run a resume would have refused again, for what the org refused them for. */
export function refusedToStay(tallies: readonly MaskingTally[]): number {
  return tallies.reduce((sum, { refusedToStay: records = 0 }) => sum + records, 0);
}

/**
 * How far a run got through its objects, as a resume is offered: of the
 * records the org refused, how many it would refuse again. What the run
 * before it counted stands for those it did not reach.
 */
export function withRefusedToStay(
  work: ReadonlyArray<{ tally: MaskingTally; progress: MaskingProgress }>,
): MaskingProgress[] {
  return work.map(({ tally, progress }) => {
    const { refusedToStay: before, ...rest } = progress;
    const reached = tally.refused > 0 || progress.refused.length === 0;
    const records = reached ? tally.refusedToStay : before;
    return records ? { ...rest, refusedToStay: records } : rest;
  });
}
