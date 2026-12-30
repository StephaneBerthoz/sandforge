/**
 * Whether a host of Salesforce answers from here at all, asked once.
 *
 * `sf` tries again for half a minute where the network or the proxy fails it,
 * then says little of why: it could not renew the session, or a scratch
 * org's Dev Hub holds no information about it. What each means depends on
 * whether anything answers, which one call tells.
 */

import type { Connection } from 'jsforce';
import {
  CHECK_NETWORK,
  OrgNotReachedError,
  orgNotReachedOf,
  orgSilent,
} from '../common/orgNotReached.js';

/** Longest the host may take to answer: it is asked for the list of its API versions alone. */
export const REACH_TIMEOUT_MS = 15_000;

/**
 * Why the host of `conn` is not reached: a proxy refused the call or did not
 * answer, the network has no way to it, or nothing came back in time. Nothing
 * when it answered, whatever it said: its versions are read with no session.
 *
 * @param conn - A connection that says who answered (`whoAnswered.ts`).
 */
export async function whyNotReached(
  conn: Connection,
  timeoutMs: number = REACH_TIMEOUT_MS,
): Promise<OrgNotReachedError | undefined> {
  try {
    await conn.request('/services/data', { retry: { maxRetries: 0 }, timeout: timeoutMs });
    return undefined;
  } catch (err: unknown) {
    const why = orgNotReachedOf(err);
    if (why !== undefined) return why;
    // jsforce gives up on a call past its limit in words of its own.
    if (!(err instanceof Error) || err.name !== 'AbortError') return undefined;
    const { host } = new URL(conn.instanceUrl);
    return new OrgNotReachedError(
      `${host} did not answer within ${timeoutMs / 1000} s.`,
      CHECK_NETWORK,
      { code: 'ETIMEDOUT', words: orgSilent(host, 'ETIMEDOUT') },
    );
  }
}
