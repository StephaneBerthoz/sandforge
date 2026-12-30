/**
 * Why an org could not be asked anything, told from the error of the call that
 * found it out: a code, and what the panel's words of it say of this one.
 *
 * The page gave the host's English for each: "Connection failed for …", then
 * what Node, a proxy or Salesforce wrote, whatever the language of the
 * interface. An error of the org's own is none of these: its words are kept.
 */

import type { ConnectionFacts } from '@sandforge/shared';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { networkFailureOf } from '../common/isNetworkError.js';
import {
  orgNotReachedOf,
  orgSilent,
  PROXY_REFUSED,
  proxyRefusalOf,
  type OrgNotReachedError,
} from '../common/orgNotReached.js';
import { tlsNotOpened, tlsRefusalOf } from '../common/tlsNotOpened.js';
import type { OrgConnectionErrorCode } from './OrgConnectionError.js';

/** Why the org was not asked, for the panel to say it. */
export interface ConnectionTrouble {
  code: OrgConnectionErrorCode;
  facts: ConnectionFacts;
  /** The error that says it in sentences; none where the words of the call do. */
  notReached?: OrgNotReachedError;
}

/** An HTTP status as an error says it: on the error, in jsforce's code for a page, or first in its words. */
const STATUS = /^(?:ERROR_HTTP_|HTTP )(\d{3})\b/;

/** The status the org, or what stands for it, refused the call with, no reason of the org's beside it. */
function statusOf(err: unknown): number | undefined {
  const { errorCode } = (typeof err === 'object' && err !== null ? err : {}) as {
    errorCode?: unknown;
  };
  if (errorCode === 'SERVER_UNAVAILABLE') return 503;
  const said = STATUS.exec(String(errorCode)) ?? STATUS.exec(extractErrorMessage(err));
  return said === null ? undefined : Number(said[1]);
}

/** What no answer in time is said as, the limit being the call's or its asker's. */
const NO_ANSWER_IN_TIME = /\bdid not answer within \d/;

/**
 * The trouble `err` is of, or nothing for what the org answered itself.
 *
 * @param org - What the org is called, its alias.
 */
export function connectionTroubleOf(err: unknown, org: string): ConnectionTrouble | undefined {
  // Of the CLI's words, which name no code, as of a call's own.
  const refused = orgNotReachedOf(err) === undefined ? tlsRefusalOf(err) : undefined;
  const notReached = orgNotReachedOf(err) ?? (refused && tlsNotOpened(refused, org));
  if (notReached?.words !== undefined) {
    const { code, facts } = notReached.words;
    return { code, facts: { ...facts, org }, notReached };
  }
  const byProxy = proxyRefusalOf(err);
  if (byProxy !== undefined) return { code: PROXY_REFUSED, facts: { org, status: byProxy } };
  const lost =
    networkFailureOf(err) ??
    (NO_ANSWER_IN_TIME.test(extractErrorMessage(err)) ? 'ETIMEDOUT' : undefined);
  if (lost !== undefined) return { ...orgSilent(org, lost), ...(notReached && { notReached }) };
  const status = statusOf(err);
  if (status === undefined) return undefined;
  // 420 is what an org that was deleted answers.
  if (status === 404 || status === 420)
    return { code: 'ORG_ADDRESS_EMPTY', facts: { org, status } };
  return { code: status >= 500 ? 'ORG_UNAVAILABLE' : 'ORG_ANSWERED_PAGE', facts: { org, status } };
}
