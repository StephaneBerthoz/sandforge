/**
 * The people a masking anonymized, read from the values it kept on this
 * machine before it wrote, and looked for in the texts of every record its
 * verification reads again.
 *
 * A verification looked for a person's full name in the texts of the record
 * it was masked on alone: the subject of a case naming the contact of another
 * record, an account's note naming one of its contacts, kept the name while
 * the verification read clean. Then it looked for a first and a last name in
 * that order, spelled as the record held them, in every record, and "MARTINEZ
 * Jeanne", "Jean Pierre Roy" for Jean-Pierre Roy and "Rémi a appelé" on
 * Rémi's own case still read clean. They are looked for as a copy in the mode
 * `everything` looks for the people of its run (`PeopleOfTheRun`):
 * - a full name in every text, its two names in either order, whatever the
 *   case, the accents, and the space or the hyphen between their words;
 * - a first name alone in the texts of its own record, and of those that
 *   point at it, the case of a contact: anyone else named so is nobody of the
 *   masking's.
 *
 * Held for the time of a verification, never written, said nor logged: what
 * comes out is which fields hold one, and how many records.
 */

import { aloneKeyOf, PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import { namesSomeoneWhole } from './everyPersonalField.js';
import { fullNameOf } from './runFullNames.js';
import { RUN_NAMES_MOST } from './runNames.js';
import { isOtherFirstNameField } from './shortTextRedaction.js';
import { EMAIL_IN_TEXT } from './textRedaction.js';

type Row = Readonly<Record<string, unknown>>;

/** The values a masking kept, `size` records at a time: `VerifyReads.kept`. */
export type KeptValues = (
  snapshotId: string,
  objectApiName: string,
  size: number,
) => Promise<AsyncIterable<readonly Row[]> | null>;

/** A link, whose words are its own. */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

/** A text without its addresses and its links: a kept address is looked for as one. */
const withoutAddresses = (text: string): string =>
  text.replace(EMAIL_IN_TEXT, ' | ').replace(LINK, ' | ');

/** The records read from the kept values at a time. */
const KEPT_BATCH = 200;

/** A record's value of a field, whatever the case of its name. */
function valueOf(row: Row, field: string): unknown {
  if (field in row) return row[field];
  const lower = field.toLowerCase();
  const key = Object.keys(row).find((name) => name.toLowerCase() === lower);
  return key === undefined ? undefined : row[key];
}

/** The people of a masking: see the module's comment. */
export class KeptPeople {
  private readonly people: PeopleOfTheRun;

  /** The objects whose records are people it holds the names of, in lower case. */
  private readonly persons = new Set<string>();

  /** @param most - The most people looked for so; those past it, by their first and last name in that order. */
  constructor(most: number = RUN_NAMES_MOST) {
    this.people = new PeopleOfTheRun(true, most);
  }

  /** Whether it holds no one. */
  get empty(): boolean {
    return this.people.size === 0;
  }

  /**
   * Take the names of one record's values: its full name, of a first and a
   * last name both among `fields`, by another first name of the person too,
   * the one they prefer, and each name whole among them (`namesSomeoneWhole`).
   *
   * @param fields - The fields the masking anonymized on the record, by API name.
   */
  takeFrom(objectApiName: string, row: Row, fields: readonly string[]): void {
    const id = String(valueOf(row, 'Id') ?? '');
    const names = [...new Set(fields)];
    const has = (field: string): boolean => names.some((name) => name.toLowerCase() === field);
    if (has('firstname') && has('lastname')) {
      const last = valueOf(row, 'LastName');
      const firsts = ['FirstName', ...names.filter(isOtherFirstNameField)];
      for (const first of firsts) {
        if (this.people.addPerson(id, valueOf(row, first), last) === undefined) continue;
        this.persons.add(objectApiName.toLowerCase());
      }
    }
    for (const field of names) {
      if (namesSomeoneWhole(objectApiName, field)) this.people.addWhole(id, valueOf(row, field));
    }
  }

  /**
   * The lookups of an object at the people it holds, as its describe gives
   * them: whom a record's texts are about.
   */
  lookupsOf(described: unknown): string[] {
    const fields = (described as { fields?: unknown } | null)?.fields;
    if (!Array.isArray(fields) || this.persons.size === 0) return [];
    return fields.flatMap((field: unknown) => {
      const { name, referenceTo } = (field ?? {}) as { name?: unknown; referenceTo?: unknown };
      if (typeof name !== 'string' || !Array.isArray(referenceTo)) return [];
      return referenceTo.some((to) => this.persons.has(String(to).toLowerCase())) ? [name] : [];
    });
  }

  /**
   * Whether a text of a record holds one of their names, but for the name the
   * record holds now, its first and last name as read back: that one is a
   * pseudonym, drawn from the names a masking writes. A sandbox masked before
   * holds such names, and a record that drew the one another record held read
   * as holding that record's.
   *
   * @param record - The record as read back, its Id and its lookups among it.
   * @param asWritten - The first and last name the masking kept of the record
   *   where its rules write them as they were: no name left.
   */
  heldIn(text: string, record: Row, asWritten?: { first: unknown; last: unknown }): boolean {
    const found = this.people.foundIn(withoutAddresses(text), record);
    if (found.size === 0) return false;
    const names = [
      { first: valueOf(record, 'FirstName'), last: valueOf(record, 'LastName') },
      ...(asWritten ? [asWritten] : []),
    ];
    for (const { first, last } of names) {
      for (const key of [fullNameOf(first, last), aloneKeyOf(first)]) {
        if (key !== undefined) found.delete(key);
      }
    }
    return found.size > 0;
  }
}

/**
 * The people a masking anonymized, from the values it kept: no request to the
 * org. An object no rule names takes the columns its values were kept in, as
 * its verification does.
 *
 * @param rulesOf - The fields the masking's rules name on an object.
 */
export async function keptPeople(
  kept: KeptValues,
  parts: ReadonlyArray<{ objectApiName: string; snapshotId: string }>,
  rulesOf: (objectApiName: string) => readonly string[],
): Promise<KeptPeople> {
  const people = new KeptPeople();
  for (const part of parts) {
    const ruled = rulesOf(part.objectApiName);
    const batches = await kept(part.snapshotId, part.objectApiName, KEPT_BATCH);
    if (!batches) continue;
    for await (const batch of batches) {
      for (const row of batch) {
        people.takeFrom(part.objectApiName, row, ruled.length > 0 ? ruled : Object.keys(row));
      }
    }
  }
  return people;
}
