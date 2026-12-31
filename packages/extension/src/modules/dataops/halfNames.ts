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
 * The words of a link, and those an underscore joins, are read the same way,
 * as a line of their own: "/in/isaure-Perrin", "CV_Isaure_Perrin.pdf". A name
 * written with nothing between its two, "IsaureQuillfeather", "佐藤健", or as
 * a login, "iquillfeather", leaves no word: each of the two is looked for at
 * either end of a word there, "IsaurePerrin".
 *
 * Pure: texts in, words out, in a time in proportion to their length.
 */

import { isAParticle } from './commonLastNames.js';
import { emailsIn, ownPartOf } from './emailsInText.js';
import { folded } from './firstNameAlone.js';
import { partsOfAMessage } from './mimeBodies.js';
import { isFullName, underscoredIn, wordsJoinedIn } from './namesInLinks.js';
import { loginsIn } from './namesRunTogether.js';
import { wordsJoined } from './textAsRead.js';
import { countUpTo } from './textReading.js';
import {
  linesAsRead,
  linksAndAddressesOf,
  type NameFound,
  type NamesAround,
} from './textRedaction.js';
import { linksOf } from './webAddresses.js';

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
  /** What tells a word of a name a tag cuts, and whose a login is, as the run did. */
  around?: Pick<NamesAround, 'isOfAName' | 'loginOf'>;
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

/** One letter, an initial; in Japanese, a name. */
const INITIAL = /^[^\u3005\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3]$/;

/** Stands for the edge of a line beside a word. */
const EDGE = '';

/** What stands where a tag parts two words in one of the two readings of a rich text, and nothing in the other. */
const APART = ' |||| ';

/** What stands between two readings in one text: no name goes on over it. */
const ENDS = '\n||||\n';

/** A text read in one, its parts by their lines, in each way they read (`linesAsRead`). */
interface TextRead {
  parted: string;
  joined: string;
  overTags: string;
}

function readingsOf(text: string, { everyForm, around }: HalvesRead): TextRead {
  const parts = everyForm
    ? partsOfAMessage(text).flatMap(({ written, reading, isAFile }) =>
        isAFile ? [] : [reading?.text ?? written],
      )
    : [text];
  const read = parts.map((part) => linesAsRead(part, everyForm, around?.isOfAName));
  const inOne = (of: (lines: (typeof read)[number]) => string): string => read.map(of).join(ENDS);
  return {
    parted: inOne(({ parted }) => parted),
    joined: inOne(({ joined }) => joined),
    overTags: inOne(({ overTags, parted }) => overTags.at(-1) ?? parted),
  };
}

