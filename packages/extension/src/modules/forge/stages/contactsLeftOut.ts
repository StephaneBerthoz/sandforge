/**
 * The contacts a run does not bring along for a relation alone: the target
 * would refuse the relation. A contact brought along goes in without the
 * account it names when that account is outside the run, and Salesforce takes
 * no relation of a contact without an account (`PrivateContacts`). Written all
 * the same, a person of another account stood in the target, tied to nothing.
 *
 * Not one the target may hold already: its write is then linked to the
 * target's own contact, whose account the relation goes in on. That is a run
 * that upserts, a contact that holds a value in a field the target keeps
 * unique, and one whose last name a contact of the target has, which a
 * duplicate rule may name. What an org will not say leaves the contact to be
 * sent, as before: one that ends alone is named as the run ends.
 */

import { CONTACT } from '../../../core/common/platformRecords.js';
import { idLists } from '../../dataops/RecordRemoval.js';

type Row = Readonly<Record<string, unknown>>;

/** The ids, or the names, one read asks by. */
const ASKED_PER_READ = 200;

/**
 * The most lists of contacts the relations of a run have read one by one from
 * the source to be told (`relationsRefused`): many times the parents a run
 * copies. A contact past them is copied as before.
 */
const LISTS_READ = 10;

/** The fields of a contact read to tell, with those the target keeps unique. */
const TOLD_BY = ['Id', 'AccountId', 'LastName'];

/** The most reads of the target that tell of so many contacts. */
export function readsToTellOf(contacts: number): number {
  return Math.min(LISTS_READ, Math.ceil(contacts / ASKED_PER_READ));
}

/** What of a run tells how it writes a contact, and whom it asks. */
export interface ContactsOfARun {
  readonly sourceOrgId: string;
  readonly targetOrgId: string;
  readonly config: {
    readonly upsertMode: 'auto' | 'off';
    readonly fieldExclusions: Readonly<Record<string, readonly string[]>>;
    readonly fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
  };
  readonly remapper: { get(sourceId: string): string | undefined };
}

/** What asks the orgs. */
export interface OrgsAsked {
  describeFields(
    orgId: string,
    objectApiName: string,
  ): Promise<ReadonlyArray<{ name: string; unique?: boolean }>>;
  queryRecords(orgId: string, soql: string): Promise<Record<string, unknown>[]>;
}

