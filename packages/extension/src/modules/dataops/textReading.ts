/**
 * A text as it reads, and a change of what it reads written back where it
 * stands: `zq%40acme.example` reads `zq@acme.example`, and what replaces the
 * address is written escaped as the address was. Everything around a change
 * keeps the bytes it had.
 *
 * Pure: texts in, texts and places out.
 */

import { readInPlainDigits } from '@sandforge/shared';

/** A change of a text: what stands from `start` to `end` becomes `replacement`. */
export interface Change {
  start: number;
  end: number;
  replacement: string;
}

/** What a text reads once something it writes otherwise is read. */
export interface Reading {
  readonly text: string;
  /**
   * The changes of what it reads as changes of what is written, each encoded
   * as what it replaces was.
   *
   * @param changes - In order, none over another.
   */
  back(changes: readonly Change[]): Change[];
}

/** A stretch of what is written, and what it reads: nothing, for a sign that only cuts a word. */
export interface Piece {
  start: number;
  end: number;
  reads: string;
}

/**
 * Every match of a global pattern in a text, where a text holds none most of
 * the time: `matchAll` makes the pattern anew at each call, which costs more
 * than to read a short text by it.
 */
export const matchesIn = (text: string, pattern: RegExp): Iterable<RegExpExecArray> =>
  text.search(pattern) === -1 ? [] : text.matchAll(pattern);

/** How many of some in order come before the first one that is past a bound. */
export function countUpTo<T>(all: readonly T[], isWithin: (value: T) => boolean): number {
  let low = 0;
  let high = all.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (isWithin(all[middle])) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** A text read by its pieces, everything between them as it is written. */
export class PiecesRead implements Reading {
  readonly text: string;

  /** Where each piece starts and ends in what is read. */
  private readonly from: number[] = [];
  private readonly to: number[] = [];

  /**
   * @param pieces - In order, none over another.
   * @param encoded - What replaces a stretch as it is written there; as it is, where absent.
   */
  constructor(
    protected readonly written: string,
    protected readonly pieces: readonly Piece[],
    private readonly encoded: (replacement: string, stretch: string, start: number) => string = (
      replacement,
    ) => replacement,
  ) {
    let text = '';
    let at = 0;
    for (const { start, end, reads } of pieces) {
      text += written.slice(at, start);
      this.from.push(text.length);
      text += reads;
      this.to.push(text.length);
      at = end;
    }
    this.text = text + written.slice(at);
  }

  /** Where the character at a place of what is read starts in what is written. */
  startOf(place: number): number {
    const past = countUpTo(this.to, (to) => to <= place);
    // Within a piece of several characters, the piece starts it.
    if (past < this.pieces.length && this.from[past] < place) return this.pieces[past].start;
    return past === 0 ? place : place - this.to[past - 1] + this.pieces[past - 1].end;
  }

  /** Where the character before a place of what is read ends in what is written: before a sign read as nothing. */
  endOf(place: number): number {
    const past = countUpTo(this.from, (from) => from < place);
    if (past === 0) return place;
    const { end } = this.pieces[past - 1];
    return place <= this.to[past - 1] ? end : place - this.to[past - 1] + end;
  }

  /** Whether a stretch of what is read runs over a sign read as nothing. */
  runsOverACut(start: number, end: number): boolean {
    const first = countUpTo(this.from, (from) => from <= start);
    return first < this.from.length && this.from[first] < end;
  }

  back(changes: readonly Change[]): Change[] {
    return changes.map(({ start, end, replacement }) => {
      const from = this.startOf(start);
      const to = this.endOf(end);
      const stretch = this.written.slice(from, to);
      return { start: from, end: to, replacement: this.encoded(replacement, stretch, from) };
    });
  }
}

/** Those of some changes that are over a stretch of their text: they are in order, none over another. */
export function overlapping(
  changes: readonly Change[],
  { start, end }: Pick<Change, 'start' | 'end'>,
): Change[] {
  const first = countUpTo(changes, (change) => change.end <= start);
  let past = first;
  while (past < changes.length && changes[past].start < end) past++;
  return changes.slice(first, past);
}

/** Says whether a stretch is over none of some others, which may come in any order and be over each other. */
export function apartFrom(
  stretches: Iterable<readonly [number, number]>,
): (start: number, end: number) => boolean {
  // Joined where they touch, so that the first to end past a place says it.
  const joined: Array<[number, number]> = [];
  for (const [start, end] of [...stretches].sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else joined.push([start, end]);
  }
  return (start, end) => {
    const next = joined[countUpTo(joined, (stretch) => stretch[1] <= start)];
    return next === undefined || next[0] >= end;
  };
}

/** A text through several readings, each of what the one before it reads; undefined where it reads as written. */
export function readThrough(
  written: string,
  readings: ReadonlyArray<(text: string) => Reading | undefined>,
): Reading | undefined {
  const read: Reading[] = [];
  let text = written;
  for (const readAs of readings) {
    const reading = readAs(text);
    if (!reading) continue;
    read.push(reading);
    text = reading.text;
  }
  if (read.length === 0) return undefined;
  return {
    text,
    back: (changes) => read.reduceRight((all, reading) => reading.back(all), [...changes]),
  };
}

/**
 * A text with each digit of another script read as the one from 0 to 9 it
 * writes: typed in Arabic digits, a phone, a card or an IBAN stayed in clear.
 * What replaces one is written as it is anywhere else. Undefined where it
 * holds none.
 */
export function digitsRead(text: string): Reading | undefined {
  const read = readInPlainDigits(text);
  if (read.text === text) return undefined;
  return {
    text: read.text,
    back: (changes) =>
      changes.map((change) => ({
        ...change,
        start: read.at(change.start),
        end: read.at(change.end),
      })),
  };
}

/** Changes of a part of a text, as changes of the text the part starts at `by`. */
export const shifted = (changes: readonly Change[], by: number): Change[] =>
  changes.map((change) => ({ ...change, start: change.start + by, end: change.end + by }));

/** A text with changes made: the text itself where there is none. */
export function changed(text: string, changes: readonly Change[]): string {
  let written = '';
  let at = 0;
  for (const { start, end, replacement } of changes) {
    written += text.slice(at, start) + replacement;
    at = end;
  }
  return at === 0 && changes.length === 0 ? text : written + text.slice(at);
}
