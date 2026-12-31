/**
 * The records that say which company others are about, and whom: an email or a
 * comment points at a case, a task at an opportunity, and has no lookup at an
 * account of its own. Their texts are read for the company of the account the
 * case or the opportunity is on, and for the people it points at.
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
  /** What tells of a field whether its object's records are people (`isPersonObject`), where the describe is at hand. */
  type?: string;
  createable?: boolean;
  updateable?: boolean;
  calculated?: boolean;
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

/** What a text hangs on and is about whom that is: a case, an opportunity, and no contact, about whom it is itself. */
const isHungOn = (objectApiName: string): boolean =>
  WITH_AN_ACCOUNT.has(objectApiName) && objectApiName !== 'Contact';

/** Whether a lookup names a contact or a lead. */
const isAtSomeone = ({ referenceTo }: PointingField): boolean =>
  referenceTo?.some((name) => name === 'Contact' || name === 'Lead') === true;

/**
 * The lookups that say which companies the texts of an object's records are
 * about, and whom beside those they point at themselves: {@link
 * lookupsAtCompanies}; those at what a text hangs on, whatever account or
 * person its record names, a task about someone on the case of another; and
 * that at the one custom object of an object that names nobody.
 */
export function lookupsThrough(fields: readonly PointingField[]): LookupAtACompany[] {
  const seen = fields.filter(({ queryable, referenceTo }) => queryable !== false && referenceTo);
  const namesSomeone = seen.some(isAtSomeone);
  const through = new Map(lookupsAtCompanies(seen).map(({ field, objects }) => [field, objects]));
  for (const { name, referenceTo } of seen) {
    const objects = (referenceTo ?? []).filter(
      (to) => isHungOn(to) || (!namesSomeone && referenceTo?.length === 1 && to.endsWith('__c')),
    );
    if (objects.length === 0) continue;
    through.set(name, [...new Set([...(through.get(name) ?? []), ...objects])]);
  }
  return [...through].map(([field, objects]) => ({ field, objects }));
}

/** The objects whose records say it for those of an object, a lookup at a time. */
export function objectsBetween(fields: readonly PointingField[]): string[][] {
  return lookupsThrough(fields).flatMap(({ objects }) => {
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

/** What is read of the records others point at, and by which lookups they do. */
export interface ReadThrough {
  leads: (fields: readonly PointingField[]) => readonly LookupAtACompany[];
  /** The lookups read of them, by their object. */
  lookups: (objectApiName: string, fields: readonly PointingField[]) => readonly string[];
}

/** The account alone. */
const THEIR_ACCOUNT: ReadThrough = {
  leads: lookupsAtCompanies,
  lookups: (_objectApiName, fields) => lookupsAtAccounts(fields),
};

/** Which accounts records are tied to: see the module's comment. */
export class AccountsOfRecords {
  /** The accounts of the records others point at, by the first fifteen characters of their ids. */
  private readonly through = new Map<string, readonly string[]>();

  /** @param what - What is read of them; their accounts alone when it is not given. */
  constructor(
    private readonly reads: CompaniesReads,
    private readonly what: ReadThrough = THEIR_ACCOUNT,
  ) {}

  /**
   * Read the accounts of the records `rows` point at, where their object has no lookup at one.
   *
   * @param fields - The object's fields.
   * @param rows - Its records, with the lookups that lead to them.
   * @returns The records read, each with its `Id` and its lookups at accounts,
   *   or those asked for, those lookups as their objects describe them, and the
   *   records whose accounts are not known.
   */
  async readFor(
    fields: readonly PointingField[],
    rows: readonly Row[],
  ): Promise<{ read: Row[]; by: PointingField[]; unseen: AccountsUnseen[] }> {
    if (this.through.size > HELD_MOST) this.through.clear();
    const wanted = new Map<string, Map<string, string>>();
    for (const { field, objects } of this.what.leads(fields)) {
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
    const by: PointingField[] = [];
    const unseen: AccountsUnseen[] = [];
    for (const [objectApiName, ids] of wanted) {
      const described = await this.reads.describe(objectApiName);
      const lookups = this.what.lookups(objectApiName, described?.fields ?? []);
      by.push(...(described?.fields ?? []).filter(({ name }) => lookups.includes(name)));
      for (const key of ids.keys()) this.through.set(key, []);
      // A custom object the org describes without one is on no account.
      const isUnknown =
        lookupsAtAccounts(described?.fields ?? []).length === 0 &&
        (!described || isAlwaysOnAnAccount(objectApiName));
      if (isUnknown) unseen.push({ objectApiName, ids: [...ids.values()], lookupShown: false });
      if (lookups.length === 0) continue;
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
      if (ids.size > 0 && !isUnknown) {
        unseen.push({ objectApiName, ids: [...ids.values()], lookupShown: true });
      }
    }
    return { read: given, by, unseen };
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