/** A text a row holds in `field`, none when empty. */
function textIn(row: Row | undefined, field: string): string | undefined {
  const value = row?.[field];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** One for a run: a last name is asked of its target once. */
export class ContactsLeftOut {
  /** Whether the target holds a contact of each last name asked, in lower case. */
  private readonly lastNames = new Map<string, boolean>();
  /** The lists of contacts read from the source so far. */
  private lists = 0;

  /**
   * Of `contacts`, those a relation is not to bring along, by source id, with
   * the account each names.
   *
   * @param contacts - The rows, given the target's unique fields: with those,
   *   where the source has them, and {@link TOLD_BY}.
   * @param comes - Whether an account is in the target before the contact.
   */
  async among(
    contacts: (unique: readonly string[]) => Promise<readonly Row[]>,
    comes: (accountId: string, contactId: string) => boolean,
    run: ContactsOfARun,
    orgs: OrgsAsked,
  ): Promise<ReadonlyMap<string, string>> {
    const { config } = run;
    const renamed = config.fieldMappings[CONTACT] ?? {};
    // The run says itself of an account it does not write under its own name.
    const writesTheAccount =
      !config.fieldExclusions[CONTACT]?.includes('AccountId') && renamed['AccountId'] === undefined;
    if (config.upsertMode === 'auto' || !writesTheAccount) return new Map();
    try {
      const unique = (await orgs.describeFields(run.targetOrgId, CONTACT)).flatMap((field) =>
        field.unique ? [field.name] : [],
      );
      if (Object.values(renamed).some((to) => to === 'AccountId' || unique.includes(to))) {
        return new Map();
      }
      const without = (await contacts(unique)).flatMap((row) => {
        const id = textIn(row, 'Id');
        const account = textIn(row, 'AccountId');
        if (id === undefined || account === undefined || comes(account, id)) return [];
        if (unique.some((field) => (row[field] ?? '') !== '')) return [];
        return [{ id, account, name: textIn(row, 'LastName') }];
      });
      await this.askLastNames(
        without.flatMap(({ name }) => (name === undefined ? [] : [name])),
        run,
        orgs,
      );
      return new Map(
        without
          .filter(({ name }) => this.lastNames.get(name?.toLowerCase() ?? '') !== true)
          .map(({ id, account }) => [id, account]),
      );
    } catch {
      return new Map();
    }
  }

  /**
   * Of relations about to have their missing parents copied, those whose
   * contact is not to be, and those contacts: read from the source with the
   * account each names, which comes when the run holds it in the target or
   * copies it first, for the relation of the two.
   */
  async relationsRefused<T extends Row>(
    relations: readonly T[],
    run: ContactsOfARun,
    orgs: OrgsAsked,
  ): Promise<{ relations: ReadonlySet<T>; contacts: ReadonlyMap<string, string> }> {
    const missing = new Set<string>();
    /** Per contact, the accounts its relations here name. */
    const accountsOf = new Map<string, Set<string>>();
    for (const row of relations) {
      const contact = textIn(row, 'ContactId');
      const account = textIn(row, 'AccountId');
      if (contact === undefined || run.remapper.get(contact) !== undefined) continue;
      missing.add(contact);
      if (account !== undefined) {
        accountsOf.set(contact, (accountsOf.get(contact) ?? new Set<string>()).add(account));
      }
    }
    const lists = idLists([...missing], ASKED_PER_READ).slice(0, LISTS_READ - this.lists);
    if (lists.length === 0) return { relations: new Set(), contacts: new Map() };
    const contacts = await this.among(
      async (unique) => {
        const held = new Set(
          (await orgs.describeFields(run.sourceOrgId, CONTACT)).map(({ name }) => name),
        );
        const columns = [...new Set([...TOLD_BY, ...unique])].filter((name) => held.has(name));
        const rows: Row[] = [];
        for (const list of lists) {
          this.lists++;
          rows.push(
            ...(await orgs.queryRecords(
              run.sourceOrgId,
              `SELECT ${columns.join(', ')} FROM ${CONTACT} WHERE Id IN (${list})`,
            )),
          );
        }
        return rows;
      },
      (account, contact) =>
        run.remapper.get(account) !== undefined || accountsOf.get(contact)?.has(account) === true,
      run,
      orgs,
    );
    return {
      relations: new Set(relations.filter((row) => contacts.has(textIn(row, 'ContactId') ?? ''))),
      contacts,
    };
  }

  /** Learn which of `names` a contact of the target has. */
  private async askLastNames(
    names: readonly string[],
    run: ContactsOfARun,
    orgs: OrgsAsked,
  ): Promise<void> {
    // As the target compares them: whatever their case.
    const asked = new Map(names.map((name) => [name.toLowerCase(), name]));
    const unknown = [...asked].flatMap(([key, name]) => (this.lastNames.has(key) ? [] : [name]));
    for (const list of idLists(unknown, ASKED_PER_READ)) {
      const rows = await orgs.queryRecords(
        run.targetOrgId,
        `SELECT LastName FROM ${CONTACT} WHERE LastName IN (${list}) GROUP BY LastName`,
      );
      for (const row of rows) {
        const name = textIn(row, 'LastName');
        if (name !== undefined) this.lastNames.set(name.toLowerCase(), true);
      }
    }
    for (const key of asked.keys()) if (!this.lastNames.has(key)) this.lastNames.set(key, false);
  }
}
