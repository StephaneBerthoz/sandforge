/**
 * The companies the records of a masking are tied to, as its Redact rules read
 * their texts for them: the account of an opportunity named after it, the one
 * a contact works for, "Gérante de Quorvath Reliures".
 *
 * A Redact rule knew what its own record holds alone, then the people it
 * points at (`PeopleOfTheRows`): the texts kept the name of a company whose own
 * record the same run gave a made-up one. A record is tied to the accounts its
 * lookups name, and where its object has no lookup at one, to those of the
 * records it points at: an email or a comment to the account of its case. Each
 * is given the name the run writes on the account, and, in a masking that
 * replaces the recognized personal fields, a made-up one where the run leaves
 * the account as it is. The company a field of the record itself names, a
 * lead's, is looked for without its legal form too, as the others are.
 *
 * An account is read by its id with the name the org holds, so the texts go
 * before the accounts (`textsFirst`). Those of the people go after them, a
 * contact's title: the names the accounts had are held for them, as many as a
 * run holds, for the time of the run and never written, said nor logged. A run
 * resumed once its accounts are masked reads them in the values that were kept
 * (`accountsBefore.ts`). Where none were, where they no longer read whole, or
 * past the names a run holds, it does not know what the texts call those
 * accounts: it says so ({@link CompaniesOfTheRowsReads.lost}).
 */

import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier, assertSoqlWhere } from '../../core/common/soqlValidator.js';
import type { AccountsBefore } from './accountsBefore.js';
import type { AnonymizationEngine } from './AnonymizationEngine.js';
import { asATextNames, shortNameOf } from './companyShortNames.js';
import { everythingKindOf } from './everyPersonalField.js';
import { RECORD_NOT_VISIBLE } from './parentsOfTexts.js';
import { lookupsAtAccounts, type PointingField } from './peoplePointedAt.js';
import { idKey, mayBeAnId, RUN_NAMES_MOST } from './runNames.js';
import type { KnownValue, NamesAround } from './textRedaction.js';

type Row = Readonly<Record<string, unknown>>;

const ACCOUNT = 'Account';

/** What the id of an account begins with. */
const OF_AN_ACCOUNT = '001';

/** The most accounts, and the most records they are read through, held at once: past it, the next are read anew. */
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

