/**
 * A value of the record looked for in a text as whole words, under each way a
 * person writes it. A first name of two words is typed "Jean-Pierre", "Jean
 * Pierre" or "JEAN PIERRE", and French drops its accents in capitals: the
 * value looked for letter by letter as its field writes it, "Jean-Pierre
 * Lefèvre" kept its other spellings in the description of its own record.
 *
 * - the case is any;
 * - a space and a hyphen between two letters stand for each other, spaces
 *   around the hyphen too. Between digits each is itself: "1234-567" is a
 *   postal code, "1234 567" another number;
 * - a letter is found with its accent, another or none; "œ" as "oe", "æ" as
 *   "ae", "ß" as "ss"; an apostrophe straight or curved;
 * - a value of a single word is another word of the language once its accents
 *   are changed — "Côté", "Côte d'Ivoire" and "la cote"; "Rose" and "Rosé
 *   2019"; "Pate" and "Pâté" —: it is found with its own accents, whatever its
 *   case, or with none and a capital, "Cote" or "COTE", never with others. Of
 *   two words or more it is the value whatever its accents and its case;
 * - it is found whole, never by one of its words: "Jean" is another person;
 * - one that any text says, the company "Express" (`asATextNames`), is found
 *   as it is written alone, its case and its accents, spaces of any width.
 *
 * Pure: a value and a text in, where it stands out.
 */

import { LETTERS_FOLDED, LETTERS_FOR_ONE, plainLetters } from './lettersFolded.js';

/** The marks a letter's accent is written with when it is apart from it. */
const MARKS = String.raw`[\u0300-\u036f]`;

const EVERY_MARK = new RegExp(MARKS, 'gu');

/** The signs an apostrophe is typed as: straight, curved, a letter's, a quote's, an accent alone. */
const APOSTROPHE = "['\u2019\u02bc\u2018`\u00b4]";

/** What stands between two words of a value, where a space and a hyphen are one. */
const BETWEEN = String.raw`(?:\s*-\s*|\s+)`;

/**
 * A text in lower case, its letters without their accents, "œ" as "oe".
 *
 * @param everyLetter - Whether each letter that holds no accent is read as it
 *   is typed too, "ı" as "i" (`plainLetters`).
 */
export function withoutAccents(text: string, everyLetter = false): string {
  const lower = text.toLowerCase();
  // A text in plain English is read as it is.
  if (!/[\u0080-\uffff]/.test(lower)) return lower;
  const plain = lower
    .replace(/[\u00c0-\u024f\u1e00-\u1eff]/gu, (letter) =>
      letter.normalize('NFD').replace(EVERY_MARK, ''),
    )
    .replace(/([a-z])[\u0300-\u036f]+/gu, '$1');
  return plainLetters(plain, everyLetter);
}

/** Each letter from A to Z, as a class of every letter it is written as with an accent. */
const written = new Map<boolean, ReadonlyMap<string, string>>();

function lettersWritten(everyLetter: boolean): ReadonlyMap<string, string> {
  const known = written.get(everyLetter);
  if (known) return known;
  const forms = new Map([...'abcdefghijklmnopqrstuvwxyz'].map((letter) => [letter, letter]));
  // Latin-1, Latin Extended-A and -B, and the letters with two accents of Vietnamese.
  const all = [
    ...Array.from({ length: 0x24f - 0xc0 + 1 }, (_, at) => String.fromCodePoint(0xc0 + at)),
    ...Array.from({ length: 0x100 }, (_, at) => String.fromCodePoint(0x1e00 + at)),
    ...LETTERS_FOLDED,
  ];
  for (const letter of all) {
    const plain = withoutAccents(letter, everyLetter);
    const held = forms.get(plain);
    if (held !== undefined && !held.includes(letter)) forms.set(plain, held + letter);
  }
  const read = new Map([...forms].map(([letter, each]) => [letter, `[${each}]${MARKS}*`]));
  written.set(everyLetter, read);
  return read;
}

/** The parts of a value a pattern is made of: two letters typed for one, a letter, an apostrophe, what parts two words. */
const PART = String.raw`[a-z]|['\u2019\u02bc\u2018\x60\u00b4]|[\s-]+|[\s\S]`;
const USUAL_PART = new RegExp(`oe|ae|ss|${PART}`, 'gu');
const EVERY_PART = new RegExp(`${[...LETTERS_FOR_ONE.keys()].join('|')}|${PART}`, 'gu');

