/**
 * What a call the SOAP API refused whole says of the next ones.
 *
 * The updates of a run go through that API to stay out of the feeds, and
 * through REST, posts and all, where it takes none of them
 * (`updateWithoutPost.ts`). One refusal was read as the last word on every
 * object: a server away for a second sent the hundreds of calls after it
 * through REST, each a post that says a real name beside the made-up one.
 */

import { extractErrorMessage } from '../common/extractErrorMessage.js';

/** Whether a refusal holds for the calls after it, goes by itself, or says neither. */
export type SoapRefusal = 'lasts' | 'passes' | 'untold';

/** The API closed to the org, to the user or to the client, or not spoken in this version. */
const LASTING: ReadonlySet<string> = new Set([
  'API_DISABLED_FOR_ORG',
  'CLIENT_NOT_ACCESSIBLE_FOR_USER',
  'CLIENT_REQUIRE_UPDATE_FOR_USER',
  'FUNCTIONALITY_NOT_ENABLED',
  'INVALID_SESSION_ID',
  'UNSUPPORTED_API_VERSION',
  'UNSUPPORTED_CLIENT',
]);

/** The platform's own trouble of the moment: the same call is taken once it is over. */
const PASSING: ReadonlySet<string> = new Set([
  'API_CURRENTLY_DISABLED',
  'FUNCTIONALITY_TEMPORARILY_UNAVAILABLE',
  'SERVER_UNAVAILABLE',
  'UNABLE_TO_LOCK_ROW',
]);

/** The edge refusing the request itself: a path closed, or unknown. */
const REFUSED_BY_THE_EDGE = /^ERROR_HTTP_4\d\d$/;

/** The code a refusal came with, as REST names it; none of a call refused before it was sent. */
export function codeOfRefusal(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('errorCode' in err)) return undefined;
  return typeof err.errorCode === 'string' ? err.errorCode : undefined;
}

/**
 * What `err`, a refusal of a whole call that wrote nothing, says of the next.
 * One with no code was thrown here before anything was sent — a session of a
 * kind the client does not send that way — and would be of the next call too.
 */
export function soapRefusalOf(err: unknown): SoapRefusal {
  const code = codeOfRefusal(err);
  if (code === undefined || LASTING.has(code) || REFUSED_BY_THE_EDGE.test(code)) return 'lasts';
  if (PASSING.has(code)) return 'passes';
  return /no operation available/i.test(extractErrorMessage(err)) ? 'lasts' : 'untold';
}
