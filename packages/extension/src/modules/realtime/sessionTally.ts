/**
 * What a Real-Time session has done, counted by record.
 *
 * It was counted by change event, one for every record a transaction of the
 * source gave the same values: three hundred records written read "2 applied",
 * and an event with one record refused among two hundred written counted as
 * failed alone, so the session that held it ended as having written nothing.
 */

import type { AuditObjectCounts, RealTimeEventPart } from '@sandforge/shared';
import type { WrittenChange } from './laterWrites.js';

/** What a session did to the records of one object. */
type ObjectCounts = Pick<
  AuditObjectCounts,
  'objectApiName' | 'created' | 'updated' | 'deleted' | 'failed'
>;

/** See the module's comment. A record two changes name is counted for each. */
export class SessionTally {
  /** Records written, and those that should have been and were not. */
  applied = 0;
  failed = 0;
  /** Records left as the target holds them, by the strategy or by a decision. */
  kept = 0;
  /** Records held for a decision nobody took. */
  held = 0;
  private readonly byObject = new Map<string, ObjectCounts>();

  /** Count what one change event came to, by its parts. */
  event(objectApiName: string, parts: readonly RealTimeEventPart[]): void {
    for (const { outcome, recordIds } of parts) {
      // An event that names no record is still a change that was not written.
      const count = Math.max(1, recordIds.length);
      if (outcome === 'applied') this.applied += count;
      if (outcome === 'kept-target') this.kept += count;
      if (outcome === 'held') this.held += count;
      if (outcome === 'failed') {
        this.failed += count;
        this.of(objectApiName).failed += count;
      }
    }
  }

  /** Count the decision taken on a record {@link event} counted as held. */
  decided(outcome: 'applied' | 'kept-target'): void {
    this.held--;
    if (outcome === 'applied') this.applied++;
    else this.kept++;
  }

  /** Count one write the target took; `did` is absent when nothing was sent. */
  wrote(objectApiName: string, did: WrittenChange['did']): void {
    if (did !== undefined) this.of(objectApiName)[did]++;
  }

  /** Per object, what the session wrote and could not: its writes, a record written twice counted twice. */
  objects(): ObjectCounts[] {
    return [...this.byObject.values()].map((counts) => ({ ...counts }));
  }

  private of(objectApiName: string): ObjectCounts {
    const known = this.byObject.get(objectApiName);
    if (known) return known;
    const none = { objectApiName, created: 0, updated: 0, deleted: 0, failed: 0 };
    this.byObject.set(objectApiName, none);
    return none;
  }
}
