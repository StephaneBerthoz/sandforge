/**
 * Why a type was not read in one of the two orgs of a comparison, said in
 * English for the command line and the log; the page says it in its own
 * language from what tells the reasons apart (`whyCallFailed.ts`).
 *
 * It was the error as it came: a session that had ended, or "request to
 * https://<the host of the org>/services/Soap/m/68.0 failed, reason: socket
 * hang up", on a page in French and in every screenshot of it.
 */

import type { CompareReadFailure } from '@sandforge/shared';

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