/** A lookup that says which company a record is tied to: at an account, or at a record that has one. */
export interface LookupAtACompany {
  field: string;
  objects: readonly string[];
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

/**
 * About how many requests the companies of the rows of one statement take past
 * the read of their lookups: the records they are read through, an object each,
 * then the accounts.
 *
 * @param lists - How many times the accounts each lookup leads to are read.
 */
export function readsOfCompanies(
  fields: readonly PointingField[],
  lists: number,
): { through: number; accounts: number } {
  const lookups = lookupsAtCompanies(fields);
  const through = new Set(lookups.flatMap(({ objects }) => objects));
  through.delete(ACCOUNT);
  return { through: through.size, accounts: lookups.length * lists };
}

/** Whether a field names the company of its record in full words: a lead's, the one a web case gives. */
export const namesItsCompany = (fieldName: string): boolean =>
  everythingKindOf('', { name: fieldName, type: 'string' }) === 'company_name';

/**
 * What the texts of a record are read for, with the company one of its own
 * fields names: "Gérante de Quorvath Reliures" is the title of a lead whose
 * company is "Quorvath Reliures SARL", which was looked for whole alone.
 *
 * @param values - The record's values, each with the field it came from.
 */
export function withItsCompany(
  values: readonly KnownValue[],
  around: NamesAround | undefined,
): NamesAround | undefined {
  const companies = values.flatMap((value) => {
    const short =
      value.field !== undefined && namesItsCompany(value.field)
        ? shortNameOf(value.original)
        : undefined;
    return short === undefined ? [] : [{ ...value, short }];
  });
  if (companies.length === 0) return around;
  return around
    ? { ...around, companies: [...around.companies, ...companies] }
    : { companies, foundIn: () => [], withoutItsOwn: true };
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
   */
  async readFor(fields: readonly PointingField[], rows: readonly Row[]): Promise<void> {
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
        const ids = wanted.get(of) ?? new Map<string, string>();
        wanted.set(of, ids.set(idKey(id), id));
      }
    }
    for (const [objectApiName, ids] of wanted) {
      const lookups = lookupsAtAccounts((await this.reads.describe(objectApiName))?.fields ?? []);
      for (const key of ids.keys()) this.through.set(key, []);
      if (lookups.length === 0) continue;
      const select = ['Id', ...lookups.map(assertSoqlIdentifier)].join(', ');
      const from = assertSoqlIdentifier(objectApiName);
      const read = await this.reads.rows(
        objectApiName,
        [...ids.values()],
        (listed) => `SELECT ${select} FROM ${from} WHERE Id IN (${listed})`,
      );
      for (const row of read) {
        const accounts = lookups.map((lookup) => row[lookup]).filter(mayBeAnId);
        this.through.set(idKey(String(row['Id'])), accounts);
      }
    }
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

/** How the run masks the accounts, where it masks their names. */
export interface MaskedAccounts {
  select: string;
  where?: string | undefined;
  rulesOf: (row: Record<string, unknown>) => DataOpsAnonymizationRule[];
  lengths: ReadonlyMap<string, number>;
}

/** The rules that write over the name of a company, among those of an account. */
const overItsName = (rules: readonly DataOpsAnonymizationRule[]): DataOpsAnonymizationRule[] =>
  rules.filter(({ fieldApiName, method }) => fieldApiName === 'Name' && method !== 'redact');

/** Whether the filter of the accounts reads a field the run writes: one it masked may be out of it since. */
const readsWhatItWrites = ({ select, where = '' }: MaskedAccounts): boolean =>
  select
    .split(',')
    .map((field) => field.trim())
    .some((field) => field !== 'Id' && new RegExp(`\\b${field}\\b`, 'i').test(where));

/** Whether an object is the accounts, and rules write over their name. */
export function masksACompany(
  objectApiName: string,
  rules: ReadonlyArray<{ field: string; redacts: boolean }>,
): boolean {
  return (
    objectApiName.toLowerCase() === 'account' &&
    rules.some(({ field, redacts }) => !redacts && field.toLowerCase() === 'name')
  );
}

/** What it asks of the run. */
export interface CompaniesOfTheRowsReads extends CompaniesReads {
  engine: Pick<AnonymizationEngine, 'anonymizeAhead'>;
  /** How the run masks the names of the accounts; undefined where it does not. */
  masked: () => Promise<MaskedAccounts | undefined>;
  /** Whether the texts keep the name of no company, whether the run masks its account or not. */
  everyone: boolean;
  /** Told that the org did not give an account it was asked the name of, by a read it answered or not. */
  notGiven: (objectApiName: string, err: unknown) => void;
  /** The accounts masked before this run, which carries another on; undefined where none were. */
  before?: AccountsBefore | undefined;
  /** Told that a text is tied to an account whose name before it was masked is not known, and why. */
  lost: (why: string) => void;
}

/** A person, whose account is named after them: no company. */
const isAPerson = (row: Row): boolean =>
  row['IsPersonAccount'] === true || Boolean(row['LastName']);

/** A company as a text is read for it, by the name it had, and what is written of it. */
const companyNamed = (original: string, written: unknown): KnownValue => ({
  original,
  masked: typeof written === 'string' && written !== '' ? written : null,
  ...asATextNames(original),
});

/** The companies of a masking's records: see the module's comment. */
export class CompaniesOfTheRows {
  private readonly accounts: AccountsOfRecords;

  /** The companies of the accounts the run masks, as they were before; null for one whose name it leaves. */
  private readonly before = new Map<string, KnownValue | null>();

  /** Those read by their ids; null for one no text is read for. */
  private readonly read = new Map<string, KnownValue | null>();

  /** The names the accounts had before the run this one carries on masked them. */
  private was: Promise<ReadonlyMap<string, string>> | undefined;

  /** Those it masks that the run this one carries on may have masked already: named as they were, or not. */
  private readonly doubtful = new Set<string>();

  /** Why some of the names the accounts had are not known; undefined where they all are. */
  private lost: string | undefined;

  /** @param most - The names it holds of accounts at most, those of this run and those of the one it carries on apart. */
  constructor(
    private readonly reads: CompaniesOfTheRowsReads,
    private readonly most = RUN_NAMES_MOST,
  ) {
    this.accounts = new AccountsOfRecords(reads);
  }

