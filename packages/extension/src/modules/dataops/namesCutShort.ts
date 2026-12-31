/**
 * The name of someone that the limit of its field cut, at the very end of a
 * text: a subject of 255 characters that ends on "Robert Kess", a visit's name
 * of 80 on "Mme Vasseu". The first name went from the records about them, and
 * what the field kept of the last one stayed; elsewhere both did.
 *
 * Read where the text is as long as its field alone: anywhere else, a word
 * that begins like the last name of someone is another one. What stands there
 * is what someone's two names begin with, from the first letter of one of them
 * to the last letter of the text. With a capital to each, and three letters at
 * least of what is cut, it is theirs; "Robert K", "rose wat" and a name that is
 * whole as well, "Robert Martin" where a Robert Martineau is held, are for
 * someone to read again, but on the records about them.
 *
 * Whoever the text is about is said by their last name alone too, and anyone
 * after a civility, by four letters of it.
 *
 * Looked up by the first name and one letter: the cost does not grow with the
 * people held but for those who share the two.
 *
 * Pure: the words of a text and those held in, the name cut out. Held for the
 * time of a run, and never written, said nor logged.
 */

import { isAWordToo } from './besideAWordName.js';
import { isAParticle, readsAs } from './commonLastNames.js';
import { isFirstNameToo } from './commonWordNames.js';
import { hasNoCapitals } from './firstNameNoCapital.js';
import type { NamesAround } from './textRedaction.js';
import { isAWordWithNoCapital } from './wordsWithNoCapital.js';

/** How far before its end a text is read for a name cut there: two names of several words. */
const REACH = 160;

/** The fewest letters of a name cut that say whose it is, beside the other name, and alone. */
const FEWEST = 3;
const FEWEST_ALONE = 4;

/** The letters of Japan, China and Korea at the end of a word, and the most of them two names hold. */
const LETTERS_ALONE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー々]+$/u;
const MOST_LETTERS = 8;

/** The most words of the two names. */
const MOST_WORDS = 10;

/** What a run writes over the end of a text, or what it holds there. */
export interface NameCut {
  start: number;
  end: number;
  replacement: string;
  /** Whether it is the name of someone, and no word that may be one. */
  isSure: boolean;
}

/** A text to its last word, as the names it may end on are looked for. */
export interface EndRead {
  readonly count: number;
  readonly words: readonly string[];
  readonly starts: readonly number[];
  readonly ends: readonly number[];
  readonly plain: string;
  joinAfter(at: number): string | undefined;
  isCapital(at: number): boolean;
  isCutBefore(at: number): boolean;
  name(at: number, length: number): string | undefined;
}

/** A name that begins with what a text holds, and whether the text is about its person. */
export interface HeldThere {
  replacement: string;
  isAbout: boolean;
}

/** Whose names a text may end on. */
export interface NamesHeld {
  /** The first or the last names that start at a word, each with the word past its end. */
  namesAt: (at: number, which: 'first' | 'last') => Iterable<{ name: string; end: number }>;
  /** Where the last name may start past a first name, and whether a note stands between the two. */
  pastAt: (at: number) => Iterable<{ last: number; kept?: object }>;
  /**
   * Someone of one of the two names, the other of which begins so.
   *
   * @param which - The one of the two that is whole.
   * @param between - What stands between them.
   */
  goingOn: (
    which: 'first' | 'last',
    name: string,
    start: string,
    between: string,
  ) => HeldThere | undefined;
  /** Someone the text is about, whose last or first name begins so. */
  theirs: (which: 'first' | 'last', start: string) => HeldThere | undefined;
  /** Whoever has a last name that begins so, after a civility at a word. */
  titled: (at: number, start: string) => HeldThere | undefined;
  /** Whether a last name alone says its person there, in a text about them. */
  saysThem: (at: number) => boolean;
}

/** The two names of people, by one of them and the first letter of the other. */
export class NamesByTheirStart {
  private readonly held = new Map<string, string[]>();
  private keys: Iterator<string> | undefined;
  private read = 0;

  /**
   * @param both - The names by "first|last", read as others are put among them.
   */
  constructor(private readonly both: ReadonlyMap<string, unknown>) {}

  /** Read those put there since: only a text cut at its end asks for them. */
  private catchUp(): void {
    this.keys ??= this.both.keys();
    // Never asked past those there are: an iterator that ended says no more.
    for (; this.read < this.both.size; this.read++) {
      const key = this.keys.next().value as string;
      const middle = key.indexOf('|');
      const [first, last] = [key.slice(0, middle), key.slice(middle + 1)];
      this.put(`first|${first}|${last.charAt(0)}`, last);
      this.put(`last|${last}|${first.charAt(0)}`, first);
    }
  }

  private put(under: string, name: string): void {
    const held = this.held.get(under);
    if (held) held.push(name);
    else this.held.set(under, [name]);
  }

