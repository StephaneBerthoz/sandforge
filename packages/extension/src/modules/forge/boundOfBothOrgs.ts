/**
 * One bound of requests held over the two orgs a verification of a clone's
 * values reads: half for each of what is left of it.
 *
 * The verification counted its own statements, and neither the connections it
 * read through, nor the further pages of a read, nor what the same command had
 * sent before it: it said fewer requests than the orgs had counted.
 */

import type { RequestTally } from '../../core/connection/requestTally.js';

/** What is sent each org for one verification, the connection it reads through among them. */
export interface TalliesOfBothOrgs {
  source: RequestTally;
  target: RequestTally;
}

/** A bound as a verification of two orgs asks it. */
export interface BoundOfBothOrgs {
  /** The most requests both are sent. */
  most: number;
  /** Those of them the command sent before the verification began. */
  already?: number;
  /** Where what each org is sent is counted; the calls asked are, otherwise. */
  tallies?: TalliesOfBothOrgs;
}

/** What one of the two orgs was sent, and may still be. */
export class ShareOfBound {
  private calls = 0;

  constructor(
    /** The most requests this org is sent. */
    readonly most: number,
    private readonly tally: RequestTally | undefined,
  ) {
    tally?.holdTo(most);
  }

  /** A statement is asked of the org. */
  ask(): void {
    this.calls += 1;
  }

  /** The requests sent so far: at least those asked here. */
  sent(): number {
    return Math.max(this.calls, this.tally?.sent() ?? 0);
  }

  /** Whether `more` requests stay within the share. */
  has(more: number): boolean {
    return this.sent() + more <= this.most;
  }

  /** The verification is over: what is sent after it is no longer held. */
  close(): void {
    this.tally?.holdTo(undefined);
  }
}

/** Run `verify` with the share of the bound each org has, half of what is left of it. */
export async function sharingBound<T>(
  bound: BoundOfBothOrgs,
  verify: (shares: { source: ShareOfBound; target: ShareOfBound }) => Promise<T>,
): Promise<T> {
  const left = Math.max(0, bound.most - (bound.already ?? 0));
  const half = Math.floor(left / 2);
  const shares = {
    source: new ShareOfBound(half, bound.tallies?.source),
    target: new ShareOfBound(left - half, bound.tallies?.target),
  };
  try {
    return await verify(shares);
  } finally {
    shares.source.close();
    shares.target.close();
  }
}
