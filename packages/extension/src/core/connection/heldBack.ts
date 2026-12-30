/**
 * What an org SandForge leaves alone for a moment failed on.
 *
 * Three checks of its session failed in a row, an org is not asked again for
 * half a minute (`CircuitBreaker.ts`), and "failed several times in a row …
 * Try again in a minute" was all that was said then: over a session that had
 * ended, or a proxy that asks for a password, whoever read it waited for an org
 * that would never answer. The failure is kept, and said again in its place;
 * an org nothing came from is said as before.
 *
 * It is kept as long as what it hangs on stays: a session signed in to again,
 * or another proxy set, is tried at once. So is a call that ended on this side
 * of the network — a name not found, a certificate refused —, which costs the
 * org nothing, and whose reason could be gone the moment after.
 */

import type { OrgStatus } from '@sandforge/shared';
import { OrgConnectionError, type OrgConnectionErrorCode } from './OrgConnectionError.js';

/** What a check of an org's session is made with. */
export interface CheckedWith {
  accessToken: string;
  instanceUrl: string;
  /** The proxy it goes through, as it is set, its password in it: compared, and never said. */
  proxy: string | undefined;
  /** The status the org is shown with: `expired` from its refusal on, until it is signed in to. */
  status: OrgStatus;
}

/** The failures that end on this side of the network, whatever the system says of them. */
const NEVER_LEFT_HERE: ReadonlySet<OrgConnectionErrorCode> = new Set([
  'CERTIFICATE_NOT_TRUSTED',
  'CERTIFICATE_EXPIRED',
  'CERTIFICATE_WRONG_NAME',
  'TLS_FAILED',
  'PROXY_NOT_TLS',
  'PROXY_ADDRESS_UNREADABLE',
]);

/** The system's words for a name that has no address. */
const NO_ADDRESS: ReadonlySet<string> = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL']);

/** Whether the same call is worth trying at once: it ends here, in no time, and says why. */
function endsHere({ code, facts }: OrgConnectionError): boolean {
  if (NEVER_LEFT_HERE.has(code)) return true;
  const why = facts?.why ?? '';
  if (code === 'PROXY_NOT_REACHED') return why === 'ECONNREFUSED' || NO_ADDRESS.has(why);
  return code === 'ORG_NOT_REACHED' && NO_ADDRESS.has(why);
}

/** The codes of an org whose session is over, until it is signed in to again. */
const SESSION_OVER: ReadonlySet<OrgConnectionErrorCode> = new Set([
  'ORG_AUTH_EXPIRED',
  'SCRATCH_ORG_EXPIRED',
]);

/** The last failure of each org, by its id. */
export class HeldBack {
  private readonly failures = new Map<string, { failed: Error; asked: CheckedWith }>();

  /** Keep what the check of `orgId` failed on, and what it leaves the org with. */
  note(orgId: string, failed: Error, asked: CheckedWith): void {
    this.failures.set(orgId, { failed, asked });
  }

  /** The org answered: nothing is held against it. */
  forget(orgId: string): void {
    this.failures.delete(orgId);
  }

  /** Forget every failure. */
  clear(): void {
    this.failures.clear();
  }

  /**
   * What to answer whoever asks for an org left alone: the failure it is left
   * alone for, `ask` when it is to be asked all the same, or nothing when it is
   * known by no more than that it did not answer.
   */
  why(orgId: string, asked: CheckedWith): OrgConnectionError | 'ask' | undefined {
    const kept = this.failures.get(orgId);
    if (kept === undefined) return undefined;
    const { failed, asked: before } = kept;
    if (
      before.accessToken !== asked.accessToken ||
      before.instanceUrl !== asked.instanceUrl ||
      before.proxy !== asked.proxy
    ) {
      return 'ask';
    }
    if (!(failed instanceof OrgConnectionError)) return undefined;
    if (endsHere(failed)) return 'ask';
    // Signed in to again, the CLI may hand over the token it had.
    if (SESSION_OVER.has(failed.code) && asked.status !== before.status) return 'ask';
    return failed.code === 'ORG_NOT_REACHED' ? undefined : failed.again();
  }
}
