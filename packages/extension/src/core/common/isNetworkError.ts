import { extractErrorMessage } from './extractErrorMessage.js';
import {
  orgNotReachedOf,
  proxyRefusalOf,
  refusedOnTheWayOf,
  saysItNeverLeft,
} from './orgNotReached.js';
import { tlsRefusalOf } from './tlsNotOpened.js';

/**
 * Transport-level error codes meaning "the org could not be reached" (DNS,
 * TCP, TLS, socket resets). Distinct from Salesforce API errors (which carry a
 * `statusCode`/`errorCode` and mean the org answered) — only transport
 * failures justify queueing an operation for offline replay.
 */
const NETWORK_ERROR_CODES: readonly string[] = [
  'ENOTFOUND',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
];

/**
 * Detect whether an error is a network/connectivity failure (as opposed to a
 * Salesforce API or validation error). Used to decide whether a failed
 * operation should be queued for replay when connectivity returns.
 *
 * Matches Node system errors (`err.code`), the engine's own `TimeoutError`
 * (name-based), undici fetch failures (`TypeError: fetch failed` wrapping the
 * real system error in `cause`, matched recursively) and, as a fallback, the
 * well-known codes / "timed out" / "socket hang up" wording inside the error
 * message, or what says there that the call was lost before it was sent
 * (`saysItNeverLeft`).
 *
 * A proxy that refused the call, or a certificate, is none of them: connected
 * again, it is refused again, and a write queued to go later would go unasked
 * the day it goes through. {@link networkFailureOf} names it.
 *
 * @param err - The caught error value (may be anything).
 * @returns true when the error looks like a connectivity failure.
 */
export function isNetworkError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const { code, name, cause } = err as { code?: unknown; name?: unknown; cause?: unknown };
    if (typeof code === 'string' && NETWORK_ERROR_CODES.includes(code)) {
      return true;
    }
    // TimeoutManager aborts with a dedicated TimeoutError class.
    if (name === 'TimeoutError') {
      return true;
    }
    // undici surfaces transport failures as `TypeError: fetch failed` with the
    // underlying system error (ENOTFOUND & co.) on `cause`.
    if (cause !== undefined && isNetworkError(cause)) {
      return true;
    }
  }

  const message = extractErrorMessage(err);
  if (NETWORK_ERROR_CODES.some((code) => message.includes(code))) {
    return true;
  }
  if (message.includes('fetch failed') || saysItNeverLeft(message)) {
    return true;
  }
  return /\btimed out\b|\bsocket hang up\b/i.test(message);
}

/**
 * The network's word for why the org could not be reached — `EAI_AGAIN`,
 * `ENOTFOUND`, `socket hang up`… — when `err` (an error or its message) says
 * it could not ({@link isNetworkError}), what the proxy it goes through
 * refused the call with, or why its certificate was not taken
 * (`CERT_HAS_EXPIRED`); nothing when the org answered. Its
 * message is never the word: a failed request's names its URL, the org's host
 * among it, twice ("request to https://… failed, reason: getaddrinfo
 * EAI_AGAIN …").
 */
export function networkFailureOf(err: unknown): string | undefined {
  const refused = proxyRefusalOf(err);
  if (refused !== undefined) return `the proxy answered HTTP ${refused}`;
  const onTheWay = refusedOnTheWayOf(err);
  if (onTheWay !== undefined) return orgNotReachedOf(err)?.code ?? onTheWay;
  const notOpened = tlsRefusalOf(err);
  if (notOpened !== undefined) return notOpened.system;
  const { code } = (typeof err === 'object' && err !== null ? err : {}) as { code?: unknown };
  if (typeof code === 'string' && NETWORK_ERROR_CODES.includes(code)) return code;
  const message = extractErrorMessage(err);
  const named = NETWORK_ERROR_CODES.find((each) => message.includes(each));
  if (named !== undefined) return named;
  if (/socket hang up/i.test(message)) return 'socket hang up';
  if (!isNetworkError(err)) return undefined;
  return /\btimed out\b/i.test(message) ? 'timed out' : 'no connection';
}

/**
 * Of a read of what an org runs — its parts, each flagged `unreachable` where
 * the network did not reach the org (`unreadPartOf`), or why the whole read
 * failed —, the network's word for it: nothing of what the org runs is then
 * known, no accord stands for it, and an act refuses to be tried again.
 * Nothing when the org answered, a part it refused included.
 */
export function unreachableOf(read: {
  unread: string | ReadonlyArray<{ unreachable?: string }>;
}): string | undefined {
  if (typeof read.unread === 'string') return networkFailureOf(read.unread);
  return read.unread.find((part) => part.unreachable !== undefined)?.unreachable;
}
