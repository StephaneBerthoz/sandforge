import type { ConnectionFacts } from '@sandforge/shared';
import type { NotReachedCode } from '../common/orgNotReached.js';

/** The codes a connection failure the user can act on is named by. */
export type OrgConnectionErrorCode =
  | 'ORG_AUTH_EXPIRED'
  | 'ORG_TEMPORARILY_UNREACHABLE'
  /** The org was not reached: the network, the proxy, or a certificate refused. */
  | NotReachedCode
  /** Salesforce answered that it is down, or the org under maintenance. */
  | 'ORG_UNAVAILABLE'
  /** Salesforce answered that no org is at the address: deleted, or a sandbox being refreshed. */
  | 'ORG_ADDRESS_EMPTY'
  /** A web page, or nothing, came with a refusal where the API of Salesforce answers data. */
  | 'ORG_ANSWERED_PAGE'
  /** A scratch org past its expiration date: Salesforce deleted it, and no reconnect brings it back. */
  | 'SCRATCH_ORG_EXPIRED';

/**
 * A connection that failed in a way the user can act on, named by a code and
 * the org it is about: the panels word the code in the user's language and
 * offer Reconnect where it failed, and the message starts with the code, as a
 * Salesforce refusal does, for whatever reads the text alone.
 *
 * The two cases used to be English sentences only, which sent the user to "the
 * Orgs page (SFDX import)", by names the UI does not use, or to a terminal
 * command, and told them a "circuit breaker" was open.
 */
export class OrgConnectionError extends Error {
  /**
   * @param code - What failed.
   * @param orgId - The org it failed for.
   * @param detail - What the user reads after the code.
   * @param options.cause - The error it was made of, when a reader has more to take from it.
   * @param facts - What the panel's words of the code say of this one.
   */
  constructor(
    readonly code: OrgConnectionErrorCode,
    readonly orgId: string,
    detail: string,
    options?: { cause: unknown },
    readonly facts?: ConnectionFacts,
  ) {
    super(`${code}: ${detail}`, options);
    this.name = 'OrgConnectionError';
  }

  /** The same failure for another operation: what one keeps by its error is not the other's. */
  again(): OrgConnectionError {
    return new OrgConnectionError(
      this.code,
      this.orgId,
      this.message.slice(this.code.length + 2),
      this.cause === undefined ? undefined : { cause: this.cause },
      this.facts,
    );
  }
}