/** Where a tag stands within a word of a text read joined, "Quill<span>feather</span>", or between two. */
function tagsWithin({ parted, joined }: TextRead): number[] {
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

/** What was written over names, by the first word of each: its words in one, and how many they are. */
interface Written {
  names: Set<string>;
  /** The most first. */
  lengths: number[];
}

function byFirst(written: Iterable<string | null>): Map<string, Written> {
  const all = new Map<string, Written>();
  for (const value of new Set(written)) {
    const words = [...(value ?? '').matchAll(WORDS)].map(([word]) => folded(word));
    if (words.length === 0) continue;
    const others = all.get(words[0]!) ?? { names: new Set(), lengths: [] };
    others.names.add(words.join(' '));
    if (!others.lengths.includes(words.length)) others.lengths.push(words.length);
    all.set(words[0]!, others);
  }
  for (const { lengths } of all.values()) lengths.sort((a, b) => b - a);
  return all;
}

/** Strike out what was written over names, each word of any of them that stands there. */
function strike(words: Word[], written: ReadonlyMap<string, Written>): void {
  let past = 0;
  const struck = words.map(({ word }, at) => {
    const { names, lengths = [] } = written.get(word ?? EDGE) ?? {};
    const length = lengths.find((count) => {
      const there = words.slice(at, at + count).map((each) => each.word);
      return !there.includes(undefined) && names?.has(there.join(' '));
    });
    past = Math.max(past, at + (length ?? 0));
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
  const was = readingsOf(before, read);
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
  const overTags = was.overTags === was.parted ? [] : look(was.overTags);
  const joinedWords = everyForm ? wordsJoinedOf(was) : '';
  const inJoined = joinedWords === '' ? [] : [...namesIn(joinedWords, [])].filter(isAName);
  const all = [...parted, ...joined, ...overTags];
  const glued = everyForm ? gluedIn(was.joined, all, read) : { halves: [], logins: [] };
  const isNamed = [...parted, ...cut, ...overTags].some(isAName) || inJoined.length > 0;
  if (!isNamed && glued.halves.length === 0) return [];
  const over = byFirst([
    ...written,
    ...[...all, ...inJoined].map(({ replacement }) => replacement),
  ]);
  const words = new Set([...over.values()].flatMap(({ names }) => [...names].join(' ').split(' ')));
  const isWritten = (word: string): boolean => words.has(word) || mayBeWritten?.(word) === true;
  const is = readingsOf(after, read);
  const inWords = [
    { lines: was.parted, now: is.parted, names: parted.filter(isAName) },
    { lines: was.joined, now: is.joined, names: cut.filter(isAName) },
    { lines: was.overTags, now: is.overTags, names: overTags.filter(isAName) },
    {
      lines: joinedWords,
      now: inJoined.length > 0 ? wordsJoinedOf(is) : '',
      names: inJoined.sort((a, b) => a.start - b.start),
    },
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
  if (glued.halves.length === 0) return inWords;
  const names = [...(was.joined === was.parted ? parted : joined), ...glued.logins];
  return [...inWords, ...halvesOfWords(was.joined, is.joined, glued.halves, names, over, read)];
}

/** The words of the links of a text and of what an underscore joins (`wordsJoined`), each a line of its own. */
const wordsJoinedOf = ({ parted, joined }: TextRead): string =>
  [...wordsJoined(joined), ...(parted === joined ? [] : wordsJoined(parted))].join(ENDS);

/** A stretch of a text. */
type Stretch = Pick<NameFound, 'start' | 'end'>;

/**
 * Each of the two of the names a text writes with nothing between them, and
 * the last name of those it writes as a login; folded, but in Japanese. And
 * where these logins stand.
 */
function gluedIn(
  text: string,
  found: readonly NameFound[],
  { around }: HalvesRead,
): { halves: string[]; logins: Stretch[] } {
  const halves = new Set<string>();
  const take = (words: string | undefined): void => {
    for (const half of words?.split(' ') ?? []) {
      // The "le" of a login made of "Le Vorlatin" ends "example".
      if (!INITIAL.test(half) && !isAParticle(half)) halves.add(half);
    }
  };
  for (const { together, halves: own = [] } of found) {
    take(together);
    for (const half of own) halves.add(half);
  }
  const logins = (around?.loginOf ? loginsIn(text, linksOf(text)) : []).filter(
    ({ login, isAPage }) => {
      const theirs = around?.loginOf?.(login, !isAPage);
      take(theirs?.together ?? theirs?.last);
      return theirs !== undefined;
    },
  );
  return { halves: [...halves], logins };
}

/** A word of a text that begins or ends with one of some names, by that name. */
function wordsHolding(
  text: string,
  halves: readonly string[],
): Map<string, Array<{ start: number; end: number; at: number }>> {
  const held = new Map<string, Array<{ start: number; end: number; at: number }>>();
  const isJapanese = halves.filter((half) => IN_JAPANESE.test(half));
  const inLetters = new Set(halves.filter((half) => !IN_JAPANESE.test(half)));
  const lengths = [...new Set([...inLetters].map(({ length }) => length))];
  const take = (half: string, start: number, end: number, at: number): void => {
    const others = held.get(half) ?? [];
    others.push({ start, end, at });
    held.set(half, others);
  };
  for (const { 0: word, index } of text.matchAll(WORDS)) {
    const end = index + word.length;
    for (const half of IN_JAPANESE.test(word) ? isJapanese : []) {
      for (let at = word.indexOf(half); at !== -1; at = word.indexOf(half, at + half.length)) {
        take(half, index, end, index + at);
      }
    }
    if (lengths.length === 0) continue;
    const read = folded(word);
    // Read otherwise than letter for letter, its ends are not told in the text.
    const isPlain = read.length === word.length;
    for (const length of lengths) {
      if (length > read.length) continue;
      const [first, last] = [read.slice(0, length), read.slice(-length)];
      if (inLetters.has(first)) take(first, index, end, index);
      else if (inLetters.has(last)) take(last, index, end, isPlain ? end - length : index);
    }
  }
  return held;
}

/** In letters of Japan, China or Korea, which part no words. */
const IN_JAPANESE = /[\u3005\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3]/;

/** Whether a stretch of a text, told in their order, is over none of some others. */
function outOf(others: readonly Stretch[]): (stretch: Stretch) => boolean {
  // Those over one another as one: "https://x.example/in/astrid_lindqvist" is a link and words joined.
  const apart: Stretch[] = [];
  for (const { start, end } of [...others].sort((a, b) => a.start - b.start)) {
    const last = apart.at(-1);
    if (last && start < last.end) last.end = Math.max(last.end, end);
    else apart.push({ start, end });
  }
  return ({ start, end }) => {
    const other = apart[countUpTo(apart, (each) => each.end <= start)];
    return other === undefined || other.start >= end;
  };
}

/** Where the addresses of a text stand: whose each is, it says as a whole. */
const addressesOf = (text: string): Stretch[] =>
  emailsIn(text).map((found) => ({ start: ownPartOf(found)[0], end: found.end }));

/**
 * Of the names a text wrote with nothing between them, those half of which a
 * word of what it became holds.
 *
 * @param names - Where the text named someone, out of its links and its words joined.
 * @param over - What was written over names.
 */
function halvesOfWords(
  before: string,
  after: string,
  glued: readonly string[],
  names: readonly Stretch[],
  over: ReadonlyMap<string, Written>,
  { namesIn }: HalvesRead,
): HalfName[] {
  // The words of a name were to be replaced: they are none the text had besides.
  const joined = wordsJoinedIn(before, [...linksOf(before), ...underscoredIn(before)], (words) =>
    namesIn(words, []).filter(isAName),
  );
  const isHeld = outOf([...names, ...joined, ...addressesOf(before)]);
  // "Bonjour Paul" for someone, where the text said "PaulGarciaLopez" of another.
  const said = linesOf(after, []).flat();
  const isAWord = said.map(({ word }) => word !== undefined);
  strike(said, over);
  const struck = said.filter(({ word }, at) => isAWord[at] && word === undefined);
  const isThere = outOf([...addressesOf(after), ...struck]);
  const had = wordsHolding(before, glued);
  return Array.from(wordsHolding(after, glued)).flatMap(([half, all]): HalfName[] => {
    const places = all.filter(isThere);
    const held = (had.get(half) ?? []).filter(isHeld).length;
    if (places.length <= held) return [];
    const wordAt = (at: number): string => after.slice(at, at + half.length);
    return [
      {
        word: wordAt(places[0]!.at),
        places: places.map(({ start, end, at }) => {
          const rest = at > start ? after.slice(start, at) : after.slice(at + half.length, end);
          return [`${wordAt(at)} ${rest}`, `${rest} ${wordAt(at)}`, after.slice(start, end)];
        }),
        held,
      },
    ];
  });
}

/** Whether a name found is a full one, in words of its own. */
const isAName = (name: NameFound): boolean =>
  isFullName(name) && name.together === undefined && name.halves === undefined;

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
        if (word === undefined || INITIAL.test(word) || isAParticle(word)) continue;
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
  /** The places of a word by the word beside it, on one side: each neighbour is looked for once. */
  const byBeside = (
    line: readonly Word[],
    places: readonly number[],
    side: 1 | -1,
  ): Map<string | undefined, number[]> => {
    const by = new Map<string | undefined, number[]>();
    for (const at of places) {
      const word = beside(line, at + side);
      const others = by.get(word) ?? [];
      others.push(at);
      by.set(word, others);
    }
    return by;
  };
  const before = placesIn(held);
  const halves: HalfName[] = [];
  for (const [word, places] of placesIn(left)) {
    const around = sought.get(word)!;
    const had = before.get(word) ?? [];
    /** Say the places it stands at in one of the ways it is counted, where they are more than they were. */
    const say = (there: readonly number[] = [], then: readonly number[] = []): void => {
      if (there.length <= then.length) return;
      halves.push({
        word: now.slice(left[there[0]!]!.start, left[there[0]!]!.end),
        places: there.map((at) => namesAt(now, left, at)),
        held: then.length,
      });
    };
    const besideWritten = (line: readonly Word[], all: readonly number[]): number[] =>
      all.filter((at) => [at - 1, at + 1].some((next) => isWritten(beside(line, next) ?? EDGE)));
    say(places, had);
    say(besideWritten(left, places), besideWritten(held, had));
    for (const [side, words] of [
      [-1, around.before],
      [1, around.behind],
    ] as const) {
      const [there, then] = [byBeside(left, places, side), byBeside(held, had, side)];
      for (const one of words) say(there.get(one), then.get(one));
    }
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
