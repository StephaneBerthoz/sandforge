import { extractErrorMessage } from './extractErrorMessage.js';

/**
 * Salesforce / jsforce error codes meaning "the access token was rejected"
 * (expired or revoked session). Distinct from *authorization* failures
 * (INSUFFICIENT_ACCESS, HTTP 403), which a token refresh cannot fix.
 */
const AUTH_ERROR_CODES: readonly string[] = [
  'INVALID_SESSION_ID',
  'INVALID_AUTH_HEADER',
  'SESSION_EXPIRED',
];

/**
 * Detect whether an error thrown by a Salesforce/jsforce call is an
 * authentication failure that a token refresh may recover from.
 *
 * Matches the structured shapes jsforce produces (`errorCode` on REST API
 * errors, `statusCode` on raw HTTP errors) and, as a fallback, the well-known
 * codes/messages inside the error message. A bare `401` in the message only
 * counts when paired with "Unauthorized", so payloads like "Processed 401
 * records" are not misclassified as auth failures.
 *
 * @param err - The caught error value (may be anything).
 * @returns true when the error looks like an expired/revoked access token.
 */
export function isAuthError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const { errorCode, statusCode } = err as { errorCode?: unknown; statusCode?: unknown };
    if (typeof errorCode === 'string' && AUTH_ERROR_CODES.includes(errorCode)) {
      return true;
    }
    if (statusCode === 401) {
      return true;
    }
  }

  const message = extractErrorMessage(err);
  if (AUTH_ERROR_CODES.some((code) => message.includes(code))) {
    return true;
  }
  // Salesforce session expiry message ("Session expired or invalid").
  if (message.includes('Session expired')) {
    return true;
  }
  // Raw HTTP 401 surface (e.g. "401 Unauthorized" when the response body
  // could not be parsed into a Salesforce error).
  return /\b401\b/.test(message) && /unauthorized/i.test(message);
}

/** The words an org, or its transport, refuses a session in, with nothing said beside them. */
const REFUSAL_ALONE =
  /^(?:(?:INVALID_SESSION_ID|INVALID_AUTH_HEADER|SESSION_EXPIRED)\b[:\s]*)*(?:Session expired or invalid|(?:HTTP\s)?401[:\s]*Unauthorized)?\.?$/;

/**
 * Whether an error is the refusal of the session itself, as jsforce throws it
 * or in its bare words, and says nothing more: neither what the run had done
 * by then, nor what it was doing, which whoever words the refusal keeps.
 */
export function isRefusalAlone(err: unknown): boolean {
  if (!isAuthError(err)) return false;
  // jsforce names its error after the org's code, a SOAP fault's with its prefix.
  const { errorCode, name } = Object(err) as { errorCode?: unknown; name?: unknown };
  if (typeof errorCode === 'string' && errorCode === name) {
    if (AUTH_ERROR_CODES.includes(errorCode.replace(/^\w+:/, ''))) return true;
  }
  // Under a code of its own, ERROR_HTTP_401, jsforce hides the org's where the answer came as text.
  return REFUSAL_ALONE.test(extractErrorMessage(err).trim());
}
