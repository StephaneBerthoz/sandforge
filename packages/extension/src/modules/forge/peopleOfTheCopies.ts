/**
 * The people the source records of a verified clone point at, whether the run
 * copied them or not: their names, read in the source as the run reads them
 * (`PeoplePointedAt`), are looked for in the texts of every copy. With them,
 * where they are asked for, the companies of the accounts the records point at,
 * looked for in the texts tied to each (`CompaniesOfTheRun`), and those of the
 * records they point at that the run did not copy, an email's case, with whom
 * these point at.
 *
 * A verification knew the names of the records copied alone. A clone made
 * without its contacts kept, in a case's subject, the full name of the
 * contact the case is about, and was attested to hold no personal value.
 *
 * Someone whose name the source did not give is looked for nowhere: how many
 * they are, and of which copies, is the verification's to say
 * ({@link PeopleOfTheCopies.notRead}), and it is never clean then.
 */

import type { MaskingPeopleNotRead } from '@sandforge/shared';

import { askedAgain, mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import { RequestBoundError } from '../../core/connection/requestTally.js';
import { codeOf } from '../dataops/maskingVerification.js';
import { RECORDS_PER_CALL, readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import { isOtherFirstNameField } from '../dataops/firstNameFields.js';
import {
  PeoplePointedAt,
  holdsPeopleOrMay,
  lookupsAtPeople,
  peopleReachedFrom,
  type PointingField,
} from '../dataops/peoplePointedAt.js';
import { lookupsThrough } from '../dataops/recordsWithAnAccount.js';
import { aloneKeyOf, lastKeyOf, type PeopleOfTheRun } from './peopleOfTheRun.js';

type Row = Readonly<Record<string, unknown>>;

/** How a verification reads the people of its copies in the source. */
export interface PeopleOfTheCopiesRead {
  /** The fields of an object, as the source shows them. */
  describe: (objectApiName: string) => Promise<readonly PointingField[]>;
  /** What the source answers a statement, one page of it. */
  query: (soql: string) => Promise<{ totalSize: number; records: readonly unknown[] }>;
  /** The reads by Id of an object's records, those it archived among them. */
  byId: (objectApiName: string) => Pick<OrgSession, 'query'>;
  /** Whether the run looked for users: not one that kept the owners by name. */
  users: boolean;
  /** Take the companies of accounts the run did not copy, by their `Id` and their `Name`. */
  companies?: (accounts: readonly Row[]) => void;
  /**
   * Take the records it did not copy that others lead to a company through, by
   * their `Id` and their lookups.
   */
  tie?: (records: readonly Row[]) => void;
  /** Whether the companies of the records others are on are read elsewhere. */
  directOnly?: boolean;
  /** Whether one request more stays within the verification's bound. */
  hasRoom: () => boolean;
  /** Told that the bound left people unread. */
  onBound: () => void;
  stopped: () => boolean;
}

/** The people of the copies: see the module's comment. */
export class PeopleOfTheCopies {
  private readonly people: PeoplePointedAt;

  /** The names of those the run did not copy, by their keys: the two together, and each alone. */
  private readonly outside = new Set<string>();

  private readonly unread = new Map<string, MaskingPeopleNotRead>();

  /** The object whose records are read for whom they point at. */
  private from = '';

  constructor(
    private readonly names: Pick<PeopleOfTheRun, 'addPerson' | 'tie'>,
    private readonly org: PeopleOfTheCopiesRead,
  ) {
    this.people = new PeoplePointedAt(
      {
        describe: org.describe,
        query: (soql, onCut) => this.rowsOf(soql, onCut),
        users: org.users,
        before: () => this.hold(),
        take: ({ selected }, rows) => {
          for (const row of rows) this.take(selected, row);
        },
        ...(org.companies
          ? {
              companies: {
                take: org.companies,
                tie: (records: readonly Row[]) => {
                  names.tie(records);
                  org.tie?.(records);
                },
                ...(org.directOnly ? { directOnly: true } : {}),
                room: () => Infinity,
                leftOut: () => org.onBound(),
              },
            }
          : {}),
        // The bound of requests is what holds a verification.
        room: () => Infinity,
        leftOut: () => org.onBound(),
        refused: (objectApiName, err, count) => this.refused(objectApiName, err, count),
        stopped: org.stopped,
      },
      Infinity,
    );
  }

  /** Whether the records of an object may point at someone, or at what is on an account. */
  leadsToSomeone(objectApiName: string, fields: readonly PointingField[]): boolean {
    return (
      peopleReachedFrom(objectApiName, fields, this.org).size > 0 ||
      this.lookupsOf(fields).length > 0
    );
  }

  /** The lookups of an object at people and at companies, which {@link readFor} reads its records by. */
  lookupsOf(fields: readonly PointingField[]): string[] {
    const atPeople = lookupsAtPeople(fields, this.org.users).map(({ name }) => name);
    if (!this.people.looksBetween) return atPeople;
    return [...new Set([...atPeople, ...lookupsThrough(fields).map(({ field }) => field)])];
  }

  /**
   * Note the source records of an object the run copied: their names are read
   * with them.
   *
   * @param named - Whether the run anonymized their names: nobody is to look
   *   for where it wrote them as read.
   * @param companies - Whether it anonymized the companies they are.
   */
  copied(
    objectApiName: string,
    ids: readonly string[],
    named: boolean,
    companies: boolean = named,
  ): void {
    if (!holdsPeopleOrMay(objectApiName)) return;
    const rows = ids.map((Id) => ({ Id }));
    if (named) this.people.hold(objectApiName, rows);
    else this.people.holdWhole(objectApiName);
    if (objectApiName !== 'Account') return;
    if (companies) this.people.holdCompanies(rows);
    else this.people.lookForNoCompany();
  }

  /**
   * Read who records of an object point at.
   *
   * @param rows - The records, as the source holds them, with {@link lookupsOf}.
   */
  async readFor(
    objectApiName: string,
    fields: readonly PointingField[],
    rows: readonly Row[],
  ): Promise<void> {
    this.from = objectApiName;
    try {
      await this.people.readFor(objectApiName, fields, rows);
    } catch (err: unknown) {
      if (!(err instanceof RequestBoundError)) throw err;
      this.org.onBound();
    }
    // Whom the run copied is known, the bound come or not.
    this.names.tie(rows);
    this.org.tie?.(rows);
  }

  /**
   * Read who the copied records of an object point at, of one the
   * verification compares nothing of: described, then read by their ids.
   */
  async readForObject(objectApiName: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0 || this.org.stopped()) return;
    this.from = objectApiName;
    try {
      this.hold();
      const fields = await askedAgain(() => this.org.describe(objectApiName), this.org.stopped);
      if (!this.leadsToSomeone(objectApiName, fields)) return;
      const lookups = this.lookupsOf(fields);
      for (let at = 0; at < ids.length && !this.org.stopped(); at += RECORDS_PER_CALL) {
        const chunk = ids.slice(at, at + RECORDS_PER_CALL);
        let rows: Row[] = chunk.map((Id) => ({ Id }));
        if (lookups.length > 0) {
          this.hold();
          const reads = this.org.byId(objectApiName);
          rows = await askedAgain(
            () => readRecordsById(reads, objectApiName, lookups, chunk),
            this.org.stopped,
          );
        }
        await this.readFor(objectApiName, fields, rows);
      }
    } catch (err: unknown) {
      this.refused(objectApiName, err, 0);
    }
  }

  /** Whether a name, by its key, is of someone the run did not copy: what it wrote for them is on no copy. */
  isOutside(key: string): boolean {
    return this.outside.has(key);
  }

  /** Those whose name could not be read, by their object; undefined for none. */
  notRead(): { peopleNotRead?: MaskingPeopleNotRead[] } {
    if (this.unread.size === 0) return {};
    return {
      peopleNotRead: [...this.unread.values()].map((each) => ({
        ...each,
        from: [...each.from].sort(),
      })),
    };
  }

  private hold(): void {
    if (!this.org.hasRoom()) throw new RequestBoundError(0);
  }

  private take(selected: readonly string[], row: Row): void {
    const id = String(row['Id']);
    const last = row['LastName'];
    for (const field of ['FirstName', ...selected.filter(isOtherFirstNameField)]) {
      const first = row[field];
      const full = this.names.addPerson(id, first, last);
      for (const key of [full, aloneKeyOf(first), lastKeyOf(last)]) {
        if (key !== undefined) this.outside.add(key);
      }
    }
  }

  private refused(objectApiName: string, err: unknown, count: number): void {
    if (err instanceof RequestBoundError) {
      this.org.onBound();
      return;
    }
    const code = codeOf(err);
    // Those counted, and those a read refused would have named, are said apart.
    const key = `${objectApiName} ${code} ${count > 0 ? 'counted' : ''}`;
    const said = this.unread.get(key) ?? { objectApiName, code, from: [] };
    if (mayPassByTheNextRun(err)) said.mayPass = true;
    if (count > 0) said.people = (said.people ?? 0) + count;
    if (!said.from.includes(this.from)) said.from.push(this.from);
    this.unread.set(key, said);
  }

  /** The rows a statement answers in one request, those left for the next said. */
  private async rowsOf(soql: string, onCut: () => void): Promise<Row[]> {
    const { records, totalSize } = await this.org.query(soql);
    if (records.length < totalSize) onCut();
    return records.map((record) => (record ?? {}) as Row);
  }
}
