/**
 * What becomes of the relations between contacts and accounts
 * (`AccountContactRelation`, in an org with Contacts to Multiple Accounts) as
 * a rewind deletes accounts, and their contacts along with them.
 *
 * A relation goes to the recycle bin with its contact, and with its account.
 * But Salesforce refuses the delete of an account while one of its own
 * contacts holds a relation to another account: "You can't delete this
 * account because one or more of its direct contacts are related to other
 * accounts. Remove the indirect relationships, then try deleting the account
 * again." Told as going with its contact and never sent, such a relation had
 * the rewind of a seed's three accounts refused whole, live.
 *
 * So the accounts go in rounds: one whose contacts are related to others
 * goes once those others have, each relation with the account it names, which
 * brings it back. A relation is deleted on its own, before every account,
 * where no order frees its contact's: when the account it names stays, when
 * the accounts wait for each other, or past {@link ROUNDS} rounds. The
 * relation of a contact the rewind sends on its own holds nothing: the
 * contact's delete takes all of its relations along.
 *
 * The relations are those the checkpoint holds, and, of contacts or relations
 * it does not hold, those `relationsOutside.ts` reads.
 */

/** How many of the accounts `waiting` go in each round ({@link IndirectRelations.waiting}), the first ones first. */
export function accountsByRound(waiting: ReadonlyMap<string, number>): number[] {
  const counts: number[] = [];
  for (const round of waiting.values()) counts[round - 1] = (counts[round - 1] ?? 0) + 1;
  return Array.from(counts, (count) => count ?? 0);
}

/** A relation between a contact and an account, each by its key. */
export interface ContactRelation {
  contact: string;
  account: string;
}

/**
 * Rounds the accounts of one rewind wait in at most: each is a delete of its
 * own, with the reads of what hangs from its accounts.
 */
const ROUNDS = 5;

/**
 * The relations of the contacts that go along with their own account, to other
 * accounts. Every one of them is noted before the accounts are put in order
 * ({@link order}) and any is asked about.
 */
export class IndirectRelations {
  /** By the key of an account whose contacts go along, the others they are related to. */
  private readonly related = new Map<string, Set<string>>();
  /** By key, the round each account goes in; of those that wait for others, or are waited for. */
  private readonly rounds = new Map<string, number>();
  /** The accounts no order frees: they wait for each other, or for too many. */
  private readonly unordered = new Set<string>();

  /**
   * @param ownAccountOf - By key, the account a contact goes along with, its
   *   own; undefined for any other contact.
   * @param deleted - Whether the rewind deletes an account, by key.
   */
  constructor(
    private readonly ownAccountOf: (contact: string) => string | undefined,
    private readonly deleted: (account: string) => boolean,
  ) {}

  /** The account that `relation` holds, its contact's own; undefined when it holds none. */
  heldBy(relation: ContactRelation): string | undefined {
    const own = this.ownAccountOf(relation.contact);
    return own === relation.account ? undefined : own;
  }

  note(relation: ContactRelation): void {
    const own = this.heldBy(relation);
    if (own === undefined || !this.deleted(relation.account)) return;
    this.related.set(own, (this.related.get(own) ?? new Set()).add(relation.account));
  }

  /** Put in order the accounts of the relations noted. */
  order(): void {
    let waiting = [...this.related.keys()];
    for (let round = 1; round < ROUNDS && waiting.length > 0; round++) {
      const held = new Set(waiting);
      const free = waiting.filter((account) => ![...this.of(account)].some((to) => held.has(to)));
      if (free.length === 0) break;
      for (const account of free) this.rounds.set(account, round);
      waiting = waiting.filter((account) => !this.rounds.has(account));
    }
    for (const account of waiting) this.unordered.add(account);
    // The relations that tie those to each other deleted, they wait for the rest alone.
    for (const account of waiting) {
      const others = [...this.of(account)].filter((to) => !this.unordered.has(to));
      if (others.length === 0) continue;
      this.rounds.set(account, 1 + Math.max(...others.map((to) => this.rounds.get(to) ?? 0)));
    }
  }

  /**
   * Whether `relation` is deleted on its own, before the accounts: it holds
   * its contact's own, and the account it names stays, or is one no order
   * frees.
   */
  sentFirst(relation: ContactRelation): boolean {
    if (this.heldBy(relation) === undefined) return false;
    return !this.deleted(relation.account) || this.unordered.has(relation.account);
  }

  /** The accounts that wait for others to go, by key, each with its round. */
  waiting(): ReadonlyMap<string, number> {
    return this.rounds;
  }

  private of(account: string): ReadonlySet<string> {
    return this.related.get(account) ?? new Set();
  }
}
