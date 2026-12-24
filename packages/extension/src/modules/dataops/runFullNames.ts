/**
 * The full names of the people a run anonymized, looked for in the texts of
 * every record a verification reads again, beyond the record each was
 * anonymized on.
 *
 * A verification looked for a person's full name in the texts of the record
 * it was masked on alone: the subject of a case naming the contact of
 * another record, an account's note naming one of its contacts, kept the
 * name while the verification read clean. A redaction replaces what the
 * record it redacts holds, and never knew the name of another record's
 * person: the search is the only thing that finds it.
 *
 * A name is found as a verification finds one in its own record: its words
 * in that order, whatever their case, spaces between them, the dot of an
 * initial too. One of a single word is no full name, and is not looked for:
 * too many texts hold a first name that is nobody's. Held for the time of a
 * verification on this machine, never written, said nor logged: what comes
 * out is which fields hold one, and how many records.
 */

import { namesSomeoneWhole } from './everyPersonalField.js';
import { isFilledValue } from './personalDataFields.js';

/** A word of a name or of a text: letters and digits, joined by an apostrophe or a hyphen. */
const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

/** What may stand between two words of a name in a text: spaces, after an initial's dot. */
const BETWEEN = /^\.?\s+$/u;

/** The most words a name is looked for in: past it, a value is a sentence, not a name. */
const MOST_WORDS = 6;

