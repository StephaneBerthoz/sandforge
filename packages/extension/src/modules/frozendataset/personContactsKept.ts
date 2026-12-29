/**
 * The contacts of the person accounts a reload's purge keeps.
 *
 * The platform writes a person account's contact with the account, and a load
 * names it among what it linked, never among what it created. The purge
 * deactivates what the loads created of an object the configuration declares
 * undeletable: over a person account it kept the account for its contact, and
 * left that contact active, unsaid. Run for real, two reloads left three
 * active customers of one name in the target, two of them of loads replaced.
 */

import type { DeclaredRecord } from './othersUnderKept.js';
import type { ReadUnder } from './undeletableHold.js';

const ACCOUNT = 'Account';
const CONTACT = 'Contact';

/** Picks, among the records read under what a purge keeps, the contacts to deactivate. */
export class PersonContactsKept {
  /** The id of each one's account, by the contact's id. */
  readonly accounts = new Map<string, string>();

  /**
   * @param writtenWithALoad - Whether the platform wrote the record of this
   *   key with one a load created. An org that does not say which contacts
   *   are a person account's has them told by it.
   * @param leftAlone - Whether the purge has nothing to do with it: planned
   *   already, a record the load under way matches, or one a reload
   *   deactivated, which someone brought back since if it is active.
   */
  constructor(
    private readonly writtenWithALoad: (key: string) => boolean,
    private readonly leftAlone: (key: string) => boolean,
  ) {}

  /** Take in one record read under a record the purge keeps. */
  see(record: DeclaredRecord, { id, under }: Pick<ReadUnder, 'id' | 'under'>): void {
    if (record.objectApiName !== CONTACT || under.objectApiName !== ACCOUNT) return;
    if (!record.active || this.leftAlone(record.key)) return;
    if (record.ofItsParent || this.writtenWithALoad(record.key)) this.accounts.set(id, under.id);
  }
}
