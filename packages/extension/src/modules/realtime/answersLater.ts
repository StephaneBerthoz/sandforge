import { isNetworkError } from '../../core/common/isNetworkError.js';
import {
  OrgConnectionError,
  type OrgConnectionErrorCode,
} from '../../core/connection/OrgConnectionError.js';

/** Why an org is not asked anything now, and is once the network, the proxy or Salesforce is back. */
const NOT_NOW: ReadonlySet<OrgConnectionErrorCode> = new Set([
  'ORG_NOT_REACHED',
  'PROXY_NOT_REACHED',
  'ORG_TEMPORARILY_UNREACHABLE',
  'ORG_UNAVAILABLE',
]);

/**
 * Whether what kept a session from listening again passes by itself: the org
 * was not reached, or is down. One that refused — its session ended, its
 * certificate not trusted — refuses again until someone does something.
 */
export function answersLater(err: unknown): boolean {
  if (err instanceof OrgConnectionError) return NOT_NOW.has(err.code);
  return isNetworkError(err);
}
