/**
 * Full names looked for in a text by their words in one order, a first name
 * then a last name: how a verification finds the names a run looks for
 * nowhere itself, "Customer Service", or those of a run that reads no text
 * for the names of its other records (`PeopleOfTheRun`).
 *
 * A name is found whatever its case, spaces between its words, the dot of an
 * initial too. One of a single word is no full name, and is not looked for:
 * too many texts hold a first name that is nobody's. Held for the time of a
 * verification on this machine, never written, said nor logged: what comes
 * out is which fields hold one, and how many records.
 */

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
}

/**
 * The fields of a describe someone writes, by name lower-cased: those it says
 * are created or updated by a user, or says neither of. A field nobody writes
 * holds what the record's other fields hold — a contact's `Name`, which the
 * org composes of its first and last name — and is not read for a name of
 * the run: the copy's own name read there as another record's.
 *
 * A field of an admin's own that the org neither computes nor numbers is one
 * someone else writes, where the connected user may only read it: taken for
 * one nobody writes, the name it held was said not to be there.
 */
export function fieldsSomeoneWrites(described: unknown): Set<string> {
  const written = new Set<string>();
  const fields = (described as { fields?: unknown } | null)?.fields;
  if (!Array.isArray(fields)) return written;
  for (const field of fields as unknown[]) {
    const { name, createable, updateable, calculated, autoNumber } = (field ?? {}) as {
      name?: unknown;
      createable?: unknown;
      updateable?: unknown;
      calculated?: unknown;
      autoNumber?: unknown;
    };
    if (typeof name !== 'string') continue;
    const readOnly = createable === false && updateable === false;
    const bySomeoneElse = /__p?c$/i.test(name) && calculated !== true && autoNumber !== true;
    if (!readOnly || bySomeoneElse) written.add(name.toLowerCase());
  }
  return written;
}
