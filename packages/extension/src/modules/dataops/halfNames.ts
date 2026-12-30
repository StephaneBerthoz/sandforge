/**
 * The half of a name a text was left with: "Bonjour Isaure Perrin," where it
 * said "Bonjour Isaure Quillfeather,", or "Bonjour Isaure," alone. A
 * verification that looks for a name whole reads such a text clean, and a
 * first name of the source stands there all the same.
 *
 * The text is read beside what it was before: each word of a full name found
 * there, by those who know the names, is looked for in what the text became,
 * on the same line. It is left where it stands more often than it did out of
 * the names, beside the words that stood around the name, or beside a name
 * written over one, more often there than it did. So a word the
 * text says besides the name is none, "Rose pâle" under "Bonjour Rose
 * Quillfeather", nor "Pierre" at the head of a sentence, and a text is never
 * refused for the words it had.
 *
 * What may be a made-up name is said with each ({@link HalfName.places}): a
 * first name of the source may be drawn for someone else, and which names a
 * run wrote is known by who reads them, at times later.
 *
 * Not told: a name in a link, whose words are replaced together
 * (`namesInLinks.ts`), and half a name written with no space, "佐藤健".
 *
 * Pure: texts in, words out, in a time in proportion to their length.
 */

import { isAParticle } from './commonLastNames.js';
import { folded } from './firstNameAlone.js';
import { partsOfAMessage } from './mimeBodies.js';
import { isFullName } from './namesInLinks.js';
import { linesReadIn, linksAndAddressesOf, type NameFound } from './textRedaction.js';

/** A word of a full name a text held, where the text made of it may still hold it. */
export interface HalfName {
  /** The word, as it stands there. */
  word: string;
  /**
   * The names it may be part of at each place it stands, as they are written
   * there and with their two parts turned: the words beside it, a few of them.
   */
  places: ReadonlyArray<readonly string[]>;
  /** How many of these places the text had out of any full name. */
  held: number;
}

/** What tells the names of a text from what was written over them. */
export interface HalvesRead {
  /**
   * The names of a reading of the text as it was, as the run looked for them.
   *
   * @param apart - What no name is looked for in: its links, its addresses.
   */
  namesIn: (lines: string, apart: ReadonlyArray<readonly [number, number]>) => readonly NameFound[];
  /** What was written over names and other values, as far as it is known. */
  written?: Iterable<string | null>;
  /** Whether a word, folded, may be a last name the run wrote, where what it wrote is not known. */
  mayBeWritten?: (word: string) => boolean;
  /** Whether every form a text writes a name in is read (`RedactionOptions.encoded`). */
  everyForm: boolean;
}

/** A word of a line, or what stands where no word of it is read: a name, a link, a token. */
interface Word {
  /** Folded; absent for what is no word. */
  word?: string;
  start: number;
  end: number;
}

/** The words of a text, and the tokens a redaction writes. */
const WORDS = /\[[A-Z][A-Z ]*\]|[\p{L}\p{M}\p{N}]+/gu;

/** The end of a line, and of a part of a rich text (`linesReadIn`). */
const LINE = /[\r\n]+/;

/** The words beside one that may make a name with it, on each side. */
const BESIDE = 3;

/** The shortest word looked for: one letter is an initial. */
const SHORTEST = 2;

/** Stands for the edge of a line beside a word. */
const EDGE = '';

/** What stands where a tag parts two words in one of the two readings of a rich text, and nothing in the other. */
const APART = ' |||| ';

/** A text read in one, its parts by their lines: with a tag between two words read as a space, and as nothing. */
function readingsOfBoth(text: string, everyForm: boolean): { parted: string; joined: string } {
  const parts = everyForm
    ? partsOfAMessage(text).flatMap(({ written, reading, isAFile }) =>
        isAFile ? [] : [reading?.text ?? written],
      )
    : [text];
  const read = parts.map((part) => linesReadIn(part, everyForm));
  return {
    parted: read.map((lines) => lines.at(-1)).join('\n||||\n'),
    joined: read.map((lines) => lines[0]).join('\n||||\n'),
  };
}

/** Where a tag stands within a word of a text read joined, "Quill<span>feather</span>", or between two. */
function tagsWithin({ parted, joined }: { parted: string; joined: string }): number[] {
  const tags: number[] = [];
  let shift = 0;
  for (let at = parted.indexOf(APART); at !== -1; at = parted.indexOf(APART, at + APART.length)) {
    if (joined.startsWith(APART, at - shift)) continue;
    tags.push(at - shift);
    shift += APART.length;
  }
  return tags;
}