/** The words of a text, lower-cased, each with where it starts and ends. */
function wordsOf(text: string): Array<{ word: string; start: number; end: number }> {
  return [...text.normalize('NFC').matchAll(WORD)].map((match) => ({
    word: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

/**
 * The key a name is looked for by: its words, lower-cased, one space between
 * them; undefined for a value of a single word, or of more than a name holds.
 */
export function nameKeyOf(name: unknown): string | undefined {
  if (typeof name !== 'string' || !isFilledValue(name)) return undefined;
  const words = wordsOf(name).map(({ word }) => word);
  if (words.length < 2 || words.length > MOST_WORDS) return undefined;
  return words.join(' ');
}

/**
 * The key of a person's full name, from the first name and the last name a
 * record holds: undefined when either is empty, as the verification of the
 * record itself looks for none then.
 */
export function fullNameOf(first: unknown, last: unknown): string | undefined {
  if (typeof first !== 'string' || typeof last !== 'string') return undefined;
  if (!isFilledValue(first) || !isFilledValue(last)) return undefined;
  return nameKeyOf(`${first} ${last}`);
}

/** Whether a text holds a name as its key has it: its words in that order, whatever their case. */
export function holdsFullName(text: string, key: string): boolean {
  const one = new RunFullNames();
  one.add(key);
  return one.foundIn(text).size > 0;
}

/** The full names of a run, by their keys ({@link nameKeyOf}), and the texts that hold one. */
export class RunFullNames {
  private readonly keys = new Set<string>();

  /** How many words the names hold, each count once: what a text is read for. */
  private readonly lengths = new Set<number>();

  /** Add a name by its key; one that is no full name is left out. */
  add(key: string | undefined): void {
    if (key === undefined) return;
    this.keys.add(key);
    this.lengths.add(key.split(' ').length);
  }

  /** How many names it holds. */
  get size(): number {
    return this.keys.size;
  }

  /**
   * The names it holds that a text holds, by their keys: each run of words of
   * the text read once for each count of words a name holds.
   */
  foundIn(text: string): Set<string> {
    const found = new Set<string>();
    if (this.keys.size === 0) return found;
    const words = wordsOf(text);
    const normalized = text.normalize('NFC');
    const joins = words
      .slice(1)
      .map((word, index) => BETWEEN.test(normalized.slice(words[index].end, word.start)));
    for (let at = 0; at < words.length; at++) {
      for (const length of this.lengths) {
        if (at + length > words.length) continue;
        let joined = true;
        for (let next = at; next < at + length - 1 && joined; next++) joined = joins[next];
        if (!joined) continue;
        const key = words
          .slice(at, at + length)
          .map(({ word }) => word)
          .join(' ');
        if (this.keys.has(key)) found.add(key);
      }
    }
    return found;
  }

  /**
   * Whether a text holds a name of the run other than those set aside: `own`,
   * the name of the record the text is on, which its own verification looks
   * for, and the name the record holds now, its first and last name as read
   * back. That one is a pseudonym, drawn from the names a masking writes: a
   * sandbox masked before holds such names, and a record that drew the one
   * another record held read as holding that record's.
   */
  holdsAnotherThan(text: string, ...aside: ReadonlyArray<string | undefined>): boolean {
    for (const key of this.foundIn(text)) if (!aside.includes(key)) return true;
    return false;
  }

  /**
   * Take the names of one record's values: its full name, of a first and a
   * last name both among `fields`, and each name whole among them
   * (`namesSomeoneWhole`).
   *
   * @param objectApiName - The object the record is of.
   * @param fields - The fields the run anonymized on the record, by API name.
   * @returns The record's own full name, when it has one.
   */
  takeFrom(
    objectApiName: string,
    row: Readonly<Record<string, unknown>>,
    fields: readonly string[],
  ): string | undefined {
    const valueOf = (lower: string): unknown => {
      const key = Object.keys(row).find((k) => k.toLowerCase() === lower);
      return key === undefined ? undefined : row[key];
    };
    const masked = new Set(fields.map((field) => field.toLowerCase()));
    const own =
      masked.has('firstname') && masked.has('lastname')
        ? fullNameOf(valueOf('firstname'), valueOf('lastname'))
        : undefined;
    this.add(own);
    for (const field of new Set(fields)) {
      if (namesSomeoneWhole(objectApiName, field)) {
        this.add(nameKeyOf(valueOf(field.toLowerCase())));
      }
    }
    return own;
  }
}

/**
 * The fields of a describe someone writes, by name lower-cased: those it says
 * are created or updated by a user, or says neither of. A field nobody writes
 * holds what the record's other fields hold — a contact's `Name`, which the
 * org composes of its first and last name — and is not read for a name of
 * the run: the copy's own name read there as another record's.
 */
export function fieldsSomeoneWrites(described: unknown): Set<string> {
  const written = new Set<string>();
  const fields = (described as { fields?: unknown } | null)?.fields;
  if (!Array.isArray(fields)) return written;
  for (const field of fields as unknown[]) {
    const { name, createable, updateable } = (field ?? {}) as {
      name?: unknown;
      createable?: unknown;
      updateable?: unknown;
    };
    if (typeof name === 'string' && (createable !== false || updateable !== false)) {
      written.add(name.toLowerCase());
    }
  }
  return written;
}

/** The values a masking kept, `size` records at a time: `VerifyReads.kept`. */
export type KeptValues = (
  snapshotId: string,
  objectApiName: string,
  size: number,
) => Promise<AsyncIterable<ReadonlyArray<Readonly<Record<string, unknown>>>> | null>;

/** The records read from the kept values at a time. */
const KEPT_BATCH = 200;

/**
 * The full names of the people a masking anonymized, read from the values it
 * kept on this machine before it wrote — no request to the org: of each
 * record, a first and a last name its rules mask, and the names whole they
 * mask. An object no rule names takes the columns its values were kept in, as
 * its verification does.
 *
 * @param rulesOf - The fields the masking's rules name on an object.
 */
export async function keptFullNames(
  kept: KeptValues,
  parts: ReadonlyArray<{ objectApiName: string; snapshotId: string }>,
  rulesOf: (objectApiName: string) => readonly string[],
): Promise<RunFullNames> {
  const names = new RunFullNames();
  for (const part of parts) {
    const ruled = rulesOf(part.objectApiName);
    const batches = await kept(part.snapshotId, part.objectApiName, KEPT_BATCH);
    if (!batches) continue;
    for await (const batch of batches) {
      for (const row of batch) {
        names.takeFrom(part.objectApiName, row, ruled.length > 0 ? ruled : Object.keys(row));
      }
    }
  }
  return names;
}
