/**
 * The people the records of a Sync run that anonymizes point at, whether it
 * copies them or not (`PeoplePointedAt`): their names are read in the source,
 * and each is written in the texts under the pseudonym the run gives the same
 * value anywhere, so that a contact the run left out has in every text the
 * name their own record would have been given.
 *
 * A run writes each object as it reads it, an account before the case that
 * points at the contact its note names. One that reads whole objects so reads
 * ahead the names of every contact, lead, person account and user its records
 * may point at, where they fit in what a run keeps; a delta run, and what an
 * object's filter narrows, read them by their ids, with the rows that point at
 * them.
 *
 * Nothing of a name leaves it, as nothing leaves the names of the run.
 */

import type { SyncObjectConfig } from '@sandforge/shared';

import type { LookupOfTexts } from '../dataops/parentsOfTexts.js';
import {
  PeoplePointedAt,
  peopleReachedFrom,
  type PersonFields,
  type PointingField,
} from '../dataops/peoplePointedAt.js';
import { idKey, RUN_NAMES_MOST, type RunNames } from '../dataops/runNames.js';
import { nameFieldsOf } from '../forge/namesOfTheRun.js';
import { cursorPages, type PagedQuerySource } from '../forge/queryAllPages.js';
import { fieldHeldFor } from './FieldMapping.js';
import type { SyncAnonymizedField } from './syncAnonymization.js';

type Row = Readonly<Record<string, unknown>>;

/** A field, as the source describes it. */
export type SyncPeopleField = PointingField & { length?: number };

/** What the people are read through: the source's describes and its queries, counted by the run. */
export interface SyncPeopleSource extends PagedQuerySource<Record<string, unknown>> {
  describe(objectApiName: string): Promise<{ fields: readonly SyncPeopleField[] }>;
}

/** An object of the run, and its lookups by their target names. */
export interface PointingObject {
  config: SyncObjectConfig;
  lookups: readonly LookupOfTexts[];
}

/** What a run asks of the people its records point at. */
export interface SyncPeopleOf {
  names: Pick<RunNames, 'addPerson' | 'room' | 'leftOut'>;
  source: SyncPeopleSource;
  /** What the run writes in a field for a value. */
  written: (field: SyncAnonymizedField, value: unknown) => unknown;
  /** Told the object the source refused, or a person of which it did not give, and why. */
  refused: (objectApiName: string, err: unknown) => void;
  stopped: () => boolean;
}

/** The lookups of an object, by the source fields its records hold them in. */
const pointingFieldsOf = ({ config, lookups }: PointingObject): PointingField[] =>
  lookups.map(({ field, objects }) => ({
    name: fieldHeldFor(config.fieldMappings, field),
    referenceTo: objects,
  }));

/** The people of one run: see the module's comment. */
export class SyncPeople {
  private readonly people: PeoplePointedAt<SyncPeopleField>;

  /** The records a text about which may name someone the source did not give: see {@link lacks}. */
  private readonly lacking = new Set<string>();

  constructor(
    private readonly run: SyncPeopleOf,
    most: number = RUN_NAMES_MOST,
  ) {
    const { names, source, refused, stopped } = run;
    this.people = new PeoplePointedAt<SyncPeopleField>(
      {
        describe: async (objectApiName) => (await source.describe(objectApiName)).fields,
        query: async (soql) => {
          const rows: Row[] = [];
          for await (const page of cursorPages(source, soql)) rows.push(...page);
          return rows;
        },
        count: async (soql) => ((await source.query(soql)) as { totalSize?: number }).totalSize,
        users: true,
        take: (person, rows) => this.take(person, rows),
        room: () => names.room,
        leftOut: () => names.leftOut({ whole: ['LastName'] }),
        refused,
        stopped,
      },
      most,
    );
  }

  /** Note rows the run took the names of, as it reads them ahead. */
  hold(objectApiName: string, rows: readonly Row[]): void {
    this.people.hold(objectApiName, rows);
  }

  /** Note an object whose every record the source shows was held so. */
  holdTable(objectApiName: string): void {
    this.people.holdTable(objectApiName);
  }

  /** Note an object the source refused the names of, which the run has told. */
  gaveUp(objectApiName: string, err: unknown): void {
    this.people.gaveUp(objectApiName, err);
  }

  /** Whether names of records the run does not copy were read ahead. */
  get beyond(): boolean {
    return this.people.beyond;
  }

  /**
   * Read ahead the names of everyone the records of these objects may point
   * at, those of an object known whole aside.
   */
  async readAhead(objects: readonly PointingObject[]): Promise<void> {
    const reached = new Set(
      objects.flatMap((object) => [
        ...peopleReachedFrom(object.config.objectApiName, pointingFieldsOf(object), {
          users: true,
        }),
      ]),
    );
    for (const objectApiName of reached) await this.people.readWhole(objectApiName);
  }

  /** Read who rows of an object point at, those not known yet. */
  async readFor(object: PointingObject, rows: readonly Row[]): Promise<void> {
    await this.people.readFor(object.config.objectApiName, pointingFieldsOf(object), rows);
  }

  /**
   * Whether the texts of a row may name someone the source did not give: whom
   * it points at, or whom a record it points at does, a comment on a case.
   */
  lacks(object: PointingObject, row: Row): boolean {
    const id = row['Id'];
    const fields = pointingFieldsOf(object);
    const lacks =
      this.people.lacks(fields, row) ||
      fields.some(({ name }) => this.lacking.has(idKey(String(row[name] ?? ''))));
    if (lacks && typeof id === 'string') this.lacking.add(idKey(id));
    return lacks;
  }

  /** Take the names of people read, each under the pseudonym the run gives the value. */
  private take(
    { objectApiName, selected, unselected, described }: PersonFields<SyncPeopleField>,
    rows: readonly Row[],
  ): void {
    const { person } = nameFieldsOf({
      objectApiName,
      selected,
      unselected,
      fields: selected.map((name) => ({ name, type: 'string' })),
    });
    if (!person) return;
    const lengths = new Map(described.map(({ name, length }) => [name, length]));
    const made = (name: string, value: unknown): string | null => {
      const length = lengths.get(name);
      const generator = name === person.last ? 'lastName' : 'firstName';
      const now = this.run.written(
        { name, treatment: { generator }, ...(length !== undefined ? { length } : {}) },
        value,
      );
      return typeof now === 'string' && now !== '' ? now : null;
    };
    for (const row of rows) {
      const id = String(row['Id'] ?? '');
      const last = row[person.last];
      const middle = person.middle ? { middle: row[person.middle] } : {};
      for (const name of [person.first, ...(person.others ?? [])]) {
        this.run.names.addPerson(
          {
            id,
            first: row[name],
            last,
            ...middle,
            ...(name === person.first ? {} : { other: true as const }),
          },
          () => ({ first: made(name, row[name]), last: made(person.last, last) }),
        );
      }
    }
  }
}
