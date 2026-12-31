/**
 * Which of the records an act that takes records out of the recycle bin
 * finds in the org already came back with one it had just brought back.
 *
 * Salesforce brings back with a record what its delete took along — the
 * contacts of an account, the task of an email — and says nothing of them. An
 * act that sends the account first then finds the contacts in the org as
 * their turn comes: they were counted as back already, as those someone had
 * brought back since, though the act brought them back.
 *
 * The org dates what comes back with a record to that second, as the user who
 * brought the record back (probed live, on accounts and their contacts). So
 * one it dates by the act's own user, since the act sent its first undelete,
 * came back with one of its own. One dated before, or by someone else, was
 * back already; so is one the org gives no such date for.
 */

import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock, secondOf } from '../../core/common/orgClock.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { stampsWritten, writerOnce } from './SyncRunRestore.js';

/** What the dates are read through; one that tells neither its clock nor its user tells none. */
export type DatesTheBack = Pick<RemovalOrg, 'query'> &
  Partial<Pick<RemovalOrg, 'serverTime' | 'userId'>>;

export class BackWithAnother {
  private began: number | undefined;
  private readonly clock: OrgClock;
  private readonly writerOf: () => Promise<string | undefined>;

  constructor(private readonly org: DatesTheBack) {
    this.clock = new OrgClock({
      ...(org.serverTime ? { serverTime: () => org.serverTime!() } : {}),
    });
    this.writerOf = writerOnce(org);
  }

  /** Be told a call that brings records back is about to go: before the first, none came with one. */
  begins(): void {
    this.began ??= monotonicNow();
  }

  /**
   * How many of `ids`, found in the org as their turn came, came back with a
   * record this act brought back. The org is asked nothing before the act's
   * first undelete.
   */
  async among(objectApiName: string, ids: readonly string[]): Promise<number> {
    if (this.began === undefined || ids.length === 0) return 0;
    const from = await this.clock.at(this.began);
    if (from === undefined) return 0;
    const object = assertSoqlIdentifier(objectApiName);
    const dated = await stampsWritten(this.org, object, ids, secondOf(from), this.writerOf);
    return Object.keys(dated).length;
  }
}
