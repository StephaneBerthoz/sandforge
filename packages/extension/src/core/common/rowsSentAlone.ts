/**
 * The rows a duplicate rule of the target refused in a call of several
 * records, sent again each on its own.
 *
 * Such a call says of them that a rule refused them and nothing more: neither
 * the record it matched nor the fields it compared. The row was left out with
 * every record that hangs from it, where the target held it. Created on its
 * own (`insertAlone.ts`) the same row is refused with both, and is linked, or
 * not, by the fields the rule matched it on (`ruleMatchedFields.ts`) — or is
 * created, the rule matching it no more.
 *
 * Each costs a request: a run sends {@link ROWS_SENT_ALONE} of an object at
 * most ({@link RuledRowsSent}). Its gate counts them where a rule of the
 * target may block ({@link requestsForRuledRows}) and hands the run what it
 * counted; a row it counted none for comes out of the allowance of the run's
 * smaller calls.
 */

import { isDuplicateRuleError } from '@sandforge/shared';
import type { SaveOutcome } from './existingRecordMatch.js';
import { allowedFor, notSplitWhy, type CallKey, type SplitAllowance } from './governorLimit.js';

/** The rows of one object a run sends again on their own at most. */
export const ROWS_SENT_ALONE = 200;

/**
 * Whether a row was refused by a duplicate rule alone, in an answer that
 * names no record of the object: what a call of several records says of it.
 */
export function refusedWithoutARecord(
  result: Pick<SaveOutcome, 'success' | 'errors' | 'duplicateMatchIds'>,
): boolean {
  return (
    !result.success &&
    result.errors.length > 0 &&
    result.errors.every(isDuplicateRuleError) &&
    (result.duplicateMatchIds?.length ?? 0) === 0
  );
}

/**
 * Why a row a rule refused was not sent again on its own: past the rows an
 * object may, past the smaller calls the run, or the object, was `allowed`,
 * or after a call that failed for a reason that is no record's, which it
 * would have met too — the request limit, the session, a target that is
 * unavailable — with what that call failed with.
 */
export type NotAlone = 'rows' | { allowed: number } | { failed: string };

/** What such a row can do, sent again or not: the only way out its refusal leaves. */
const WRITTEN_WITH_THE_RULE_OFF =
  "To have it written as a new record, turn the target's duplicate rule off while the run writes.";

function whyNotAlone(why: NotAlone): string {
  if (why === 'rows') {
    return `a run does so for ${ROWS_SENT_ALONE} records of an object at most`;
  }
  return 'failed' in why
    ? `the call before it failed for a reason that is no record's (${why.failed})`
    : notSplitWhy(why.allowed, 'run');
}

/** What the sample of such a row says, and the way to have the record written. */
export function notSentAloneNote(why: NotAlone): string {
  return (
    'Not sent again on its own, which says the record the rule matched: ' +
    `${whyNotAlone(why)}. ${WRITTEN_WITH_THE_RULE_OFF}`
  );
}

/**
 * What a row says that went again on its own and failed there for what
 * `failed` says, which is not about the record: its first refusal is still
 * what keeps it out of the target.
 */
export function sentAloneInVainNote(failed: string): string {
  return (
    'Sent again on its own, which says the record the rule matched, it failed for another ' +
    `reason (${failed}). ${WRITTEN_WITH_THE_RULE_OFF}`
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

/**
 * The rows a run sent again on their own, held to {@link ROWS_SENT_ALONE} of
 * an object and to what pays for them: the requests its gate counted for them,
 * then its smaller calls.
 */
export class RuledRowsSent {
  private readonly byObject = new Map<string, number>();
  private kept = 0;

  constructor(private readonly allowance: SplitAllowance) {}

  /** Keep `requests` for these rows: what the gate counted for them, which no smaller call takes. */
  keep(requests: number): void {
    this.kept = requests;
  }

  /** Take the request of one more row of the key's object, or say why there is none. */
  take(key: CallKey): true | NotAlone {
    const sent = this.byObject.get(key.objectApiName) ?? 0;
    if (sent >= ROWS_SENT_ALONE) return 'rows';
    if (this.kept > 0) this.kept--;
    else if (this.allowance.take(key, 1) === 0) return { allowed: allowedFor(this.allowance, key) };
    this.byObject.set(key.objectApiName, sent + 1);
    return true;
  }
}

/** What the line of a run's requests says of those among them, when it counts any. */
export function ruledRowsWords(parts: { readonly duplicates?: number } | undefined): string {
  const requests = parts?.duplicates ?? 0;
  return requests > 0
    ? `, counting up to ${requests} to send again, each on its own, the records a duplicate rule refuses`
    : '';
}
