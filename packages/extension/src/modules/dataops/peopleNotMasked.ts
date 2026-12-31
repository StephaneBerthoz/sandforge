/**
 * The people the records of a masking that replaces the recognized personal
 * fields point at and that it does not mask: the contact of a case, where the
 * contacts are not among its objects or their record is past its filter; the
 * user who owns it. Their own record keeps their name in the org, and the
 * texts the run masks do not: each takes a made-up one there, the same in
 * every text of the run.
 *
 * They are read by the lookups of the records with a text and by the relations
 * that tie people to them (`PeoplePointedAt`), once each; and so are whom the
 * record a text is on points at, the contact of the case of a comment. An object the org
 * refuses, or someone it does not show, is told, and the masking goes on: the
 * run ends partial, naming it. A read that fails for a reason that may pass
 * fails the run instead, as the read of a page does, whose resume masks the
 * rows.
 */

import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import { cursorPages } from '../forge/queryAllPages.js';
import type { AnonymizationEngine } from './AnonymizationEngine.js';
import { throughArchive } from './archivedActivities.js';
import { isOtherFirstNameField } from './firstNameFields.js';
import {
  lookupsAtPeople,
  lookupsBetween,
  namedBetween,
  PEOPLE_OBJECTS,
  PeoplePointedAt,
  peopleReachedFrom,
  peopleThrough,
  relationsOf,
  type PersonFields,
  type PointingField,
} from './peoplePointedAt.js';
import {
  AccountsOfRecords,
  lookupsThrough,
  objectsBetween,
  type CompaniesReads,
} from './recordsWithAnAccount.js';
import type { RunNames } from './runNames.js';

type Row = Readonly<Record<string, unknown>>;

/** A field, as the org describes it. */
export type NotMaskedField = PointingField & { length?: number | null | undefined };

/** What it asks of the run and of the org. */
export interface PeopleNotMaskedReads {
  names: Pick<RunNames, 'addPerson' | 'room' | 'leftOut'>;
  describe: (objectApiName: string) => Promise<{ fields: readonly NotMaskedField[] }>;
  conn: PagedReads;
  engine: Pick<AnonymizationEngine, 'anonymizeAhead'>;
  /** Told each request it sent, by the object it read. */
  asked?: (objectApiName: string) => void;
  /** Told an object the org refused, or a person of it whose name it did not give, and why. */
  refused: (objectApiName: string, err: unknown) => void;
  /** Whether the run is to make no call more. */
  halted: () => boolean;
}

/** Thrown out of a read the run was stopped in. */
class Halted extends Error {}

/** The people a masking does not mask: see the module's comment. */
export class PeopleNotMasked {
  private readonly people: PeoplePointedAt<NotMaskedField>;

  /** A read that failed for a reason that may pass, once met. */
  private passing: { err: unknown } | undefined;

  constructor(
    private readonly reads: PeopleNotMaskedReads,
    most?: number,
  ) {
    const { names, describe, refused, halted } = reads;
    /** A read of the run, one that may pass by the next kept for {@link readFor} to throw. */
    const read = async <T>(ask: () => Promise<T>): Promise<T> => {
      try {
        return await ask();
      } catch (err: unknown) {
        if (!(err instanceof Halted) && mayPassByTheNextRun(err)) this.passing = { err };
        throw err;
      }
    };
    this.people = new PeoplePointedAt<NotMaskedField>(
      {
        describe: (name) => read(async () => (await describe(name)).fields),
        query: (soql) => read(() => this.rowsOf(soql)),
        users: true,
        take: (person, rows) => this.take(person, rows),
        room: () => names.room,
        leftOut: () => names.leftOut({ whole: ['LastName'] }),
        refused: (name, err) => {
          if (!this.passing && !(err instanceof Halted)) refused(name, err);
        },
        stopped: halted,
      },
      most,
    );
  }

  /** Note rows whose names the run takes as it masks them. */
  hold(objectApiName: string, rows: readonly Row[]): void {
    this.people.hold(objectApiName, rows);
  }

  /**
   * Read who rows point at, of those not known.
   *
   * @param rows - Their ids and their lookups at people.
   * @throws What failed a read, when it may be gone by the next run.
   */
  async readFor(
    objectApiName: string,
    fields: readonly NotMaskedField[],
    rows: readonly Row[],
  ): Promise<void> {
    await this.people.readFor(objectApiName, fields, rows);
    this.throwPassing();
  }

  /**
   * Read the people of ids, of those not known: whom the records that rows
   * hang on point at.
   *
   * @throws As {@link readFor} does.
   */
  async readNamed(ids: readonly unknown[]): Promise<void> {
    await this.people.readNamedBy(
      '',
      [{ name: 'who', referenceTo: PEOPLE_OBJECTS }],
      ids.map((who) => ({ who })),
    );
    this.throwPassing();
  }