/** The lines of a text by their words, those standing in `apart`, in order, being no words. */
function linesOf(text: string, apart: ReadonlyArray<readonly [number, number]>): Word[][] {
  const lines: Word[][] = [];
  let from = 0;
  let next = 0;
  for (const line of text.split(LINE)) {
    const at = text.indexOf(line, from);
    from = at + line.length;
    const words: Word[] = [];
    for (const match of line.matchAll(WORDS)) {
      const start = at + match.index;
      const end = start + match[0].length;
      while (next < apart.length && apart[next]![1] <= start) next++;
      const isApart = next < apart.length && apart[next]![0] < end;
      words.push({
        ...(isApart || match[0].startsWith('[') ? {} : { word: folded(match[0]) }),
        start,
        end,
      });
    }
    lines.push(words);
  }
  return lines;
}

/** What was written over names, by the first word of each, the longest first. */
function byFirst(written: Iterable<string | null>): Map<string, string[][]> {
  const names = new Map<string, string[][]>();
  for (const value of new Set(written)) {
    const words = [...(value ?? '').matchAll(WORDS)].map(([word]) => folded(word));
    if (words.length === 0) continue;
    const others = names.get(words[0]!) ?? [];
    others.push(words);
    names.set(words[0]!, others);
  }
  for (const others of names.values()) others.sort((a, b) => b.length - a.length);
  return names;
}

/** Strike out what was written over names, each word of any of them that stands there. */
function strike(words: Word[], written: ReadonlyMap<string, string[][]>): void {
  let past = 0;
  const struck = words.map(({ word }, at) => {
    const name = written
      .get(word ?? EDGE)
      ?.find((name) => name.every((each, n) => words[at + n]?.word === each));
    past = Math.max(past, at + (name?.length ?? 0));
    return at < past;
  });
  for (const [at, isStruck] of struck.entries()) if (isStruck) delete words[at]!.word;
}

/** The word on one side of another: {@link EDGE} at the end of the line, `undefined` for what is no word. */
const beside = (line: readonly Word[], at: number): string | undefined =>
  at < 0 || at >= line.length ? EDGE : line[at]!.word;

/** The names a word may be part of where it stands: see {@link HalfName.places}. */
function namesAt(text: string, line: readonly Word[], at: number): string[] {
  const names: string[] = [];
  const slice = (from: number, to: number): string => text.slice(line[from]!.start, line[to]!.end);
  for (let from = Math.max(0, at - BESIDE); from <= at; from++) {
    for (let to = at; to < Math.min(line.length, at + BESIDE + 1); to++) {
      if (from === to) continue;
      names.push(slice(from, to));
      for (let cut = from; cut < to; cut++) {
        names.push(`${slice(cut + 1, to)} ${slice(from, cut)}`);
      }
    }
  }
  return names;
}

/** Where a word of a full name stood: the words around the name, as {@link beside} says them. */
interface Around {
  before: Set<string>;
  behind: Set<string>;
}

/**
 * The words of the full names a text held that may be left in what it became.
 *
 * @param before - The text as it was.
 * @param after - The text as it is.
 * @returns Those that stand there more often than they did out of a name,
 *   each once per line and per way it is counted; {@link isLeft} tells those left.
 */
