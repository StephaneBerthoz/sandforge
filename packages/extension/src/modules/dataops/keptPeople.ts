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
 * - a first or a last name alone in the texts of its own record, and of those
 *   that point at it, the case of a contact, "Lindqvist a rappelé"; and a last
 *   name after a civility, "Mme Lindqvist", in every text. Anywhere else,
 *   anyone named so is nobody of the masking's.
 * A record of an object an admin added is someone where its own fields say so,
 * by its `Name` or by the fields of a first and of a last name.
 * The words that may be one of their names or a sentence's are said apart, for
 * someone to read ({@link KeptPeople.doubtsIn}). And a text the masking wrote
 * is read beside what it kept of it for the half of a name: a real first name
 * in front of a made-up last one is a name left (`halfNames.ts`).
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

import {
  aloneKeyOf,
  halvesSay,
  isALastKey,
  lastKeyOf,
  lastKeysOfWhole,
  PeopleOfTheRun,
} from '../forge/peopleOfTheRun.js';
import { namesSomeoneWhole } from './everyPersonalField.js';
import { fullNameOf, nameKeyOf } from './runFullNames.js';
import { lookupsThrough, type PointingField } from './recordsWithAnAccount.js';
import { idKey, nameWordsOf, RUN_NAMES_MOST } from './runNames.js';
import { isOtherFirstNameField } from './firstNameFields.js';
import { mayBePeople, type PersonObjectField } from './personObjects.js';
import { fieldsOfAPerson, type FieldsOfAPerson } from './personRecords.js';
import type { HalfName } from './halfNames.js';
import { LastNamesGiven } from './lastNamesGiven.js';
import { linksAndAddressesOf } from './textRedaction.js';

type Row = Readonly<Record<string, unknown>>;

/** The values a masking kept, `size` records at a time: `VerifyReads.kept`. */
export type KeptValues = (
  snapshotId: string,
  objectApiName: string,
  size: number,
) => Promise<AsyncIterable<readonly Row[]> | null>;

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
  /** How many names it wrote there for people it did not mask: as many of those come since are made up. */
  madeUp?: () => number;
}

/** The names of the masking's people a text holds, by their keys, and what tells whether they were left there. */
export interface NamesFound {
  /** Those the text did not hold before the masking, where it kept the text, or may not have. */
  since: readonly string[];
  /** Those it held already: left, whoever has them now. */
  before: readonly string[];
  /** Those it held and no longer holds. */
  gone: readonly string[];
  /** Whether the masking kept the text as it was. */
  wrote: boolean;
  /** The records it points at, and the people those do, by the first fifteen characters of their ids. */
  about: readonly string[];
  /** The words of a full name it held that may stand there alone, "Bonjour Isaure Perrin". */
  halves: readonly HalfName[];
}

/** The keys a person is looked for by: their two names together, and each alone. */
const keysOfAPerson = (first: unknown, last: unknown): string[] =>
  [fullNameOf(first, last), aloneKeyOf(first), lastKeyOf(last)].filter((key) => key !== undefined);

/**
 * The keys a person of a record is looked for by, of each first name the record holds.
 *
 * @param own - The fields that name them, on an object an admin added.
 */
function namesOf(row: Row, own?: FieldsOfAPerson): Set<string> {
  const last = valueOf(row, own?.last ?? 'LastName');
  const firsts = [own?.first ?? 'FirstName', ...Object.keys(row).filter(isOtherFirstNameField)];
  return new Set(firsts.flatMap((field) => keysOfAPerson(valueOf(row, field), last)));
}

/** The keys a person named by one field is looked for by: the two names together, and each alone. */
function keysOfAWhole(name: unknown): string[] {
  const full = nameKeyOf(name);
  const first = full === undefined ? undefined : aloneKeyOf(full.split(' ')[0]);
  return [full, first, ...lastKeysOfWhole(name)].filter((key) => key !== undefined);
}

/** The people of a masking: see the module's comment. */
export class KeptPeople {
  private readonly people: PeopleOfTheRun;

  /** What the people read back are named since the masking, by the first fifteen characters of their ids. */
  private readonly now = new Map<string, ReadonlySet<string>>();

  /** Every full name it wrote on a record read back, and the two names of each. */
  private readonly given = new Set<string>();

