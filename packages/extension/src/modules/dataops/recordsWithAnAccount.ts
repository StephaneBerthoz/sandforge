/**
 * The records that say which company others are about: an email or a comment
 * points at a case, a task at an opportunity, and has no lookup at an account
 * of its own. Their texts are read for the company of the account the case or
 * the opportunity is on.
 *
 * A record is tied to the accounts its lookups name, and where its object has
 * no lookup at one, to those of the records it points at. A run that writes
 * both holds the case with its account. One that leaves the cases out, or
 * copies some of them, reads whose they are here, by their ids: the subject
 * of an email said the name of the company in full.
 */

import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idKey, mayBeAnId } from './runNames.js';

type Row = Readonly<Record<string, unknown>>;

const ACCOUNT = 'Account';

/** What the id of an account begins with. */
const OF_AN_ACCOUNT = '001';

/** The most records whose accounts are held at once: past it, the next are read anew. */
const HELD_MOST = 100_000;

/** The standard objects with a lookup at an account, which says the company of what points at them, by what their ids begin with. */
const WITH_AN_ACCOUNT: ReadonlyMap<string, string> = new Map([
  ['Contact', '003'],
  ['Opportunity', '006'],
  ['Case', '500'],
  ['Contract', '800'],
  ['Order', '801'],
  ['Quote', '0Q0'],
]);

/** Whether every org ties the records of an object to an account: one that shows no lookup at it hides it. */
export const isAlwaysOnAnAccount = (objectApiName: string): boolean =>
  WITH_AN_ACCOUNT.has(objectApiName);

/** A field, as far as it says what its record points at. */
export interface PointingField {
  name: string;
  queryable?: boolean;
  referenceTo?: readonly string[] | null;
}

/** A lookup that says which company a record is tied to: at an account, or at a record that has one. */
export interface LookupAtACompany {
  field: string;
  objects: readonly string[];
}

/** The lookups of an object's records at accounts, by name. */
export function lookupsAtAccounts(fields: readonly PointingField[]): string[] {
  return fields.flatMap(({ name, queryable, referenceTo }) =>
    queryable !== false && referenceTo?.includes(ACCOUNT) ? [name] : [],
  );
}

/**
 * The lookups that say which companies an object's records are tied to: those
 * at accounts; and, of an object that has none of its own but one that names
 * records of many objects, "related to", those at records that have one, of
 * the standard objects or of the one custom object a lookup names.
 */
export function lookupsAtCompanies(fields: readonly PointingField[]): LookupAtACompany[] {
  const seen = fields.filter(({ queryable, referenceTo }) => queryable !== false && referenceTo);
  if (seen.some(({ referenceTo }) => referenceTo?.join() === ACCOUNT)) {
    return lookupsAtAccounts(seen).map((field) => ({ field, objects: [ACCOUNT] }));
  }
  return seen.flatMap(({ name, referenceTo }) => {
    const objects = (referenceTo ?? []).filter(
      (to) =>
        to === ACCOUNT ||
        WITH_AN_ACCOUNT.has(to) ||
        (referenceTo?.length === 1 && to.endsWith('__c')),
    );
    return objects.length > 0 ? [{ field: name, objects }] : [];
  });
}

/** The objects a record of an object may be tied to an account through, a lookup at a time; none for one with its own. */
export function objectsBetween(fields: readonly PointingField[]): string[][] {
  return lookupsAtCompanies(fields).flatMap(({ objects }) => {
    const between = objects.filter((name) => name !== ACCOUNT);
    return between.length > 0 ? [between] : [];
  });
}

/** How the records are read. */
export interface CompaniesReads {
  /** An object as the org describes it; undefined for one it refused to. */
  describe: (objectApiName: string) => Promise<{ fields: readonly PointingField[] } | undefined>;
  /** The records of `ids`, by the statement that asks for a part of them; none of a read the org refused. */
  rows: (
    objectApiName: string,
    ids: readonly string[],
    statement: (listed: string) => string,
  ) => Promise<readonly Row[]>;
  /** Whether the accounts of a record are held already, by the first fifteen characters of its id. */
  held?: (objectApiName: string, key: string) => boolean;
}

