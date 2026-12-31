/**
 * The people the records of a verified masking point at and that it did not
 * mask, of a masking that replaces the recognized personal fields: the contact
 * of a case, where the contacts were not among its objects. Their own record
 * keeps their name, and the texts the masking wrote are to hold a made-up one
 * (`PeopleNotMasked`): a verification that looks only for the people whose
 * names were kept found no value left where every text named them.
 *
 * They are read in the org as the verification of a clone reads those of its
 * source (`PeopleOfTheCopies`), and looked for in every text someone writes.
 * In one the masking kept and wrote, a name it held before and still holds was
 * left there, and so is the half of one, "Bonjour Isaure Perrin" for Isaure
 * Quillfeather; one that came since was typed after, and is no value left. In
 * one it wrote nothing in, nothing says what it held before: the name it holds
 * is left. Read in the texts of its rules alone, an email whose subject no
 * rule named kept a real name there, and was said to hold no value left.
 * Someone whose name could not be read is counted, and the verification is
 * never clean then.
 */

import type { MaskingPeopleNotRead } from '@sandforge/shared';

import { PeopleOfTheCopies, type PeopleOfTheCopiesRead } from '../forge/peopleOfTheCopies.js';
import { KeptPeople } from './keptPeople.js';
import type { PointingField } from './peoplePointedAt.js';
import { RUN_NAMES_MOST } from './runNames.js';

type Row = Readonly<Record<string, unknown>>;

/** The fields of a describe with what they point at, as far as they are read here. */
export function pointingFieldsOf(described: unknown): PointingField[] {
  const fields = (described as { fields?: unknown } | null)?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((field: unknown) => {
    const { name, type, referenceTo, ...said } = (field ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string') return [];
    return [
      {
        name,
        ...(typeof type === 'string' ? { type } : {}),
        ...(Array.isArray(referenceTo) ? { referenceTo: referenceTo.map(String) } : {}),
        ...(said['queryable'] === false ? { queryable: false } : {}),
        // A field the org computes, or numbers a record in, is nobody's own.
        ...(said['createable'] === false ? { createable: false } : {}),
        ...(said['updateable'] === false ? { updateable: false } : {}),
        ...(said['calculated'] === true ? { calculated: true } : {}),
      },
    ];
  });
}

/** The people a masking left as they are: see the module's comment. */
export class PeopleAMaskingLeft {
  /** Of a masking of the recognized personal fields alone, which reads every form of a name. */
  private readonly names = new KeptPeople(RUN_NAMES_MOST, true);

  private readonly people: PeopleOfTheCopies;

  constructor(
    org: Omit<PeopleOfTheCopiesRead, 'describe' | 'users' | 'directOnly'> & PeopleDescribed,
  ) {
    this.people = new PeopleOfTheCopies(this.names, {
      ...org,
      describe: async (objectApiName) => pointingFieldsOf(await org.describe(objectApiName)),
      users: true,
      // The accounts of a comment's case: `CompaniesAMaskingLeft` finds them.
      directOnly: true,
    });
  }

  /** Note someone whose name the masking replaced on their own record: the names it kept are looked for. */
  masked(objectApiName: string, id: string): void {
    this.people.copied(objectApiName, [id], true);
  }

  /** Note an object whose people the masking left with their own names: nobody of it is looked for. */
  keptAsRead(objectApiName: string): void {
    this.people.copied(objectApiName, [], false);
  }

  /**
   * Note an object an admin added whose people were given another name, where
   * the fields its describe gives say its records are people, those left as
   * read among them.
   */
  namedByTheirName(objectApiName: string, described: unknown): void {
    const fields = (described as { fields?: unknown } | null)?.fields;
    if (Array.isArray(fields)) this.names.noteTheirName(objectApiName, fields);
  }

  /**
   * Take the names of a record's own values that were replaced, and those
   * written in their place.
   *
   * @param was - Its values before, its Id among them.
   * @param now - Its values since.
   * @param fields - The fields that were replaced, by API name.
   */
  took(objectApiName: string, was: Row, now: Row, fields: readonly string[]): void {
    this.names.takeFrom(objectApiName, was, fields);
    this.names.readBack(objectApiName, { ...now, Id: was['Id'] }, fields, was);
  }

  /** The lookups of an object at people, which its records are read with. */
  lookupsOf(described: unknown): string[] {
    return this.people.lookupsOf(pointingFieldsOf(described));
  }

  /** Read who records of an object point at, their Id and their lookups among them. */
  async readFor(objectApiName: string, described: unknown, rows: readonly Row[]): Promise<void> {
    if (rows.length === 0) return;
    await this.people.readFor(objectApiName, pointingFieldsOf(described), rows);
  }

  /**
   * What a text the masking wrote still holds of them: a name, or words that
   * may be one, for someone to read; undefined for neither.
   *
   * @param record - The record as read back, its Id and its lookups among it.
   * @param before - The text as the masking kept it.
   * @param length - The most characters its field takes, which may have cut a name.
   */
  leftIn(
    text: string,
    record: Row,
    before: unknown,
    length?: number,
  ): 'name' | 'words' | undefined {
    if (typeof before !== 'string' || this.names.empty) return undefined;
    const cut = this.names.cutShortIn(text, record, length, before);
    if (cut === 'name') return cut;
    const found = this.names.foundIn(text, record, { before });
    const half = this.names.halvesSay(found?.halves ?? []);
    if (found?.before.length || half === 'name') return 'name';
    if (half) return half;
    return this.names.doubtsIn(text, record, { before })?.before.length ? 'words' : cut;
  }

  /** What a text no rule of the masking names holds of them, as {@link leftIn} says it. */
  heldIn(text: string, record: Row, length?: number): 'name' | 'words' | undefined {
    if (this.names.empty) return undefined;
    const cut = this.names.cutShortIn(text, record, length);
    if (cut === 'name' || this.names.heldIn(text, record)) return 'name';
    return this.names.doubtsIn(text, record) ? 'words' : cut;
  }

  /** How many of their names a text the masking wrote held and no longer holds: a made-up one stands for each. */
  goneFrom(text: string, record: Row, before: unknown): number {
    if (typeof before !== 'string' || this.names.empty) return 0;
    return this.names.goneFrom(text, record, before);
  }

  /** Those whose name could not be read, by their object; nothing where every one was. */
  notRead(): { peopleNotRead?: MaskingPeopleNotRead[] } {
    return this.people.notRead();
  }
}

/** What describes an object of the org. */
interface PeopleDescribed {
  describe: (objectApiName: string) => Promise<unknown>;
}