  /** The last names it wrote that are also someone's of the masking, and in place of which. */
  private readonly lasts = new LastNamesGiven();

  /** The objects whose records are people it holds the names of, in lower case. */
  private readonly persons = new Set<string>();

  /** Those of an admin whose records are people, which a masking of everything names anew, each with the fields that name them. */
  private readonly named = new Map<string, FieldsOfAPerson>();

  /**
   * @param most - The most people looked for so; those past it, by their first and last name in that order.
   * @param everyForm - Whether the masking read every form a text writes a
   *   name in, its links among them, and is verified so.
   */
  constructor(
    most: number = RUN_NAMES_MOST,
    private readonly everyForm = false,
  ) {
    // An address kept is looked for as one, and a link is another's words.
    this.people = new PeopleOfTheRun(true, most, { apart: linksAndAddressesOf, everyForm });
  }

  /** Whether it holds no one. */
  get empty(): boolean {
    return this.people.size === 0;
  }

  /**
   * Take the names of one record's values: its last name, when it is among
   * `fields`, with the first name beside it, by another first name of the
   * person too, the one they prefer, and each name whole among them
   * (`namesSomeoneWhole`).
   *
   * @param fields - The fields the masking anonymized on the record, by API name.
   * @returns Whether it anonymized the record's first and last name, or the
   *   fields that name whoever a record of an admin's object is.
   */
  takeFrom(objectApiName: string, row: Row, fields: readonly string[]): boolean {
    const id = String(valueOf(row, 'Id') ?? '');
    const names = [...new Set(fields)];
    const has = (field: string): boolean => names.some((name) => name.toLowerCase() === field);
    let isNamed = has('firstname') && has('lastname');
    if (has('lastname')) {
      const last = valueOf(row, 'LastName');
      const firsts = ['FirstName', ...names.filter(isOtherFirstNameField)];
      for (const first of firsts) this.people.addPerson(id, valueOf(row, first), last);
      if (lastKeyOf(last) !== undefined) this.persons.add(objectApiName.toLowerCase());
    }
    if (this.everyForm && mayBePeople(objectApiName)) this.noteByTheMasked(objectApiName, names);
    const own = this.named.get(objectApiName.toLowerCase());
    const { first, last, others = [], whole = [] } = own ?? {};
    isNamed ||= [last, ...whole].some((field) => field !== undefined && names.includes(field));
    if (last !== undefined && names.includes(last)) {
      for (const field of [first, ...others]) {
        const theirs = field === undefined ? undefined : valueOf(row, field);
        this.people.addPerson(id, theirs, valueOf(row, last));
      }
    }
    for (const field of names) {
      if (this.isWhole(objectApiName, field)) this.people.addWhole(id, valueOf(row, field));
    }
    return isNamed;
  }

  /** Note an object by the fields masked on its records, the same for one after another. */
  private noteByTheMasked(objectApiName: string, names: readonly string[]): void {
    const read = `${objectApiName} ${names.join(' ')}`;
    if (this.lastNoted === read) return;
    this.lastNoted = read;
    this.noteTheirName(
      objectApiName,
      names.map((name) => ({ name })),
    );
  }

  private lastNoted: string | undefined;

  /**
   * Note an object an admin added whose fields say its records are people,
   * named by two fields or by their `Name`: those masked, or all of them where
   * a describe is at hand, since a birthdate left as it was says so too.
   */
  noteTheirName(objectApiName: string, fields: readonly PersonObjectField[]): void {
    const object = objectApiName.toLowerCase();
    const own = this.named.has(object) ? undefined : fieldsOfAPerson(objectApiName, fields);
    if (!own) return;
    this.named.set(object, own);
    this.persons.add(object);
  }

  /** Whether a field holds a person's name whole. */
  private isWhole(objectApiName: string, field: string): boolean {
    return (
      namesSomeoneWhole(objectApiName, field) ||
      (field === 'Name' && this.named.has(objectApiName.toLowerCase()))
    );
  }

  /** Take the first and last name of someone the masking did not anonymize; their key, when it is a name. */
  addPerson(id: string, first: unknown, last: unknown): string | undefined {
    return this.people.addPerson(id, first, last);
  }

  /** Note the people records point at, for the texts of those that are on them, of a masking that read them so. */
  tie(records: Iterable<Row>): void {
    if (this.everyForm) this.people.tie(records);
  }

