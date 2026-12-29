/**
 * Records a restricted picklist of the target refused, sent again without the
 * values it named.
 *
 * What a list takes is read before a write where a run reads it, and that is
 * not all of it: a record type never given values of a field takes none, which
 * no read says, and the address an email was sent from is a value of a list
 * the org keeps of its own addresses. The refusal tells, one field at a time.
 */

import type { SaveErrorDetail } from './existingRecordMatch.js';
import { refusedFields, type FieldToLeaveOut } from './refusedFields.js';

/** The most fields a record goes again without: a refusal names one at a time. */
const MOST_PASSES = 10;

/** What a save answered of a record, as far as the refusal of a value goes. */
export interface SaveAnswer {
  readonly success: boolean;
  readonly errorDetails?: SaveErrorDetail[];
}

/**
 * Send again the records refused on nothing but values of restricted
 * picklists, without them.
 *
 * @param records - The records as last sent, `leaveOut` changing them in place.
 * @param answers - What was answered of each, in order; a record a stop kept
 *   from being sent has none.
 * @param leaveOut - Takes the fields named out of a record; false when the
 *   record goes nowhere without them, and keeps its refusal.
 * @param send - Sends records again, given their place among `records`; one
 *   it did not send has no answer and keeps its last.
 * @returns One answer per record, in order, one sent again holding its last.
 */
export async function sendWithoutRefusedValues<A extends SaveAnswer>(
  records: readonly Record<string, unknown>[],
  answers: readonly A[],
  leaveOut: (
    record: Record<string, unknown>,
    named: readonly FieldToLeaveOut[],
    index: number,
  ) => boolean | Promise<boolean>,
  send: (
    records: Record<string, unknown>[],
    at: readonly number[],
  ) => Promise<ReadonlyArray<A | undefined>>,
): Promise<A[]> {
  const last = [...answers];
  for (let pass = 0; pass < MOST_PASSES; pass++) {
    const again: number[] = [];
    for (const [index, record] of records.entries()) {
      const answer = last[index];
      if (!answer || answer.success) continue;
      const named = refusedFields(answer.errorDetails, record, undefined);
      if (!named || named.some(({ refusedBy }) => refusedBy !== 'restricted-picklist')) continue;
      if (await leaveOut(record, named, index)) again.push(index);
    }
    if (again.length === 0) break;
    const second = await send(
      again.map((index) => records[index]),
      again,
    );
    again.forEach((index, at) => {
      const answer = second[at];
      if (answer) last[index] = answer;
    });
  }
  return last;
}
