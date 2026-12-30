/**
 * The encoded words of an email's headers (RFC 2047): `=?UTF-8?B?…?=`,
 * `=?iso-8859-1?Q?Z=E9lie?=`. Kept in a text as they were sent, they held the
 * name of whoever wrote in a form nothing compared with it.
 *
 * Two of them side by side are one text, the space or the folded line between
 * them left out, a character cut between the two among it. What is changed in
 * one is encoded again in the charset and the way it had, UTF-8 where that
 * charset has no way to write it, and split where a word would run past what
 * the standard allows; a word nothing is changed in keeps its bytes.
 *
 * One that cannot be read, a charset the platform does not know or bytes that
 * are no text, says nothing of what it holds: it is written as a neutral word.
 *
 * Pure: a text in, what it reads out.
 */

import { charsetOf, type Charset, type CharacterRead } from './charsets.js';
import { changed, PiecesRead, type Change, type Piece, type Reading } from './textReading.js';

/** The start of one, and the rest of it up to its end; or up to a space, where it has none. */
const WORD = /=\?([\w.:+-]+)(?:\*[\w-]*)?\?([bq])\?(?:([^?\r\n]*)\?=|[^\s<>]*)/gi;

/** What stands between two that are one text: spaces, and the end of a folded line. */
const FOLDED = /^(?:[ \t]|\r?\n[ \t])*$/;

/** The most characters of one. */
const LONGEST = 75;

/** What Q writes as it is: anything else is its bytes. */
const PLAIN_IN_Q = /^[A-Za-z0-9!*+\-/]$/;

const BASE_64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** One of them as it is written. */
interface Written {
  start: number;
  end: number;
  charset: string;
  /** `B` or `Q`, in its case. */
  way: string;
  /** Its bytes, and where each is written; undefined for one that is broken. */
  bytes: number[] | undefined;
  places: Array<[number, number]>;
}

/** One, or several that share a character: what they read as one text. */
interface Unit {
  words: readonly Written[];
  /** What it reads; undefined where it cannot be read. */
  text: string | undefined;
  /** Of a word in Q, where each character of what it reads is written, and where the last one ends. */
  places?: Array<[number, number]>;
}

const isQ = (way: string): boolean => way.toLowerCase() === 'q';

/** The bytes of a word in Q, and where each is written; none where a character of it is no byte of its charset. */
function bytesOfQ(
  text: string,
  at: number,
  charset: Charset | undefined,
): Pick<Written, 'bytes' | 'places'> {
  const bytes: number[] = [];
  const places: Array<[number, number]> = [];
  for (const { 0: sign, index } of text.matchAll(/=[\da-f]{2}|[\s\S]/giu)) {
    const isEscaped = sign.length === 3;
    const own = isEscaped
      ? [parseInt(sign.slice(1), 16)]
      : sign <= '\u007f'
        ? [sign === '_' ? 0x20 : sign.charCodeAt(0)]
        : charset?.write(sign);
    if (own === undefined) return { bytes: undefined, places: [] };
    for (const byte of own) {
      bytes.push(byte);
      places.push([at + index, at + index + sign.length]);
    }
  }
  return { bytes, places };
}

function bytesOfB(text: string): number[] | undefined {
  const plain = text.replace(/\s+/g, '');
  if (!BASE_64.test(plain) || plain.replace(/=+$/, '').length % 4 === 1) return undefined;
  return [...Buffer.from(plain, 'base64')];
}

function wordsIn(text: string): Written[] {
  return [...text.matchAll(WORD)].map((match): Written => {
    const { 0: all, 1: charset, 2: way, 3: body, index: start } = match;
    const word = { start, end: start + all.length, charset, way, places: [] };
    if (body === undefined) return { ...word, bytes: undefined };
    if (!isQ(way)) return { ...word, bytes: bytesOfB(body) };
    return { ...word, ...bytesOfQ(body, word.end - 2 - body.length, charsetOf(charset)) };
  });
}

/** Where each character of a word in Q is written, one place for each code unit it reads. */
function placesOf(word: Written, read: readonly CharacterRead[]): Array<[number, number]> {
  let at = 0;
  return read.flatMap(({ char, bytes }) => {
    const place: [number, number] = [word.places[at][0], word.places[at + bytes - 1][1]];
    at += bytes;
    return Array.from({ length: char.length }, () => place);
  });
}

/** The most bytes of a character before the place it is cut at. */
const CUT_BYTES = 3;