/** Records asked for whose accounts are not known, with whether the org shows their object's lookups at them. */
export interface AccountsUnseen {
  objectApiName: string;
  ids: readonly string[];
  lookupShown: boolean;
}

/** Which accounts records are tied to: see the module's comment. */
export class AccountsOfRecords {
  /** The accounts of the records others point at, by the first fifteen characters of their ids. */
  private readonly through = new Map<string, readonly string[]>();

  constructor(private readonly reads: CompaniesReads) {}

  /**
   * Read the accounts of the records `rows` point at, where their object has no lookup at one.
   *
   * @param fields - The object's fields.
   * @param rows - Its records, with {@link lookupsAtCompanies}.
   * @returns The records read, each with its `Id` and its lookups at accounts,
   *   and those whose accounts are not known.
   */
  async readFor(
    fields: readonly PointingField[],
    rows: readonly Row[],
  ): Promise<{ read: Row[]; unseen: AccountsUnseen[] }> {
    if (this.through.size > HELD_MOST) this.through.clear();
    const wanted = new Map<string, Map<string, string>>();
    for (const { field, objects } of lookupsAtCompanies(fields)) {
      for (const row of rows) {
        const id = row[field];
        if (!mayBeAnId(id) || this.through.has(idKey(id))) continue;
        const of = objects.find((name) => {
          const prefix = name === ACCOUNT ? OF_AN_ACCOUNT : WITH_AN_ACCOUNT.get(name);
          // The one custom object of its lookup.
          return prefix === undefined || id.startsWith(prefix);
        });
        if (of === undefined || of === ACCOUNT) continue;
        if (this.reads.held?.(of, idKey(id)) === true) continue;
        const ids = wanted.get(of) ?? new Map<string, string>();
        wanted.set(of, ids.set(idKey(id), id));
      }
    }
    const given: Row[] = [];
    const unseen: AccountsUnseen[] = [];
    for (const [objectApiName, ids] of wanted) {
      const described = await this.reads.describe(objectApiName);
      const lookups = lookupsAtAccounts(described?.fields ?? []);
      for (const key of ids.keys()) this.through.set(key, []);
      if (lookups.length === 0) {
        // A custom object the org describes without one is on no account.
        if (!described || isAlwaysOnAnAccount(objectApiName)) {
          unseen.push({ objectApiName, ids: [...ids.values()], lookupShown: false });
        }
        continue;
      }
      const select = ['Id', ...lookups.map(assertSoqlIdentifier)].join(', ');
      const from = assertSoqlIdentifier(objectApiName);
      const read = await this.reads.rows(
        objectApiName,
        [...ids.values()],
        (listed) => `SELECT ${select} FROM ${from} WHERE Id IN (${listed})`,
      );
      for (const row of read) {
        const key = idKey(String(row['Id']));
        ids.delete(key);
        const accounts = lookups.map((lookup) => row[lookup]).filter(mayBeAnId);
        this.through.set(key, accounts);
        given.push({
          Id: row['Id'],
          ...Object.fromEntries(lookups.map((lookup) => [lookup, row[lookup]])),
        });
      }
      if (ids.size > 0) unseen.push({ objectApiName, ids: [...ids.values()], lookupShown: true });
    }
    return { read: given, unseen };
  }

  /** The ids of the accounts a record is tied to, itself among them where it is one. */
  of(row: Row): string[] {
    const accounts = new Map<string, string>();
    for (const value of Object.values(row)) {
      if (!mayBeAnId(value)) continue;
      const tied = value.startsWith(OF_AN_ACCOUNT)
        ? [value]
        : (this.through.get(idKey(value)) ?? []);
      for (const id of tied) accounts.set(idKey(id), id);
    }
    return [...accounts.values()];
  }
}
