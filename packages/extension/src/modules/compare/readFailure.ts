/**
 * Why a type was not read in one of the two orgs of a comparison: told apart
 * here for the page to say it in its own language, and said in English for the
 * command line and the log.
 *
 * It was the error as it came: a session that had ended, or "request to
 * https://<the host of the org>/services/Soap/m/68.0 failed, reason: socket
 * hang up", on a page in French and in every screenshot of it.
 */

import type { CompareReadFailure } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { isAuthError } from '../../core/common/isAuthError.js';
import { networkFailureOf } from '../../core/common/isNetworkError.js';
import { proxyRefusalOf } from '../../core/common/orgNotReached.js';

/** Why one read failed, the type and the org apart. */
export type WhyNotRead = Pick<CompareReadFailure, 'cause' | 'said'>;

/** What the error of a read says of why it failed. */
export function whyNotRead(err: unknown): WhyNotRead {
  const refused = proxyRefusalOf(err);
  if (refused !== undefined) return { cause: 'proxy', said: `HTTP ${refused}` };
  const network = networkFailureOf(err);
  if (network !== undefined) return { cause: 'network', said: network };
  if (isAuthError(err)) return { cause: 'session' };
  return { cause: 'refused', said: extractErrorMessage(err) };
}

/** `PermissionSet in the target: <why>`, a line of the command line's. */
export function readFailureSaid(failure: CompareReadFailure): string {
  return `${failure.componentType} in the ${failure.side}: ${whyInEnglish(failure)}`;
}

function whyInEnglish({ cause, said = '' }: CompareReadFailure): string {
  switch (cause) {
    case 'network':
      return `the org could not be reached (${said})`;
    case 'proxy':
      return `the proxy of this machine refused the call (${said})`;
    case 'session':
      return 'the session with the org has expired';
    case 'notReturned':
      return 'listed, but not returned';
    case 'refused':
      return said;
  }
}
