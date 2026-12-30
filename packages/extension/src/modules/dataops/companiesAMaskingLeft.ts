/**
 * The companies the texts a masking redacted are to name no more, looked for
 * in the records its verification reads again: those of the accounts it
 * masked, by the names it kept before it wrote, and, of a masking that replaces
 * the recognized personal fields, those of the accounts the records are tied
 * to and it left as they are, read in the org with whom the records point at
 * (`PeopleAMaskingLeft`); and the one a field of the record itself named,
 * where the masking wrote over it.
 *
 * Which records a company is looked for in, and by which words, is what the
 * masking reads them by (`CompaniesOfTheRows`): the texts of the records tied
 * to its account, its whole name, or the one without its legal form. A name
 * the text did not hold before the masking was written since, and is none it
 * left.
 *
 * It holds as many names as a run does. Those past it are looked for in no
 * text: where a record is tied to one, the verification says so, and is not
 * clean.
 */

import { PAST_THE_NAMES_HELD, type MaskingPeopleNotRead } from '@sandforge/shared';

import { RequestBoundError } from '../../core/connection/requestTally.js';
import { namesCompanyAsIs } from '../forge/companiesOfTheRun.js';
import { asATextNames } from './companyShortNames.js';
import type { KeptValues } from './keptPeople.js';
import { codeOf } from './maskingVerification.js';
import { pointingFieldsOf, type PeopleAMaskingLeft } from './peopleAMaskingLeft.js';
import { idLists } from './RecordRemoval.js';
import { AccountsOfRecords, lookupsAtCompanies } from './recordsWithAnAccount.js';
import { idKey, mayBeAnId, RUN_NAMES_MOST } from './runNames.js';
import type { KnownValue } from './textRedaction.js';

type Row = Readonly<Record<string, unknown>>;

const ACCOUNT = 'Account';

/** The accounts read from the kept values at a time. */
const KEPT_BATCH = 200;

/** The lookup a record read for its accounts holds them under. */
const AT_AN_ACCOUNT = [{ name: 'AccountId', referenceTo: [ACCOUNT] }];

/** A company as a text is read for it. */
const companyNamed = (original: string): KnownValue => ({
  original,
  masked: null,
  ...asATextNames(original),
});

/** How the records others point at are read in the org. */
export interface CompaniesAMaskingLeftReads {
  describe: (objectApiName: string) => Promise<unknown>;
  /** The records a statement by ids answers, those the org archived among them. */
  rows: (objectApiName: string, soql: string) => Promise<readonly unknown[]>;
  /** Whether one request more stays within the verification's bound. */
  hasRoom: () => boolean;
  /** Told that the bound left companies unread. */
  onBound: () => void;
}

/** The companies of a verified masking: see the module's comment. */
export class CompaniesAMaskingLeft {
  /** By the first fifteen characters of the account's id: more than one of an account renamed before it was masked. */
  private readonly companies = new Map<string, readonly KnownValue[]>();

  private readonly accounts: AccountsOfRecords;

  /** The accounts past the names it holds, by the first fifteen characters of their ids. */
  private readonly past = new Set<string>();

  /** Those of them records are tied to, and the objects of these records. */
  private readonly notHeld = { accounts: new Set<string>(), from: new Set<string>() };

  /** The objects the org refused, whose accounts the texts of others may name. */
  private readonly unread = new Map<string, MaskingPeopleNotRead>();

  /** The object whose records are read for the companies they are tied to. */
  private from = '';

  /**
   * @param everyone - Whether the texts are to name no company, whether the masking masked its account or not.
   * @param most - The names it holds at most.
   */
  constructor(
    private readonly org: CompaniesAMaskingLeftReads,
    private readonly everyone: boolean,
    private readonly most = RUN_NAMES_MOST,
  ) {
    this.accounts = new AccountsOfRecords({
      describe: (name) =>
        this.asked(name, async () => ({ fields: pointingFieldsOf(await org.describe(name)) })),
      rows: async (name, ids, statement) => {
        const rows: Row[] = [];
        for (const listed of idLists(ids)) {
          const read = await this.asked(name, () => org.rows(name, statement(listed)));
          if (!read) break;
          rows.push(...read.map((record) => (record ?? {}) as Row));
        }
        return rows;
      },
    });
  }

  /** Whether some company is to look for. */
  get areSought(): boolean {
    return this.everyone || this.companies.size > 0;
  }

