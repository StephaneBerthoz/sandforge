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
 * The words that may be one of their names or a sentence's are said apart, for
 * someone to read ({@link KeptPeople.doubtsIn}).
 *
 * A sandbox masked before holds made-up names, and the masking verified gives
 * those one record held to another: "Robin Hale" in the subject of a case read
 * as left there, the name of a contact before the masking and of the case's own
 * since. What each record read back is named now is kept too, to set those
 * aside ({@link KeptPeople.isLeft}).
 *
 * Held for the time of a verification, never written, said nor logged: what
 * comes out is which fields hold one, and how many records.
 */

import { aloneKeyOf, PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import { namesSomeoneWhole } from './everyPersonalField.js';
import { fullNameOf, nameKeyOf } from './runFullNames.js';
import { idKey, mayBeAnId, RUN_NAMES_MOST } from './runNames.js';
import { isOtherFirstNameField } from './firstNameFields.js';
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

/** What a text is read beside: see {@link KeptPeople.foundIn}. */
export interface TextRead {
  /** The first and last name the masking kept of the record, where its rules write them as they were: no name left. */
  asWritten?: { first: unknown; last: unknown };
  /** The text as the masking kept it, where it wrote the field. */
  before?: unknown;
}

/** The names of the masking's people a text holds, by their keys, and what tells whether they were left there. */
export interface NamesFound {
  /** Those the text did not hold before the masking, where it kept the text, or may not have. */
  since: readonly string[];
  /** Those it held already: left, whoever has them now. */
  before: readonly string[];
  /** Whether the masking kept the text as it was. */
  wrote: boolean;
  /** The records it points at, by the first fifteen characters of their ids. */
  about: readonly string[];
}

/** The keys a person of a record is looked for by, of each first name the record holds. */
function namesOf(row: Row): Set<string> {
  const last = valueOf(row, 'LastName');
  const firsts = ['FirstName', ...Object.keys(row).filter(isOtherFirstNameField)];
  return new Set(
    firsts.flatMap((field) => {
      const first = valueOf(row, field);
      return [fullNameOf(first, last), aloneKeyOf(first)].filter((key) => key !== undefined);
    }),
  );
}

/** The people of a masking: see the module's comment. */
export class KeptPeople {
  private readonly people: PeopleOfTheRun;

  /** What the people read back are named since the masking, by the first fifteen characters of their ids. */
  private readonly now = new Map<string, ReadonlySet<string>>();

  /** Every full name it wrote on a record read back, and the first name of each. */
  private readonly given = new Set<string>();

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

  /** Whether records of an object are among those people. */
  holds(objectApiName: string): boolean {
    return this.persons.has(objectApiName.toLowerCase());
  }

  /**
   * Take what a record is named now, as read back: a made-up name, in the
   * fields the masking wrote.
   *
   * @param written - The fields it changed on the record, by API name.
   */
  readBack(objectApiName: string, row: Row, written: readonly string[]): void {
    const wrote = new Set(written.map((field) => field.toLowerCase()));
    if (this.holds(objectApiName) && (wrote.has('firstname') || wrote.has('lastname'))) {
      const names = namesOf(row);
      this.now.set(idKey(String(valueOf(row, 'Id') ?? '')), names);
      const full = fullNameOf(valueOf(row, 'FirstName'), valueOf(row, 'LastName'));
      if (full !== undefined) this.give(full);
    }
    for (const field of written) {
      const whole = namesSomeoneWhole(objectApiName, field)
        ? nameKeyOf(valueOf(row, field))
        : undefined;
      if (whole !== undefined) this.give(whole);
    }
  }

  /** Note a full name it wrote, and its first name: a text that names someone calls them by it after. */
  private give(full: string): void {
    this.given.add(full);
    const alone = aloneKeyOf(full.split(' ')[0]);
    if (alone !== undefined) this.given.add(alone);
  }

  /**
   * The names of theirs a text of a record holds, but for the name the record
   * holds now, its first and last name as read back; undefined when it holds
   * none. Whether they were left is said once every person is read back
   * ({@link isLeft}).
   *
   * @param record - The record as read back, its Id and its lookups among it.
   */
  foundIn(text: string, record: Row, read: TextRead = {}): NamesFound | undefined {
    return this.namesIn(this.people.foundIn(withoutAddresses(text), record), record, read);
  }

  /**
   * The names of theirs a text of a record may hold, where its words say
   * something else as well: "please mark stone". Read as {@link foundIn}
   * reads those it holds, and left as those are: for someone to look at, and
   * no value left.
   */
  doubtsIn(text: string, record: Row, read: TextRead = {}): NamesFound | undefined {
    return this.namesIn(this.people.doubtsIn(withoutAddresses(text), record), record, read);
  }

  /** What tells whether the names found in a text were left there, those set aside that it holds now. */
  private namesIn(found: Set<string>, record: Row, read: TextRead): NamesFound | undefined {
    if (found.size === 0) return undefined;
    for (const key of namesOf(record)) found.delete(key);
    const { asWritten } = read;
    if (asWritten) {
      for (const key of [
        fullNameOf(asWritten.first, asWritten.last),
        aloneKeyOf(asWritten.first),
      ]) {
        if (key !== undefined) found.delete(key);
      }
    }
    if (found.size === 0) return undefined;
    const wrote = typeof read.before === 'string';
    const before = wrote ? withoutAddresses(read.before as string) : '';
    const held = wrote
      ? new Set([
          ...this.people.foundIn(before, record),
          ...this.people.doubtsIn(before, record),
        ])
      : new Set<string>();
    return {
      since: [...found].filter((key) => !held.has(key)),
      before: [...found].filter((key) => held.has(key)),
      wrote,
      about: Object.values(record).filter(mayBeAnId).map(idKey),
    };
  }

  /**
   * Whether one of the names found in a text was left there: one it held
   * before the masking; or one it did not that is neither the name written on
   * a person its record points at nor, in a text the masking wrote, a name it
   * wrote anywhere.
   */
  isLeft({ since, before, wrote, about }: NamesFound): boolean {
    if (before.length > 0) return true;
    return since.some(
      (key) => !(wrote && this.given.has(key)) && !about.some((id) => this.now.get(id)?.has(key)),
    );
  }

  /** Whether a text holds a name left there, as far as the people read back tell. */
  heldIn(text: string, record: Row, read?: TextRead): boolean {
    const found = this.foundIn(text, record, read);
    return found !== undefined && this.isLeft(found);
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
