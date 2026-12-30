/**
 * The rows a run had ready for its target that no call carried there, told
 * from those the target refused.
 *
 * A step whose calls never arrived ended on "Failed all OrderItem records: 3
 * failed", the words of three records the target had looked at and refused.
 * Nothing was wrong with any of them, and nothing was to be put right in the
 * org: the run only had to be taken up. `--json` gave no code of it either,
 * where a command that reaches no org answers `ORG_TEMPORARILY_UNREACHABLE`.
 */
import { isAuthError } from '../../core/common/isAuthError.js';
import { refusedOnTheWayOf, type RefusedOnTheWay } from '../../core/common/orgNotReached.js';
import { whatTheWriteLeft, type ThrownWrite } from '../../core/common/thrownWrite.js';

/** Why no call carried the rows, by the code a command line's `--json` answers it under. */
export type NeverSentCode =
  | 'ORG_TEMPORARILY_UNREACHABLE'
  | RefusedOnTheWay
  | 'SESSION_REFUSED'
  | 'REQUEST_LIMIT_EXCEEDED';

/** Rows never sent, and why where it is told. */
export interface NeverSent {
  /** How many, all of them among the rows counted as failed. */
  notSent: number;
  code?: NeverSentCode;
}

/** The code of a call that threw `err`, when it says that the next one will not pass either. */
export function neverSentCode(err: unknown): NeverSentCode | undefined {
  const onTheWay = refusedOnTheWayOf(err);
  if (onTheWay !== undefined) return onTheWay;
  if (isAuthError(err)) return 'SESSION_REFUSED';
  const left = whatTheWriteLeft(err);
  if (left === 'request-limit') return 'REQUEST_LIMIT_EXCEEDED';
  return left === 'not-received' ? 'ORG_TEMPORARILY_UNREACHABLE' : undefined;
}

/**
 * Of the rows a call that threw left unwritten, those the target never had.
 *
 * @param rows - The rows of the call: the target had them, unless it never
 *   had the call.
 * @param after - The rows of the calls the object was left without.
 */
export function neverSentOf(
  threw: { readonly thrown: unknown; readonly left: ThrownWrite },
  rows: number,
  after: number,
): NeverSent | undefined {
  const notSent = threw.left === 'not-received' ? rows + after : after;
  if (notSent === 0) return undefined;
  const code = neverSentCode(threw.thrown);
  return { notSent, ...(code ? { code } : {}) };
}

/** Both, as one: the code of the later, which is what stops the run now. */
export function withNeverSent(
  some: NeverSent | undefined,
  more: NeverSent | undefined,
): NeverSent | undefined {
  if (!some || !more) return more ?? some;
  const code = more.code ?? some.code;
  return { notSent: some.notSent + more.notSent, ...(code ? { code } : {}) };
}

/** What a line that counts rows failed says of those among them never sent, or nothing. */
export function ofThemNeverSent(never: NeverSent | undefined): string {
  return never ? `, ${never.notSent} of them never sent` : '';
}

/**
 * How the line of an object none of whose rows went in begins: refused, or
 * never sent when that is what became of every one that was not held back.
 *
 * @param failed - The rows counted as failed by its calls.
 * @param heldBack - Those held back before them, said after.
 */
export function noneWrittenWords(
  objectApiName: string,
  failed: number,
  heldBack: number,
  never: NeverSent | undefined,
): string {
  const count = failed + heldBack;
  return never?.notSent === failed
    ? `Sent no ${objectApiName} record: ${count} not sent`
    : `Failed all ${objectApiName} records: ${count} failed${ofThemNeverSent(never)}`;
}