  /** Whether the texts are read for companies. */
  async areSought(): Promise<boolean> {
    return this.reads.everyone || (await this.reads.masked()) !== undefined;
  }

  /** Take the companies of accounts the run is about to mask, for the texts it masks after them. */
  async take(objectApiName: string, rows: readonly Row[]): Promise<void> {
    if (objectApiName.toLowerCase() !== 'account') return;
    const masked = await this.reads.masked();
    if (!masked) return;
    const was = await this.namesBefore();
    for (const row of rows) {
      const id = row['Id'];
      if (!mayBeAnId(id) || this.before.has(idKey(id))) continue;
      if (this.before.size >= this.most) {
        this.lost ??= this.tooMany();
        return;
      }
      const key = idKey(id);
      const rules = overItsName(masked.rulesOf({ ...row }));
      this.before.set(key, this.companyOf(row, rules, masked, was.get(key)));
      if (this.reads.before?.again && !was.has(key) && !isAPerson(row)) this.doubtful.add(key);
    }
  }

  private tooMany(): string {
    return `a run holds the names of ${this.most} accounts at most`;
  }

  /** The names the accounts had before the run this one carries on, read once, no person's among them. */
  private namesBefore(): Promise<ReadonlyMap<string, string>> {
    this.was ??= (async () => {
      const was = new Map<string, string>();
      const { before } = this.reads;
      if (!before) return was;
      if (!before.kept) {
        this.lost ??= 'the run this one carries on kept no copy of them';
        return was;
      }
      try {
        for await (const batch of before.kept()) {
          for (const row of batch) {
            const { Id, Name } = row;
            if (!mayBeAnId(Id) || typeof Name !== 'string' || isAPerson(row)) continue;
            if (was.size >= this.most) {
              this.lost ??= this.tooMany();
              return was;
            }
            was.set(idKey(Id), Name);
          }
        }
      } catch (err: unknown) {
        this.lost ??= extractErrorMessage(err);
      }
      return was;
    })();
    return this.was;
  }

  /** The lookups of an object that say which companies its records are tied to. */
  async lookupsOf(objectApiName: string): Promise<string[]> {
    if (!(await this.areSought())) return [];
    const fields = (await this.reads.describe(objectApiName))?.fields ?? [];
    return lookupsAtCompanies(fields).map(({ field }) => assertSoqlIdentifier(field));
  }

  /** About how many requests the rows of one statement take, as {@link readsOfCompanies} says. */
  async readsPerBatch(objectApiName: string): Promise<number> {
    if (!(await this.areSought())) return 0;
    const fields = (await this.reads.describe(objectApiName))?.fields ?? [];
    const masked = await this.reads.masked();
    const besides = this.reads.everyone && (!masked || Boolean(masked.where?.trim()));
    // Of a run that carries on one that masked accounts, what those are named now.
    const asNamed = masked && this.reads.before?.kept ? 1 : 0;
    const lists = asNamed + (masked ? 1 : 0) + (besides ? 1 : 0);
    const { through, accounts } = readsOfCompanies(fields, lists);
    return through + accounts;
  }

  /**
   * The companies the texts of rows are read for, row by row.
   *
   * @param rows - The rows, with {@link lookupsOf}.
   */
  async of(objectApiName: string, rows: readonly Row[]): Promise<(row: Row) => KnownValue[]> {
    if (!(await this.areSought())) return () => [];
    const described = await this.reads.describe(objectApiName);
    await this.accounts.readFor(described?.fields ?? [], rows);
    await this.readAccounts(rows.flatMap((row) => this.accounts.of(row)));
    return (row) =>
      this.accounts.of(row).flatMap((id) => {
        const key = idKey(id);
        return this.before.get(key) ?? this.read.get(key) ?? [];
      });
  }

