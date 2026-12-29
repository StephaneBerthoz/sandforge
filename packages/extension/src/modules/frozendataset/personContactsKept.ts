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
import type { PreviousLoad } from './types.js';
import type { ReadUnder } from './undeletableHold.js';

const ACCOUNT = 'Account';
const CONTACT = 'Contact';

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * The keys of the contacts the platform deletes with `accounts`, the person
 * accounts among them, as the loads that wrote those name each with its own.
 */
export function contactsGoneWith(
  loads: ReadonlyArray<Pick<PreviousLoad, 'mapping' | 'personContacts'>>,
  accounts: readonly string[],
): string[] {
  const going = new Set(accounts.map(recordKey));
  return loads.flatMap(({ mapping, personContacts = {} }) =>
    Object.entries(personContacts).flatMap(([contact, account]) => {
      const id = mapping.get(contact);
      return id !== undefined && going.has(recordKey(mapping.get(account) ?? ''))
        ? [recordKey(id)]
        : [];
    }),
  );
}

/** What the load under way found in the target, and the dataset's contacts that are a person account's. */
export interface MatchedContacts {
  /** The record found for each of the dataset's, by referenceId. */
  mapping: Map<string, string>;
  /** The referenceIds of those the load links rather than writes. */
  reused: Set<string>;
  /** The person accounts' contacts of the dataset, each with its account. */
  personContacts: ReadonlyMap<string, string>;
}

/** Picks, among the records read under what a purge keeps, the contacts to deactivate. */
export class PersonContactsKept {
  /** The id of each one's account, by the contact's id. */
  readonly accounts = new Map<string, string>();
  /** The contacts the load under way matched under a person account it writes again: see {@link unmatch}. */
  private readonly matchedAlone = new Set<string>();

  /**
   * @param writtenWithALoad - Whether the platform wrote the record of this
   *   key with one a load created. An org that does not say which contacts
   *   are a person account's has them told by it.
   * @param leftAlone - Whether the purge has nothing to do with it: planned
   *   already, or one a reload deactivated, which someone brought back since
   *   if it is active.
   * @param matchedAs - The referenceId the load under way matched the record
   *   of this key for, when it did.
   * @param personContacts - The dataset's person accounts' contacts. Matched
   *   for one of them, a contact is picked all the same: its account is one
   *   the load does not find again, so the platform writes another contact
   *   with the account loaded in its place, and the load links that one. Kept
   *   for its own key, it stood active beside it, unsaid.
   */
  constructor(
    private readonly writtenWithALoad: (key: string) => boolean,
    private readonly leftAlone: (key: string) => boolean,
    private readonly matchedAs: (key: string) => string | undefined = () => undefined,
    private readonly personContacts: ReadonlyMap<string, string> = new Map(),
  ) {}

  /** Take in one record read under a record the purge keeps. */
  see(record: DeclaredRecord, { id, under }: Pick<ReadUnder, 'id' | 'under'>): void {
    if (record.objectApiName !== CONTACT || under.objectApiName !== ACCOUNT) return;
    if (!record.active || this.leftAlone(record.key)) return;
    if (!record.ofItsParent && !this.writtenWithALoad(record.key)) return;
    const matched = this.matchedAs(record.key);
    if (matched !== undefined && !this.personContacts.has(matched)) return;
    if (matched !== undefined) this.matchedAlone.add(matched);
    this.accounts.set(id, under.id);
  }

  /**
   * Take back what the load under way matched by the contacts picked: each
   * goes in with its account, as one no key found. Left in the mapping, a
   * contact whose account the target then refuses had what names it written
   * against the one the purge deactivated.
   */
  unmatch({ mapping, reused }: Pick<MatchedContacts, 'mapping' | 'reused'>): void {
    for (const referenceId of this.matchedAlone) {
      mapping.delete(referenceId);
      reused.delete(referenceId);
    }
  }
}
