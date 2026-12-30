/**
 * Why a masking ends on a count its org would not give, as the run says it:
 * a table too large to count with what narrows it, a session that ended with
 * what renews it, any other refusal in the org's own words.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { isAuthError } from '../../core/common/isAuthError.js';
import { OrgConnectionError } from '../../core/connection/OrgConnectionError.js';
import { refusedSession, sessionEndedWords } from '../../core/connection/refusedSession.js';

/** The code a masking run ends on, and is recorded with, when the org would not count an object's rows. */
export const COUNT_FAILED = 'COUNT_FAILED';

/**
 * The codes an org answers a read too heavy for it with: a count or a query
 * that ran out of time, or one over too many rows. Running it again as it is
 * fails again.
 */
const HEAVY_READ_CODES: ReadonlySet<string> = new Set(['QUERY_TIMEOUT', 'OPERATION_TOO_LARGE']);

/** An API or system error code, as an org's error message starts with one. */
const LEADING_CODE = /^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+):/;

/**
 * Why the org refused a call, as a code and never as its message: the
 * Salesforce code jsforce puts on `errorCode` (`INVALID_TYPE`,
 * `REQUEST_LIMIT_EXCEEDED`), the system's for a connection that broke
 * (`ECONNRESET`), or the code a message starts with. The audit trail keeps no
 * message: a Salesforce error can quote the value it refused.
 */
export function orgReasonCode(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const { errorCode, code } = err as { errorCode?: unknown; code?: unknown };
    if (typeof errorCode === 'string' && errorCode !== '') return errorCode;
    if (typeof code === 'string' && code !== '') return code;
  }
  return LEADING_CODE.exec(extractErrorMessage(err))?.[1] ?? 'UNKNOWN';
}

/** Whether the org answered that the read is too heavy for it: see {@link HEAVY_READ_CODES}. */
export function tooHeavyToRead(err: unknown): boolean {
  return HEAVY_READ_CODES.has(orgReasonCode(err));
}

/** What was counted, and who reads why it was not. */
export interface CountAsked {
  /** The org, as the panel's registry or the command line knows it. */
  orgId: string;
  objectApiName: string;
  /** Whether a command line reads it, which has flags where the editor has settings. */
  onCommandLine: boolean;
}

/**
 * A count the org gave up on, said with what narrows it: a large table
 * counted on a field it does not index runs out of time, and runs out of
 * time again, so the run is masked in slices on an indexed field. A session
 * that ended carries the code of one, which the page offers Reconnect on,
 * and a connection that failed keeps its own. Any other refusal is in the
 * org's own words, under {@link COUNT_FAILED}.
 *
 * @param err - What the count was answered with.
 */
export function countGaveUp(
  err: unknown,
  { orgId, objectApiName, onCommandLine }: CountAsked,
): Error & { code: string } {
  if (err instanceof OrgConnectionError) return err;
  const reason = extractErrorMessage(err);
  if (isAuthError(err)) {
    const refused = refusedSession();
    const ended =
      refused !== undefined
        ? sessionEndedWords(refused)
        : `The session expired as the ${objectApiName} records were counted. Reconnect the ` +
          'org, then run it again.';
    return new OrgConnectionError(
      'ORG_AUTH_EXPIRED',
      refused?.org ?? orgId,
      `${ended} (cause: ${reason})`,
      { cause: err },
      refused && { org: refused.alias },
    );
  }
  const said = (message: string): Error & { code: string } =>
    Object.assign(new Error(message), { code: COUNT_FAILED });
  if (!tooHeavyToRead(err)) return said(reason);
  const way = onCommandLine
    ? 'give --slices, which reads the object a slice at a time by Id and plans on the ' +
      "org's own figure when no count comes, or narrow --where to an indexed field, such as a " +
      'range of CreatedDate'
    : 'mask in slices, which reads the object a slice at a time by Id and plans on the ' +
      "org's own figure when no count comes, or narrow the run from the command line with " +
      `sandforge dataops anonymize --object ${objectApiName} --where on an indexed field, such ` +
      'as a range of CreatedDate';
  return said(
    `${reason} The org gave up counting the ${objectApiName} records the run would mask: ` +
      `${way}. Nothing was masked.`,
  );
}