/**
 * How many bytes at the end of these begin a character they do not finish, 0
 * where they finish each; undefined where they are no text of the charset.
 */
function cutAtTheEnd(charset: Charset, bytes: readonly number[]): number | undefined {
  for (let cut = 0; cut <= Math.min(CUT_BYTES, bytes.length); cut++) {
    if (charset.text(Uint8Array.from(bytes.slice(0, bytes.length - cut))) !== undefined) return cut;
  }
  return undefined;
}

/** The words of a text as they are read, those that share a character together. */
function unitsOf(text: string, words: readonly Written[]): Unit[] {
  /** Where a character was cut that the words after it do not finish: each is followed once. */
  const lost = new Set<string>();
  const follows = (at: number): boolean =>
    words[at].charset.toLowerCase() === words[at - 1].charset.toLowerCase() &&
    FOLDED.test(text.slice(words[at - 1].end, words[at].start));
  /** The first word past those it takes to finish each character of one; undefined where none do. */
  const pastOf = (at: number, charset: Charset): number | undefined => {
    const cuts: string[] = [];
    let begun: number[] = [];
    for (let past = at; past < words.length && (past === at || follows(past)); past++) {
      const { bytes: own } = words[past];
      const bytes = own && [...begun, ...own];
      const cut = bytes && cutAtTheEnd(charset, bytes);
      if (cut === 0) return past + 1;
      if (bytes === undefined || cut === undefined) break;
      begun = bytes.slice(-cut);
      const place = `${past} ${begun.join()}`;
      if (lost.has(place)) break;
      cuts.push(place);
    }
    for (const place of cuts) lost.add(place);
    return undefined;
  };
  const units: Unit[] = [];
  for (let at = 0; at < words.length;) {
    const charset = charsetOf(words[at].charset);
    const past = charset && pastOf(at, charset);
    const own = words.slice(at, past ?? at + 1);
    const bytes =
      past === undefined ? undefined : Uint8Array.from(own.flatMap((word) => word.bytes ?? []));
    const read = bytes && charset?.text(bytes);
    const characters =
      bytes && read !== undefined && own.length === 1 && isQ(own[0].way)
        ? charset?.characters(bytes)
        : undefined;
    units.push({
      words: read === undefined ? own.slice(0, 1) : own,
      text: read,
      ...(characters ? { places: placesOf(own[0], characters) } : {}),
    });
    at += read === undefined ? 1 : own.length;
  }
  return units;
}

/** A character as Q writes it. */
const inQ = (char: string, bytes: Uint8Array): string => {
  if (char === ' ') return '_';
  if (PLAIN_IN_Q.test(char)) return char;
  return Array.from(bytes, (byte) => `=${byte.toString(16).toUpperCase().padStart(2, '0')}`).join(
    '',
  );
};

/** A text in encoded words, as many as it takes, none past the length allowed nor cut within a character. */
function encodedAs(text: string, { charset, way }: Written, between: string): string {
  const one = text.replace(/[\r\n]+/g, '');
  const own = charsetOf(charset);
  const isItsOwn = own?.write(one) !== undefined;
  const label = isItsOwn ? charset : 'UTF-8';
  const bytesOf = (part: string): Buffer =>
    (isItsOwn ? own?.write(part) : undefined) ?? Buffer.from(part, 'utf8');
  const written = (part: string): string =>
    isQ(way)
      ? [...part].map((char) => inQ(char, bytesOf(char))).join('')
      : bytesOf(part).toString('base64');
  const room = LONGEST - `=?${label}?${way}??=`.length;
  const parts: string[] = [];
  let part = '';
  for (const char of one) {
    if (part !== '' && written(part + char).length > room) {
      parts.push(part);
      part = '';
    }
    part += char;
  }
  if (part !== '') parts.push(part);
  return parts.map((each) => `=?${label}?${way}?${written(each)}?=`).join(between);
}

/** A text by its encoded words: see the module's comment. */
class WordsRead implements Reading {
  readonly text: string;

  private readonly read: PiecesRead;

  /** Where each unit stands in what is read. */
  private readonly places: Array<readonly [number, number]>;

  constructor(
    private readonly written: string,
    private readonly units: readonly Unit[],
    private readonly neutral: string,
  ) {
    const pieces: Piece[] = [];
    this.places = [];
    let from = 0;
    let at = 0;
    units.forEach((unit, index) => {
      const { start, end } = this.standsAt(index);
      const areOneText =
        index > 0 &&
        units[index - 1].text !== undefined &&
        unit.text !== undefined &&
        FOLDED.test(written.slice(at, start));
      if (areOneText) pieces.push({ start: at, end: start, reads: '' });
      else from += start - at;
      const reads = unit.text ?? neutral;
      pieces.push({ start, end, reads });
      this.places.push([from, from + reads.length]);
      from += reads.length;
      at = end;
    });
    this.read = new PiecesRead(written, pieces);
    this.text = this.read.text;
  }

