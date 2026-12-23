/**
 * The rows a duplicate rule of the target refused in a call of several
 * records, sent again each on its own.
 *
 * Such a call says of them that a rule refused them and nothing more: neither
 * the record it matched nor the fields it compared. The row was left out with
 * every record that hangs from it, where the target held it. Created on its
 * own the same row is refused with both, and is linked, or not, by the rules
 * of `duplicateRuleMatch.ts` — or is created, the rule matching it no more.
 *
 * Each costs a request: a run sends {@link ROWS_SENT_ALONE} of an object at
 * most, out of the allowance its smaller calls come out of, and its gate
 * counts them ({@link requestsForRuledRows}) where a rule of the target may
 * block.
 */

import { isDuplicateRuleError, type ForgeGap } from '@sandforge/shared';
import type { InsertResult } from './ForgeExecutor.js';

/** The write of a run that sends such a row (`insertAlone.ts`). */
export interface InsertsAlone {
  /**
   * Insert one record in a call of its own, whose refusal names the record a
   * duplicate rule matched. Optional: without it, a row such a rule refused
   * in a call of several stays refused.
   */
  insertAlone?: (
    orgId: string,
    objectName: string,
    record: Record<string, unknown>,
  ) => Promise<InsertResult>;
}

/** The rows of one object a run sends again on their own at most. */
export const ROWS_SENT_ALONE = 200;

/**
 * Whether a row was refused by a duplicate rule alone, in an answer that
 * names no record of the object: what a call of several records says of it.
 */
export function refusedWithoutARecord(result: InsertResult): boolean {
  return (
    !result.success &&
    result.errors.length > 0 &&
    result.errors.every(isDuplicateRuleError) &&
    (result.duplicateMatchIds?.length ?? 0) === 0
  );
}

/** Why a row a rule refused was not sent again on its own: past the rows an object may, or the requests the run may. */
export type NotAlone = 'rows' | 'requests';

/** What the sample of such a row says, and the way to have the record written. */
export function notSentAloneNote(why: NotAlone): string {
  return (
    'Not sent again on its own, which says the record the rule matched: ' +
    (why === 'rows'
      ? `a run does so for ${ROWS_SENT_ALONE} records of an object at most. `
      : 'the requests the target has left today leave the run no room for it. ') +
    "To have it written as a new record, turn the target's duplicate rule off while the run writes."
  );
}

/**
 * The objects a duplicate rule of the target may refuse a record of, whatever
 * the run's header: those one blocks an insert of, and those one of whose
 * rules was not read. Read from the gaps of the target (`TargetGapReader`).
 */
export function objectsARuleMayBlock(gaps: readonly ForgeGap[]): Set<string> {
  return new Set(
    gaps
      .filter((gap) => gap.kind === 'duplicate_rule' && gap.detail?.['action'] !== 'allow')
      .map((gap) => gap.objectApiName),
  );
}

/** The requests a run may take to send again on their own the rows a duplicate rule refuses, at most. */
export function requestsForRuledRows(
  writes: readonly { objectApiName: string; rows: number }[],
  mayBlock: ReadonlySet<string> | undefined,
): number {
  if (!mayBlock) return 0;
  return writes
    .filter(({ objectApiName }) => mayBlock.has(objectApiName))
    .reduce((sum, { rows }) => sum + Math.min(rows, ROWS_SENT_ALONE), 0);
}

/** What the line of a run's requests says of those among them, when it counts any. */
export function ruledRowsWords(parts: { readonly duplicates?: number } | undefined): string {
  const requests = parts?.duplicates ?? 0;
  return requests > 0
    ? `, up to ${requests} of them to send again, each on its own, the records a duplicate rule refuses`
    : '';
}