  /** Read the names of accounts not known: those the run masks, then, where every one is sought, the others. */
  private async readAccounts(ids: readonly string[]): Promise<void> {
    if (this.read.size > HELD_MOST) this.read.clear();
    const unknown = (): string[] =>
      [...new Map(ids.map((id) => [idKey(id), id]))]
        .filter(([key]) => !this.before.has(key) && !this.read.has(key))
        .map(([, id]) => id);
    const masked = await this.reads.masked();
    if (masked) await this.readMaskedBefore(unknown());
    const { lost } = this;
    const unsure = lost === undefined ? [] : unknown();
    /** The companies among those read now. */
    const companies = new Set<string>();
    const take = (row: Row, rules: readonly DataOpsAnonymizationRule[]): void => {
      const key = idKey(String(row['Id']));
      if (!isAPerson(row)) companies.add(key);
      this.read.set(key, this.companyOf(row, rules, masked));
    };
    let wanted = unknown();
    if (masked && wanted.length > 0) {
      const filter = masked.where?.trim() ? `(${assertSoqlWhere(masked.where.trim())}) AND ` : '';
      const read = await this.reads.rows(
        ACCOUNT,
        wanted,
        (listed) => `SELECT ${masked.select} FROM ${ACCOUNT} WHERE ${filter}Id IN (${listed})`,
      );
      for (const row of read) take(row, overItsName(masked.rulesOf({ ...row })));
    }
    wanted = unknown();
    if (wanted.length > 0 && this.reads.everyone && !(await this.readOthers(wanted, take))) return;
    const left = unknown();
    if (this.reads.everyone && left.length > 0) this.reads.notGiven(ACCOUNT, RECORD_NOT_VISIBLE);
    // Left as it is by the run, or not given: not asked for again.
    for (const id of left) this.read.set(idKey(id), null);
    if (lost === undefined) return;
    // Known by the name they have now, which is made up where they were masked;
    // or out of a filter that reads what was written over.
    const isUnknown =
      unsure.some((id) => companies.has(idKey(id))) ||
      ids.some((id) => this.doubtful.has(idKey(id))) ||
      (left.length > 0 &&
        !this.reads.everyone &&
        masked !== undefined &&
        readsWhatItWrites(masked));
    if (isUnknown) this.reads.lost(lost);
  }

  /**
   * Those the run this one carries on masked: named in the texts by what they
   * were, and by the name the org holds of them now where one is written.
   */
  private async readMaskedBefore(ids: readonly string[]): Promise<void> {
    const was = await this.namesBefore();
    const masked = ids.filter((id) => was.has(idKey(id)));
    if (masked.length === 0) return;
    const read = await this.reads.rows(
      ACCOUNT,
      masked,
      (listed) => `SELECT Id, Name FROM ${ACCOUNT} WHERE Id IN (${listed})`,
    );
    for (const { Id, Name } of read) {
      const key = idKey(String(Id));
      const original = was.get(key);
      // Not masked yet, or put back since: read as any other is.
      if (original === undefined || original === Name) continue;
      this.read.set(key, companyNamed(original, Name));
    }
  }

  /**
   * Read the names of accounts the run does not mask, each made up another.
   *
   * @returns False when the org refused to describe the accounts.
   */
  private async readOthers(
    wanted: readonly string[],
    take: (row: Row, rules: readonly DataOpsAnonymizationRule[]) => void,
  ): Promise<boolean> {
    const described = await this.reads.describe(ACCOUNT);
    if (!described) return false;
    const persons = described.fields.some(({ name }) => name === 'IsPersonAccount');
    const select = ['Id', 'Name', ...(persons ? ['IsPersonAccount'] : [])].join(', ');
    const read = await this.reads.rows(
      ACCOUNT,
      wanted,
      (listed) => `SELECT ${select} FROM ${ACCOUNT} WHERE Id IN (${listed})`,
    );
    const rule: DataOpsAnonymizationRule = {
      objectApiName: ACCOUNT,
      fieldApiName: 'Name',
      method: 'fake',
      config: {},
    };
    for (const row of read) take(row, [rule]);
    return true;
  }

  /** The company an account is, with what the run writes over its name; null for a person, or a name it keeps. */
  private companyOf(
    row: Row,
    rules: readonly DataOpsAnonymizationRule[],
    masked?: Pick<MaskedAccounts, 'lengths'>,
    name: unknown = row['Name'],
  ): KnownValue | null {
    if (rules.length === 0 || isAPerson(row)) return null;
    if (typeof name !== 'string' || name.trim() === '') return null;
    const ahead = this.reads.engine.anonymizeAhead({ ...row }, [...rules], masked?.lengths);
    return ahead['Name'] === name ? null : companyNamed(name, ahead['Name']);
  }
}