  /** The other names beside one of the two, of those that go on past `start`. */
  startingWith(which: 'first' | 'last', name: string, start: string): string[] {
    this.catchUp();
    const others = this.held.get(`${which}|${name}|${start.charAt(0)}`) ?? [];
    return others.filter((other) => other.length > start.length && other.startsWith(start));
  }
}

/** Names of one kind, by their first letters. */
export class NamesByTheirLetters {
  private readonly held = new Map<string, string[]>();
  private keys: Iterator<string> | undefined;
  private read = 0;

  constructor(private readonly names: ReadonlyMap<string, unknown>) {}

  /** Those that go on past `start`, four letters or more; none for fewer. */
  startingWith(start: string): string[] {
    if (start.length < FEWEST_ALONE) return [];
    this.keys ??= this.names.keys();
    for (; this.read < this.names.size; this.read++) {
      const name = this.keys.next().value as string;
      const under = name.slice(0, FEWEST_ALONE);
      const held = this.held.get(under);
      if (held) held.push(name);
      else this.held.set(under, [name]);
    }
    const others = this.held.get(start.slice(0, FEWEST_ALONE)) ?? [];
    return others.filter((other) => other.length > start.length && other.startsWith(start));
  }
}

/** The word of a name that says whose it is, past its particles; its last one where they are all it holds. */
function ownWordOf(words: readonly string[]): number {
  const own = words.findIndex((word) => !isAParticle(word));
  return own === -1 ? words.length - 1 : own;
}

/** How many letters of a name are cut there, its particles aside; an ideogram says as much as two letters. */
function lettersOf(words: readonly string[]): number {
  const own = words.filter((word) => !isAParticle(word)).join('');
  return /\p{Script=Han}|\p{Script=Hangul}/u.test(own) ? own.length * 2 : own.length;
}