/** What a value's words are looked for by: its letters, its separators, and any other sign as it is. */
function patternOf(value: string, everyLetter: boolean): RegExp {
  const letters = lettersWritten(everyLetter);
  const plain = withoutAccents(value, everyLetter);
  const words = plain.replace(everyLetter ? EVERY_PART : USUAL_PART, (part, at: number) => {
    const pair = LETTERS_FOR_ONE.get(part);
    const each = [...part].map((letter) => letters.get(letter)).join('');
    if (pair !== undefined) return `(?:${each}|${pair})`;
    if (letters.has(part)) return each;
    if (/^[\s-]+$/.test(part)) {
      const joinsLetters =
        /\p{L}$/u.test(plain.slice(0, at)) && /^\p{L}/u.test(plain.slice(at + part.length));
      return joinsLetters ? BETWEEN : part.replace(/\s+/g, String.raw`\s+`);
    }
    return new RegExp(`^${APOSTROPHE}$`, 'u').test(part)
      ? APOSTROPHE
      : part.replace(/[.*+?^${}()|[\]\\/]/, String.raw`\$&`);
  });
  return new RegExp(String.raw`(?<![\p{L}\p{N}])${words}(?![\p{L}\p{N}])`, 'giu');
}

/** A stretch with its letters in one form, and one space for several. */
const asOneLine = (text: string): string => text.normalize('NFC').replace(/\s+/g, ' ');

/** A value of the record, read once for every text it is looked for in: see the module's comment. */
export class WordsAsWritten {
  private readonly value: string;

  /** Its first word without its case nor its accents: a text that lacks it lacks the value. */
  private readonly start: string;

  /** Whether it is of two words or more: "Jean-Pierre" and "12 rue Haute" are. */
  readonly several: boolean;

  private pattern: RegExp | undefined;

  /** What a stretch is to be, of a value found as it is written alone. */
  private readonly only: string | undefined;

  /**
   * @param value - Its spaces and hyphens written as such (`withPlainSeparators`).
   * @param asWritten - Whether it is found as it is written alone.
   * @param everyLetter - Whether "ı" is found as "i", as {@link withoutAccents} takes it.
   */
  constructor(
    value: string,
    asWritten = false,
    private readonly everyLetter = false,
  ) {
    this.value = value.trim();
    this.only = asWritten ? asOneLine(this.value) : undefined;
    this.start = /[\p{L}\p{N}]+/u.exec(withoutAccents(this.value, everyLetter))?.[0] ?? '';
    this.several = /[\p{L}\p{N}][\s-]+[\p{L}\p{N}]/u.test(this.value);
  }

  /** Whether a text may hold it, by its first word: `plain` is the text through {@link withoutAccents}, each letter read as here. */
  mayStandIn(plain: string): boolean {
    return this.value !== '' && plain.includes(this.start);
  }

  /**
   * Where a text holds it.
   *
   * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
   */
  *in(text: string): Generator<{ index: number; found: string }> {
    for (const { index, found, isWritten } of this.anyIn(text)) {
      if (isWritten) yield { index, found };
    }
  }

  /**
   * Where a text holds it, or, for a value of a single word, the same letters
   * with other accents: another word of the language as often, "la cote" for
   * Côté, and the value beside another name of its record, "rene cote".
   *
   * @param text - As {@link in} takes it.
   */
  *anyIn(text: string): Generator<{ index: number; found: string; isWritten: boolean }> {
    if (this.value === '') return;
    this.pattern ??= patternOf(this.value, this.everyLetter);
    for (const { index, 0: found } of text.matchAll(this.pattern)) {
      if (this.only !== undefined && asOneLine(found) !== this.only) continue;
      yield { index, found, isWritten: this.several || this.isWritten(found) };
    }
  }

  /** Whether a stretch is the value of one word: with its own accents, or with none and a capital. */
  private isWritten(found: string): boolean {
    const plain = (text: string): string =>
      text.normalize('NFC').toLowerCase().replace(new RegExp(APOSTROPHE, 'gu'), "'");
    const read = plain(found);
    return (
      read === plain(this.value) ||
      (/^\p{Lu}/u.test(found) && read === withoutAccents(read, this.everyLetter))
    );
  }
}
