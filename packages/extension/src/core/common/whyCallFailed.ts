/**
 * Why a call to an org failed, told apart for a page to say it in its own
 * language: a network that broke, a proxy, a session that ended, or what the
 * org answered. The error itself is English, and quotes what the network or
 * Salesforce wrote.
 */

import type { WhyCallFailed } from '@sandforge/shared';
import { extractErrorMessage } from './extractErrorMessage.js';
import { isAuthError } from './isAuthError.js';
import { networkFailureOf } from './isNetworkError.js';
import { proxyRefusalOf } from './orgNotReached.js';

/** What the error of a call says of why it failed. */
export function whyCallFailed(err: unknown): WhyCallFailed {
  const refused = proxyRefusalOf(err);
  if (refused !== undefined) return { cause: 'proxy', said: `HTTP ${refused}` };
  const network = networkFailureOf(err);
  if (network !== undefined) return { cause: 'network', said: network };
  if (isAuthError(err)) return { cause: 'session' };
  return { cause: 'refused', said: extractErrorMessage(err) };
}