export function halfNamesIn(before: string, after: string, read: HalvesRead): HalfName[] {
  const { namesIn, written = [], mayBeWritten, everyForm } = read;
  const was = readingsOfBoth(before, everyForm);
  const look = (lines: string): NameFound[] =>
    [...namesIn(lines, linksAndAddressesOf(lines))].sort((a, b) => a.start - b.start);
  const parted = look(was.parted);
  // Read joined for the names a tag cuts alone: two words it stands between are two.
  const joined = was.joined === was.parted ? [] : look(was.joined);
  const tags = joined.length > 0 ? tagsWithin(was) : [];
  let next = 0;
  const cut = joined.filter(({ start, end }) => {
    while (next < tags.length && tags[next]! <= start) next++;
    return next < tags.length && tags[next]! < end;
  });
  if (![...parted, ...cut].some(isAName)) return [];
  const over = byFirst([
    ...written,
    ...[...parted, ...joined].map(({ replacement }) => replacement),
  ]);
  const words = new Set([...over.values()].flat(2));
  const isWritten = (word: string): boolean => words.has(word) || mayBeWritten?.(word) === true;
  const is = readingsOfBoth(after, everyForm);
  return [
    { lines: was.parted, now: is.parted, names: parted.filter(isAName) },
    { lines: was.joined, now: is.joined, names: cut.filter(isAName) },
  ].flatMap(({ lines, now, names }) => {
    if (names.length === 0) return [];
    let held = linesOf(lines, linksAndAddressesOf(lines));
    let left = linesOf(now, linksAndAddressesOf(now));
    // A name written over two lines, "Hale\nRobin", is struck whole.
    strike(left.flat(), over);
    // Cut to its field, a text has fewer lines than it had: read as one.
    if (held.length !== left.length) [held, left] = [[held.flat()], [left.flat()]];
    return halvesOfLines(held, left, names, { now, isWritten });
  });
}

/** Whether a name found is a full one, in words of its own. */
const isAName = (name: NameFound): boolean => isFullName(name) && name.together === undefined;

/** A reading of what a text became, and whether a word is one of a name written there. */
interface Became {
  now: string;
  isWritten: (word: string) => boolean;
}

/** {@link halfNamesIn}, of the lines of one reading, `names` in their order. */
function halvesOfLines(
  held: Word[][],
  left: Word[][],
  names: readonly NameFound[],
  became: Became,
): HalfName[] {
  const halves: HalfName[] = [];
  let next = 0;
  for (const [at, line] of held.entries()) {
    const sought = new Map<string, Around>();
    for (let first = 0; first < line.length; first++) {
      const { start, end } = line[first]!;
      while (next < names.length && names[next]!.end <= start) next++;
      const name = names[next];
      if (!name || name.start >= end) continue;
      let past = first;
      while (past < line.length && line[past]!.start < name.end) past++;
      for (const each of line.slice(first, past)) {
        const { word } = each;
        delete each.word;
        if (word === undefined || word.length < SHORTEST || isAParticle(word)) continue;
        const around = sought.get(word) ?? { before: new Set(), behind: new Set() };
        const [ahead, after] = [beside(line, first - 1), beside(line, past)];
        if (ahead !== undefined) around.before.add(ahead);
        if (after !== undefined) around.behind.add(after);
        sought.set(word, around);
      }
      first = past - 1;
    }
    if (sought.size > 0) halves.push(...halvesOfALine(line, left[at]!, sought, became));
  }
  return halves;
}

/** Of the words looked for, those a line holds more often than the line it was did out of its names. */
function halvesOfALine(
  held: readonly Word[],
  left: readonly Word[],
  sought: ReadonlyMap<string, Around>,
  { now, isWritten }: Became,
): HalfName[] {
  const placesIn = (line: readonly Word[]): Map<string, number[]> => {
    const places = new Map<string, number[]>();
    for (const [at, { word }] of line.entries()) {
      if (word === undefined || !sought.has(word)) continue;
      const others = places.get(word) ?? [];
      others.push(at);
      places.set(word, others);
    }
    return places;
  };
  const before = placesIn(held);
  const halves: HalfName[] = [];
  for (const [word, places] of placesIn(left)) {
    const { before: ahead, behind } = sought.get(word)!;
    const say = (isThere: (line: readonly Word[], at: number) => boolean): boolean => {
      const there = places.filter((at) => isThere(left, at));
      const had = (before.get(word) ?? []).filter((at) => isThere(held, at)).length;
      if (there.length <= had) return false;
      halves.push({
        word: now.slice(left[there[0]!]!.start, left[there[0]!]!.end),
        places: there.map((at) => namesAt(now, left, at)),
        held: had,
      });
      return true;
    };
    say(() => true);
    say((line, at) => [at - 1, at + 1].some((next) => isWritten(beside(line, next) ?? EDGE)));
    for (const one of ahead) say((line, at) => beside(line, at - 1) === one);
    for (const one of behind) say((line, at) => beside(line, at + 1) === one);
  }
  return halves;
}

/**
 * Whether the word of a name was left, once the names written are known.
 *
 * @param isWritten - Whether a name is one the run wrote.
 */
export const isLeft = ({ places, held }: HalfName, isWritten: (name: string) => boolean): boolean =>
  places.filter((names) => !names.some(isWritten)).length > held;