  private throwPassing(): void {
    const { passing } = this;
    this.passing = undefined;
    if (passing && !this.reads.halted()) throw passing.err;
  }

  /** Every row a statement answers, no page asked for once the run is to stop. */
  private async rowsOf(soql: string): Promise<Row[]> {
    const { conn, asked, halted } = this.reads;
    const objectApiName = / FROM (\w+)/.exec(soql)?.[1] ?? '';
    const source = throughArchive(conn, objectApiName);
    const rows: Row[] = [];
    const pages = cursorPages<Record<string, unknown>>(
      {
        query: async (statement) => source.query<Record<string, unknown>>(statement),
        queryMore: async (locator) => {
          if (halted()) throw new Halted();
          return source.queryMore<Record<string, unknown>>(locator);
        },
      },
      soql,
    );
    try {
      for await (const page of pages) {
        rows.push(...page);
        asked?.(objectApiName);
      }
    } catch (err: unknown) {
      asked?.(objectApiName);
      throw err;
    }
    return rows;
  }

  /** Take the names of people read, each with the one made up for their record. */
  private take(
    { objectApiName, selected, described }: PersonFields<NotMaskedField>,
    rows: readonly Row[],
  ): void {
    const rules = selected.map((fieldApiName): DataOpsAnonymizationRule => {
      return { objectApiName, fieldApiName, method: 'fake', config: {} };
    });
    const lengths = new Map(
      described.flatMap(({ name, length }): Array<[string, number]> =>
        typeof length === 'number' && length > 0 ? [[name, length]] : [],
      ),
    );
    const others = selected.filter(isOtherFirstNameField);
    for (const row of rows) {
      const id = String(row['Id'] ?? '');
      let masked: Row | undefined;
      const written = (field: string): string | null => {
        masked ??= this.reads.engine.anonymizeAhead({ ...row }, rules, lengths);
        const value = masked[field];
        return typeof value === 'string' && value !== '' ? value : null;
      };
      const last = row['LastName'];
      for (const first of ['FirstName', ...others]) {
        this.reads.names.addPerson(
          {
            id,
            first: row[first],
            last,
            ...(first === 'FirstName' ? {} : { other: true as const }),
          },
          () => ({ first: written(first), last: written('LastName') }),
        );
      }
    }
  }
}

/**
 * About how many requests reading them sends for the rows of one statement,
 * past the one that reads their lookups: each relation of theirs, then the
 * people of each object, two hundred a lookup. It is no maximum: a relation
 * counts for one page, and whom it ties past two thousand, the members of a
 * campaign, takes more, which nothing counts before the run. What a run may
 * send holds those as every other (`RequestRoom`).
 *
 * @param masked - The objects whose every record the run masks: of whom a
 *   lookup names there, none is left to read.
 */
export function readsOfPeopleNotMasked(
  objectApiName: string,
  fields: readonly NotMaskedField[],
  masked: ReadonlySet<string>,
): number {
  const relations = relationsOf(objectApiName);
  const lookups = lookupsAtPeople(fields, true);
  const lists = [...peopleReachedFrom(objectApiName, fields, { users: true })].map((name) =>
    Math.max(
      relations.some(({ people }) => people.includes(name)) ? 1 : 0,
      masked.has(name)
        ? 0
        : lookups.filter(({ referenceTo }) => referenceTo?.includes(name)).length,
    ),
  );
  return lists.reduce((sum, each) => sum + each, relations.length);
}

/**
 * About how many requests reading whom the records two hundred others are on
 * point at takes: one an object they may be on, then the people of each, two
 * hundred a lookup.
 *
 * @param fieldsOf - The fields of an object; undefined for one the org refuses.
 */
export function readsOfPeopleThrough(
  fields: readonly NotMaskedField[],
  fieldsOf: (objectApiName: string) => readonly NotMaskedField[] | undefined,
): number {
  const between = new Map<string, ReturnType<typeof namedBetween>>();
  for (const name of new Set(objectsBetween(fields).flat())) {
    const named = namedBetween(name, fieldsOf(name) ?? [], WHOM);
    if (named.people.size > 0) between.set(name, named);
  }
  const people = [...peopleThrough(fields, between).values()];
  return people.reduce((sum, each) => sum + each, between.size);
}

/** Whom the records others are on are read for: the people, and no company. */
const WHOM = { users: true, companies: false };

/** The records others are on, read by their ids for whom they point at. */
export const parentsRead = (reads: CompaniesReads): AccountsOfRecords =>
  new AccountsOfRecords(reads, {
    leads: lookupsThrough,
    lookups: (objectApiName, fields) => lookupsBetween(objectApiName, fields, WHOM),
  });