/** The name the end of its field cut, at the end of a text as long as it; undefined where none is. */
export function nameCutIn(read: EndRead, held: NamesHeld): NameCut | undefined {
  const { count, words, starts, ends, plain } = read;
  if (count === 0 || !/^[-'\u2019 ]?$/.test(plain.slice(ends[count - 1]))) return undefined;
  const from = Math.max(0, count - MOST_WORDS);
  let doubt: NameCut | undefined;
  const take = (
    start: number,
    { replacement }: HeldThere,
    isSure: boolean,
  ): NameCut | undefined => {
    const end = plain.length;
    // As long as what stood there, which the field had no room to go on past.
    const written = /^\[[^\]]*\]$/.test(replacement)
      ? replacement
      : replacement.slice(0, end - start).trimEnd();
    const cut = { start, end, replacement: written, isSure };
    if (isSure) return cut;
    doubt ??= cut;
    return undefined;
  };
  /** Whether the two names say someone, the one the text cuts among them. */
  const areTheirs = (whole: number, name: string, cutAt: number, isAbout: boolean): boolean => {
    const cut = words.slice(cutAt);
    const own = cutAt + ownWordOf(cut);
    const last = words[count - 1];
    const letters = lettersOf(cut);
    const isAWord = readsAs(last) !== 'name' || isAWordWithNoCapital(last);
    const haveCapitals =
      hasNoCapitals(words[own]) || (read.isCapital(whole) && read.isCapital(own));
    if (!haveCapitals && (read.isCapital(whole) || isAWord || isAWordToo(name))) return false;
    if (letters < FEWEST) return isAbout && haveCapitals && letters > 0;
    if (isAbout) return true;
    // "Robert Martin", whole as it stands, and "the Rose Garden".
    return !isFirstNameToo(cut.join(' ')) && !(isAWord && isAWordToo(name));
  };
  for (let at = from; at < count - 1; at++) {
    if (read.joinAfter(at - 1) === 'hyphen' || read.isCutBefore(at)) continue;
    for (const which of ['first', 'last'] as const) {
      for (const { name, end } of held.namesAt(at, which)) {
        const past = which === 'first' ? [...held.pastAt(end)] : [];
        for (const other of new Set([end, ...past.map(({ last }) => last)])) {
          if (other >= count) continue;
          const join = read.joinAfter(other - 1);
          if (join !== 'space' && !(other > end) && !(which === 'last' && join === 'comma')) {
            continue;
          }
          const start = read.name(other, count - other);
          if (start === undefined) continue;
          const between = other === end ? plain.slice(ends[end - 1], starts[other]) : ' ';
          const someone = held.goingOn(which, name, start, between);
          if (!someone) continue;
          // "Robert (order 4417) Kess": the note is no part of what the field cut.
          const isWhole = !past.some(({ last, kept }) => last === other && kept !== undefined);
          const isSure = isWhole && areTheirs(at, name, other, someone.isAbout);
          const found = take(starts[at], someone, isSure);
          if (found) return found;
        }
      }
    }
  }
  // "田中美", of 田中美咲: nothing parts the two names, and any letter is a word.
  const letters = [...(LETTERS_ALONE.exec(words[count - 1].normalize('NFC'))?.[0] ?? '')];
  for (let at = Math.max(0, letters.length - MOST_LETTERS); at < letters.length - 1; at++) {
    for (let past = letters.length - 1; past > at; past--) {
      const [last, given] = [letters.slice(at, past), letters.slice(past)].map((part) =>
        part.join('').normalize('NFD'),
      );
      const someone = held.goingOn('last', last, given, '');
      if (!someone) continue;
      const found = take(ends[count - 1] - (letters.length - at), someone, someone.isAbout);
      if (found) return found;
    }
  }
  for (let at = from; at < count; at++) {
    if (read.joinAfter(at - 1) === 'hyphen' || read.isCutBefore(at)) continue;
    const start = read.name(at, count - at);
    if (start === undefined) continue;
    const own = at + ownWordOf(words.slice(at));
    const isWritten = read.isCapital(own) || hasNoCapitals(words[own]);
    const letters = lettersOf(words.slice(at));
    const someone = held.titled(at, start);
    if (someone && letters >= FEWEST) {
      const found = take(
        starts[at],
        someone,
        isWritten && (someone.isAbout || letters >= FEWEST_ALONE),
      );
      if (found) return found;
    }
    if (letters < FEWEST || !isWritten) continue;
    const last = held.theirs('last', start);
    if (last) {
      const found = take(starts[at], last, letters >= FEWEST_ALONE && held.saysThem(at));
      if (found) return found;
    }
    const first = held.theirs('first', start);
    if (first) take(starts[at], first, false);
  }
  return doubt;
}

/** The last word of a text; empty for none. */
const lastWordOf = (text: string): string =>
  /([\p{L}\p{M}\p{N}]+)[^\p{L}\p{M}\p{N}]*$/u.exec(text.slice(-REACH))?.[1].toLowerCase() ?? '';

/**
 * What a verification says of the end of a text as long as its field: a name
 * cut there and left, words that may be one, or neither.
 *
 * @param before - The text as the run read it: only what it cut there and the
 *   text still ends on was left, the run writing a name as short. Absent, the
 *   text itself, which no run wrote.
 */
export function cutShortLeftIn(
  text: string,
  length: number | undefined,
  names: NamesAround | undefined,
  before: string = text,
): 'name' | 'words' | undefined {
  const cut = nameCutShort(before, length, names);
  if (!cut || (text !== before && lastWordOf(text) !== lastWordOf(before))) return undefined;
  return cut.isSure ? 'name' : 'words';
}

/** How many characters each field of a describe takes, by its name in lower case. */
export function lengthsOf(described: unknown): ReadonlyMap<string, number> {
  const fields = (described as { fields?: unknown } | null)?.fields ?? described;
  const lengths = new Map<string, number>();
  for (const field of Array.isArray(fields) ? (fields as unknown[]) : []) {
    const { name, length } = (field ?? {}) as { name?: unknown; length?: unknown };
    if (typeof name === 'string' && typeof length === 'number' && length > 0) {
      lengths.set(name.toLowerCase(), length);
    }
  }
  return lengths;
}

/** A change of a text: where it stands, and what is written there. */
interface Change {
  start: number;
  end: number;
  replacement: string;
}

/** The end of a text as long as its field, and where it starts; undefined for a shorter one. */
function endOf(text: string, length: number | undefined): { at: number; end: string } | undefined {
  if (length === undefined || !(length > 0) || text.length < length) return undefined;
  if (text.length <= REACH) return { at: 0, end: text };
  // From a word on, never within one.
  const near = text.slice(-REACH);
  const past = near.search(/[^\p{L}\p{M}\p{N}]/u);
  return past === -1 ? undefined : { at: text.length - REACH + past, end: near.slice(past) };
}

/** The name the end of its field cut at the end of a text; undefined where the text is shorter than its field. */
export function nameCutShort(
  text: string,
  length: number | undefined,
  names: NamesAround | undefined,
): NameCut | undefined {
  if (!names?.cutShort) return undefined;
  const near = endOf(text, length);
  const found = near && names.cutShort(near.end);
  return found && { ...found, start: found.start + near.at, end: found.end + near.at };
}

/**
 * The changes of a text, with that of the name its field cut at its end: over
 * the first name alone of the person, and none where something else goes there.
 *
 * @param length - The most characters its field takes.
 */
export function withTheNameCut(
  text: string,
  changes: readonly Change[],
  names: NamesAround | undefined,
  length: number | undefined,
): readonly Change[] {
  const cut = nameCutShort(text, length, names);
  if (!cut?.isSure) return changes;
  const isTaken = changes.some(
    ({ start, end }) => end > cut.start && (start < cut.start || end >= cut.end),
  );
  if (isTaken) return changes;
  return [...changes.filter(({ end }) => end <= cut.start), cut];
}