  /**
   * The lookups of an object at the people it holds, as its describe gives
   * them: whom a record's texts are about; and, of a masking that read whom
   * the record it is on points at, those at such a one.
   */
  lookupsOf(described: unknown): string[] {
    const fields = (described as { fields?: unknown } | null)?.fields;
    if (!Array.isArray(fields) || this.persons.size === 0) return [];
    const at = fields.flatMap((field: unknown): PointingField[] => {
      const { name, referenceTo } = (field ?? {}) as { name?: unknown; referenceTo?: unknown };
      if (typeof name !== 'string' || !Array.isArray(referenceTo)) return [];
      return [{ name, referenceTo: referenceTo.map(String) }];
    });
    const people = at.filter(({ referenceTo }) =>
      referenceTo?.some((to) => this.persons.has(to.toLowerCase())),
    );
    const through = this.everyForm ? lookupsThrough(at) : [];
    return [...new Set([...people.map(({ name }) => name), ...through.map(({ field }) => field)])];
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
   * @param before - The record's values as the masking kept them.
   */
  readBack(objectApiName: string, row: Row, written: readonly string[], before: Row = {}): void {
    const wrote = new Set(written.map((field) => field.toLowerCase()));
    const own = this.named.get(objectApiName.toLowerCase());
    const id = idKey(String(valueOf(row, 'Id') ?? ''));
    const wroteOne = (...fields: ReadonlyArray<string | undefined>): boolean =>
      fields.some((field) => field !== undefined && wrote.has(field.toLowerCase()));
    if (this.holds(objectApiName) && wroteOne('FirstName', 'LastName', own?.first, own?.last)) {
      const names = namesOf(row, own);
      this.now.set(id, names);
      const { first: firstField = 'FirstName', last: lastField = 'LastName' } = own ?? {};
      const last = lastKeyOf(valueOf(row, lastField));
      this.give(fullNameOf(valueOf(row, firstField), valueOf(row, lastField)), last);
      if (last !== undefined && this.people.has(last)) this.lasts.note(namesOf(before, own), last);
    }
    if (wrote.has('name') && own) {
      const names = keysOfAWhole(valueOf(row, 'Name'));
      this.now.set(id, new Set([...(this.now.get(id) ?? []), ...names]));
    }
    for (const field of written) {
      if (!this.isWhole(objectApiName, field)) continue;
      const value = valueOf(row, field);
      this.give(nameKeyOf(value), ...lastKeysOfWhole(value));
    }
  }

  /** Note a name it wrote, and each of the two alone: a text that names someone calls them by it after. */
  private give(full: string | undefined, ...lasts: ReadonlyArray<string | undefined>): void {
    for (const key of [full, full && aloneKeyOf(full.split(' ')[0]), ...lasts]) {
      if (key) this.given.add(key);
    }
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
    const { before, asWritten } = read;
    const halves =
      typeof before === 'string' ? this.halvesIn(text, before, record, asWritten) : undefined;
    return this.namesIn(this.people.foundIn(text, record), record, read, halves);
  }

  /** The halves of their names, but for the words of the name the record holds now, or that its rules write as it was. */
  private halvesIn(
    text: string,
    before: string,
    record: Row,
    asWritten: TextRead['asWritten'],
  ): HalfName[] {
    const halves = this.people.halvesIn(text, before, record);
    if (halves.length === 0) return halves;
    const its = [valueOf(record, 'FirstName'), valueOf(record, 'LastName')];
    const names = [...its, asWritten?.first, asWritten?.last];
    const words = new Set(
      names.flatMap((name) => (typeof name === 'string' ? nameWordsOf(name).split(' ') : [])),
    );
    return halves.filter(({ word }) => !words.has(nameWordsOf(word)));
  }

  /**
   * The names of theirs a text of a record may hold, where its words say
   * something else as well, "please mark stone", or where a link holds them.
   * Read as {@link foundIn} reads those it holds, and left as those are: for
   * someone to look at, and no value left.
   */
  doubtsIn(text: string, record: Row, read: TextRead = {}): NamesFound | undefined {
    return this.namesIn(this.people.doubtsIn(text, record), record, read);
  }

  /** How many of the names of theirs a text held, as the masking kept it, it no longer holds. */
  goneFrom(text: string, record: Row, before: string): number {
    const now = this.people.foundIn(text, record);
    return [...this.people.foundIn(before, record)].filter((key) => !now.has(key)).length;
  }

  /** What tells whether the names found in a text were left there, those set aside that it holds now. */
  private namesIn(
    found: Set<string>,
    record: Row,
    read: TextRead,
    halves: readonly HalfName[] = [],
  ): NamesFound | undefined {
    if (found.size === 0 && halves.length === 0) return undefined;
    const now = new Set(found);
    for (const key of namesOf(record)) found.delete(key);
    const { asWritten } = read;
    if (asWritten) {
      for (const key of keysOfAPerson(asWritten.first, asWritten.last)) found.delete(key);
    }
    if (found.size === 0 && halves.length === 0) return undefined;
    const wrote = typeof read.before === 'string';
    const before = wrote ? (read.before as string) : '';
    const held = wrote
      ? new Set([...this.people.foundIn(before, record), ...this.people.doubtsIn(before, record)])
      : new Set<string>();
    const since = [...found].filter((key) => !held.has(key));
    const areMadeUp = since.length > 0 && since.length <= (read.madeUp?.() ?? 0);
    return {
      since: areMadeUp ? [] : since,
      before: [...found].filter((key) => held.has(key)),
      gone: [...held].filter((key) => !now.has(key)),
      wrote,
      about: [...this.people.aboutOf(record)],
      halves,
    };
  }

  /**
   * Whether one of the names found in a text was left there: one it held
   * before the masking; or one it did not that is neither the name written on
   * a person its record points at nor, in a text the masking wrote, a name it
   * wrote anywhere; or half of one. One it held that the masking may have
   * written there, over a name now gone, may be left ({@link mayBeLeft}).
   */
  isLeft({ since, before, gone, wrote, about, halves }: NamesFound): boolean {
    if (before.some((key) => !this.lasts.isGivenFor(key, gone))) return true;
    if (this.halvesSay(halves) === 'name') return true;
    return since.some(
      (key) => !(wrote && this.given.has(key)) && !about.some((id) => this.now.get(id)?.has(key)),
    );
  }

  /**
   * Whether one of them may have been left there, or is the last name the
   * masking gave someone else the text named: "Mme Hale et M. Roy", where Roy
   * became Hale; or half of one is a word the masking may have written.
   */
  mayBeLeft({ before, gone, halves }: NamesFound): boolean {
    return (
      this.halvesSay(halves) === 'words' ||
      before.some((key) => isALastKey(key) && this.lasts.isGivenFor(key, gone))
    );
  }

  /** What the halves of names in a text say of it, as far as the people read back tell: see `halvesSay`. */
  halvesSay(halves: readonly HalfName[]): 'name' | 'words' | undefined {
    return halves.length === 0 ? undefined : halvesSay(halves, (key) => this.given.has(key));
  }

  /** What the end of its field left of one of their names at the end of a text (`PeopleOfTheRun.cutShortIn`). */
  cutShortIn(
    text: string,
    record: Row,
    length: number | undefined,
    before?: unknown,
  ): 'name' | 'words' | undefined {
    const read = typeof before === 'string' ? before : undefined;
    return this.people.cutShortIn(text, record, length, read);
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
 * @param named - Told each record whose first and last name it anonymized.
 * @param everyForm - As {@link KeptPeople} takes it.
 */
export async function keptPeople(
  kept: KeptValues,
  parts: ReadonlyArray<{ objectApiName: string; snapshotId: string }>,
  rulesOf: (objectApiName: string) => readonly string[],
  named?: (objectApiName: string, id: string) => void,
  everyForm = false,
): Promise<KeptPeople> {
  const people = new KeptPeople(RUN_NAMES_MOST, everyForm);
  for (const part of parts) {
    const ruled = rulesOf(part.objectApiName);
    const batches = await kept(part.snapshotId, part.objectApiName, KEPT_BATCH);
    if (!batches) continue;
    for await (const batch of batches) {
      for (const row of batch) {
        const fields = ruled.length > 0 ? ruled : Object.keys(row);
        if (people.takeFrom(part.objectApiName, row, fields)) {
          named?.(part.objectApiName, String(valueOf(row, 'Id') ?? ''));
        }
      }
    }
  }
  return people;
}