  private standsAt(unit: number): { start: number; end: number } {
    const { words } = this.units[unit];
    return { start: words[0].start, end: words[words.length - 1].end };
  }

  back(changes: readonly Change[]): Change[] {
    const all: Change[] = [];
    /** Changes that share a word, and the units they are in. */
    let shared: { first: number; last: number; changes: Change[] } | undefined;
    const close = (): void => {
      if (shared) all.push(...this.encodedAgain(shared.first, shared.last, shared.changes));
      shared = undefined;
    };
    for (const change of changes) {
      const [first, last] = this.unitsOver(change);
      if (first === undefined || last === undefined) {
        close();
        all.push(...this.read.back([change]));
        continue;
      }
      if (shared && first <= shared.last) {
        shared.last = Math.max(shared.last, last);
        shared.changes.push(change);
      } else {
        close();
        shared = { first, last, changes: [change] };
      }
    }
    close();
    // What cannot be read is written as a neutral word, unless it went already.
    this.units.forEach((unit, at) => {
      if (unit.text !== undefined) return;
      const { start, end } = this.standsAt(at);
      if (all.some((change) => change.start < end && start < change.end)) return;
      all.push({ start, end, replacement: this.neutral });
    });
    return all.sort((a, b) => a.start - b.start);
  }

  /** The first and the last unit a change stands in, if any. */
  private unitsOver({ start, end }: Change): [first?: number, last?: number] {
    let first: number | undefined;
    let last: number | undefined;
    this.places.forEach(([from, to], at) => {
      if (from >= end || to <= start || this.units[at].text === undefined) return;
      first ??= at;
      last = at;
    });
    return [first, last];
  }

  /** The words changes stand in, encoded again with them. */
  private encodedAgain(first: number, last: number, changes: readonly Change[]): Change[] {
    const [from] = this.places[first];
    const [, to] = this.places[last];
    const start = Math.min(from, changes[0].start);
    const end = Math.max(to, changes[changes.length - 1].end);
    const own = this.units[first];
    const inPlace =
      first === last && start === from && end === to && this.inPlace(own, from, changes);
    if (inPlace) return inPlace;
    const text = changed(
      this.text.slice(start, end),
      changes.map((change) => ({
        ...change,
        start: change.start - start,
        end: change.end - start,
      })),
    );
    const [word] = own.words;
    const next = this.units.slice(first, last + 1).flatMap(({ words }) => words)[1];
    const between = next ? this.written.slice(word.end, next.start) : '';
    return [
      {
        start: start < from ? this.read.startOf(start) : this.standsAt(first).start,
        end: end > to ? this.read.endOf(end) : this.standsAt(last).end,
        replacement: encodedAs(text, word, between !== '' && FOLDED.test(between) ? between : ' '),
      },
    ];
  }

  /** The same within one word in Q, each character of it written by itself: the others keep their bytes. */
  private inPlace(
    { places, words: [word] }: Unit,
    from: number,
    changes: readonly Change[],
  ): Change[] | undefined {
    const charset = charsetOf(word.charset);
    if (!places || !charset) return undefined;
    const all: Change[] = [];
    for (const { start, end, replacement } of changes) {
      const bytes = charset.write(replacement);
      if (bytes === undefined) return undefined;
      const written = [...replacement].map((char) => inQ(char, charset.write(char) ?? bytes));
      all.push({
        start: places[start - from][0],
        end: places[end - 1 - from][1],
        replacement: written.join(''),
      });
    }
    const grown = all.reduce(
      (sum, { start, end, replacement }) => sum + replacement.length - (end - start),
      0,
    );
    const length = word.end - word.start;
    return length + grown <= Math.max(LONGEST, length) ? all : undefined;
  }
}

/**
 * A text with its encoded words read; undefined where it holds none.
 *
 * @param neutral - What is written over one that cannot be read.
 */
export function encodedWordsRead(text: string, neutral: string): Reading | undefined {
  if (!text.includes('=?')) return undefined;
  const words = wordsIn(text);
  return words.length === 0 ? undefined : new WordsRead(text, unitsOf(text, words), neutral);
}