  /** Take the companies accounts are, by their `Id` and the `Name` they had, no person among them. */
  take(accounts: Iterable<Row>): void {
    for (const { Id, Name, LastName } of accounts) {
      if (!mayBeAnId(Id) || typeof Name !== 'string' || Name.trim() === '' || LastName) continue;
      const key = idKey(Id);
      const taken = this.companies.get(key) ?? [];
      if (taken.length === 0 && this.companies.size >= this.most) this.past.add(key);
      else if (!taken.some(({ original }) => original === Name)) {
        this.companies.set(key, [...taken, companyNamed(Name)]);
      }
    }
  }

  /**
   * Take those of the accounts the masking masked, from the values it kept.
   *
   * @param held - Told each: it is not to read in the org.
   */
  async takeKept(
    kept: KeptValues,
    parts: ReadonlyArray<{ objectApiName: string; snapshotId: string }>,
    held: (objectApiName: string, id: string) => void,
  ): Promise<void> {
    for (const { objectApiName, snapshotId } of parts) {
      if (objectApiName.toLowerCase() !== 'account') continue;
      for await (const batch of (await kept(snapshotId, objectApiName, KEPT_BATCH)) ?? []) {
        this.take(batch);
        for (const { Id } of batch) if (mayBeAnId(Id)) held(ACCOUNT, Id);
      }
    }
  }

  /** The lookups an object's records are read with, for the companies their texts may name. */
  lookupsOf(described: unknown): string[] {
    if (!this.areSought) return [];
    return lookupsAtCompanies(pointingFieldsOf(described)).map(({ field }) => field);
  }

  /**
   * Read which accounts records are tied to, and the names of those the masking left.
   *
   * @param rows - The records as read back, with {@link lookupsOf}.
   * @param others - Reads those names, with the people of the records it has read already.
   */
  async readFor(
    objectApiName: string,
    described: unknown,
    rows: readonly Row[],
    others: Pick<PeopleAMaskingLeft, 'readFor'> | undefined,
  ): Promise<void> {
    if (!this.areSought) return;
    this.from = objectApiName;
    await this.accounts.readFor(pointingFieldsOf(described), rows);
    const tied = rows.flatMap((row) => this.accounts.of(row));
    await others?.readFor(
      objectApiName,
      { fields: AT_AN_ACCOUNT },
      tied.filter((id) => !this.companies.has(idKey(id))).map((AccountId) => ({ AccountId })),
    );
    for (const key of tied.map(idKey)) {
      if (!this.past.has(key)) continue;
      this.notHeld.accounts.add(key);
      this.notHeld.from.add(objectApiName);
    }
  }

  /**
   * The objects it could not read, through which the records lead to
   * companies, and the accounts past those it holds; nothing when it looked
   * for them all.
   */
  get notRead(): MaskingPeopleNotRead[] {
    const { accounts, from } = this.notHeld;
    if (accounts.size === 0) return [...this.unread.values()];
    const people = accounts.size;
    const past = { objectApiName: ACCOUNT, code: PAST_THE_NAMES_HELD, people, from: [...from] };
    return [...this.unread.values(), past];
  }

  /** What a read answers; undefined for one the org refuses, or the bound holds back. */
  private async asked<T>(objectApiName: string, read: () => Promise<T>): Promise<T | undefined> {
    if (this.unread.has(objectApiName)) return undefined;
    if (!this.org.hasRoom()) {
      this.org.onBound();
      return undefined;
    }
    try {
      return await read();
    } catch (err: unknown) {
      if (err instanceof RequestBoundError) this.org.onBound();
      else {
        this.unread.set(objectApiName, { objectApiName, code: codeOf(err), from: [this.from] });
      }
      return undefined;
    }
  }

  /**
   * Whether a text the masking redacted still names a company its record is tied to.
   *
   * @param own - What the fields of the record that name its company held, of those it wrote over.
   */
  leftIn(text: string, record: Row, before: unknown, own: readonly string[] = []): boolean {
    if (typeof before !== 'string') return false;
    const tied = this.areSought
      ? this.accounts.of(record).flatMap((id) => this.companies.get(idKey(id)) ?? [])
      : [];
    return [...tied, ...own.map(companyNamed)].some(
      (company) => namesCompanyAsIs(before, company) && namesCompanyAsIs(text, company),
    );
  }
}
