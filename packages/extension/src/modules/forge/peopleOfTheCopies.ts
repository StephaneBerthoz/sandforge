/**
 * The people the source records of a verified clone point at, whether the run
 * copied them or not: their names, read in the source as the run reads them
 * (`PeoplePointedAt`), are looked for in the texts of every copy.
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

import { askedAgain } from '../../core/common/passingFailure.js';
import { RequestBoundError } from '../../core/connection/requestTally.js';
import { codeOf } from '../dataops/maskingVerification.js';
import { RECORDS_PER_CALL, readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import { isOtherFirstNameField } from '../dataops/firstNameFields.js';
import {
  PeoplePointedAt,
  PEOPLE_OBJECTS,
  PEOPLE_PER_PAGE,
  lookupsAtPeople,
  peopleReachedFrom,
  type PointingField,
} from '../dataops/peoplePointedAt.js';
import type { PeopleOfTheRun } from './peopleOfTheRun.js';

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
  /** Whether one request more stays within the verification's bound. */
  hasRoom: () => boolean;
  /** Told that the bound left people unread. */
  onBound: () => void;
  stopped: () => boolean;
}

/** The people of the copies: see the module's comment. */
export class PeopleOfTheCopies {
  private readonly people: PeoplePointedAt;

  /** The names of those the run did not copy, by their keys. */
  private readonly outside = new Set<string>();

  private readonly unread = new Map<string, MaskingPeopleNotRead>();

  /** The object whose records are read for whom they point at. */
  private from = '';

  constructor(
    private readonly names: Pick<PeopleOfTheRun, 'addPerson'>,
    private readonly org: PeopleOfTheCopiesRead,
  ) {
    this.people = new PeoplePointedAt(
      {
        describe: org.describe,
        query: (soql) => this.everyRowOf(soql),
        users: org.users,
        before: () => this.hold(),
        take: ({ selected }, rows) => {
          for (const row of rows) this.take(selected, row);
        },
        // The bound of requests is what holds a verification.
        room: () => Infinity,
        leftOut: () => org.onBound(),
        refused: (objectApiName, err, count) => this.refused(objectApiName, err, count),
        stopped: org.stopped,
      },
      Infinity,
    );
  }

  /** Whether the records of an object may point at someone. */
  leadsToSomeone(objectApiName: string, fields: readonly PointingField[]): boolean {
    return peopleReachedFrom(objectApiName, fields, this.org).size > 0;
  }

  /** The lookups of an object at people, which {@link readFor} reads its records by. */
  lookupsOf(fields: readonly PointingField[]): string[] {
    return lookupsAtPeople(fields, this.org.users).map(({ name }) => name);
  }

  /**
   * Note the source records of an object the run copied: their names are read
   * with them.
   *
   * @param named - Whether the run anonymized their names: nobody is to look
   *   for where it wrote them as read.
   */
  copied(objectApiName: string, ids: readonly string[], named: boolean): void {
    if (!PEOPLE_OBJECTS.includes(objectApiName)) return;
    if (named) {
      this.people.hold(
        objectApiName,
        ids.map((Id) => ({ Id })),
      );
    } else this.people.holdWhole(objectApiName);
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
    const keys = selected
      .filter((name) => name === 'FirstName' || isOtherFirstNameField(name))
      .map((name) => this.names.addPerson(id, row[name], last));
    for (const key of keys) if (key !== undefined) this.outside.add(key);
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
    if (count > 0) said.people = (said.people ?? 0) + count;
    if (!said.from.includes(this.from)) said.from.push(this.from);
    this.unread.set(key, said);
  }

  /** Every row of a statement by ids, past the first page of its answer: an account may have thousands of contacts. */
  private async everyRowOf(soql: string): Promise<Row[]> {
    const rows: Row[] = [];
    let after: string | undefined;
    for (;;) {
      if (after !== undefined) this.hold();
      const past = after === undefined ? '' : ` AND Id > '${after}'`;
      const { records, totalSize } = await this.org.query(
        `${soql}${past} ORDER BY Id LIMIT ${PEOPLE_PER_PAGE}`,
      );
      for (const record of records) rows.push((record ?? {}) as Row);
      const last = rows[rows.length - 1]?.['Id'];
      const isWhole = records.length >= totalSize && totalSize < PEOPLE_PER_PAGE;
      if (isWhole || records.length === 0 || typeof last !== 'string') return rows;
      after = last;
    }
  }
}
