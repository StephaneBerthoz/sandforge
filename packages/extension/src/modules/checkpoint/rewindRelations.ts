/**
 * What becomes of the relations between contacts and accounts
 * (`AccountContactRelation`, in an org with Contacts to Multiple Accounts) as
 * a rewind deletes contacts and accounts.
 *
 * A relation goes to the recycle bin with its contact, and with its account.
 * The one of a contact to its own account, the direct one, comes back with the
 * contact. One to another account comes back when the contact or that account
 * was deleted alone; both deleted, no order brings it back, the account first,
 * the contact first or both in one call (five of five, live). Told as going
 * with the account it names, which was to bring it back, three relations of a
 * rewind were lost, and its undo said the org was back as it was.
 *
 * And Salesforce refuses the delete of an account while one of its own
 * contacts holds a relation to another account: "You can't delete this
 * account because one or more of its direct contacts are related to other
 * accounts. Remove the indirect relationships, then try deleting the account
 * again." Told as going with its contact and never sent, such a relation had
 * the rewind of a seed's three accounts refused whole, live.
 *
 * So a relation to another account is deleted on its own, before every
 * account, when its contact goes along with its own account, or when the
 * account it names goes too: Undo couldn't bring it back, and the rewind asks
 * first. Of a contact the rewind sends on its own, whose other account stays,
 * the contact's delete takes it along, and its undelete brings it back.
 *
 * The relations are those the checkpoint holds, and, of contacts or relations
 * it does not hold, those `relationsOutside.ts` reads.
 */

/** A relation between a contact and an account, each by its key. */
export interface ContactRelation {
  contact: string;
  account: string;
}

/** A contact a rewind sends to the recycle bin. */
export interface ContactGoing {
  /** By key, the account it names, its own. */
  own: string | undefined;
  /** Whether it goes along with that account, never sent on its own. */
  along: boolean;
}

/**
 * Whether `relation` is deleted on its own, before the accounts, to stay in
 * the bin for good: see the module's comment.
 *
 * @param contact - What becomes of its contact; undefined for one that stays.
 * @param deleted - Whether the rewind deletes an account, by key.
 */
export function relationSentFirst(
  relation: ContactRelation,
  contact: ContactGoing | undefined,
  deleted: (account: string) => boolean,
): boolean {
  if (contact === undefined || contact.own === relation.account) return false;
  return contact.along || deleted(relation.account);
}
