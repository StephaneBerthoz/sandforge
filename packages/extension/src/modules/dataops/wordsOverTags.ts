/**
 * What the tags of a rich text cut: "Astrid <span class=SpellE>Lindqvist</span>",
 * as Outlook marks each word its dictionary lacks, a last name first among
 * them, or "Qu<b>orvath</b>", as a search marks the letters it looked for.
 * Redact reads each part between two tags by itself, and the verification a
 * line without its tags: the name of someone else was left there, and counted.
 *
 * Pure: a text and its tags in, the lines to read and their changes out.
 */

import { maySpellASign } from './disguisedAddresses.js';
import { BESIDE_REACH } from './firstNameAlone.js';
import { PiecesRead, type Change, type Piece } from './textReading.js';

/** What a line of a rich text reads without its tags, about those that may cut a name. */
export interface LineOverTags {
  readonly text: string;
  /** What stands right before it and right after it on its line, as far as a name is read by it. */
  readonly ahead: string;
  readonly behind: string;
  /** Where it starts in the line, the line in the text, and what the line reads. */
  readonly at: number;
  readonly from: number;
  readonly read: PiecesRead;
  readonly tags: readonly Piece[];
}

/** An entity that writes a letter, or the space no line is cut at. */
const ENTITY = String.raw`&(?!amp;|lt;|gt;|quot;)#?\w{2,10};`;

/** What a name or an address holds right before a tag, or after one: a letter, a digit, or a sign between two. */
const WORD_BEFORE = new RegExp(
  String.raw`(?:[\p{L}\p{M}\p{N}]|[\p{L}\p{N}][@._-]|${ENTITY})$`,
  'u',
);
const WORD_AFTER = new RegExp(
  String.raw`^(?:[\p{L}\p{M}\p{N}]|[@._-](?=[\p{L}\p{N}])|${ENTITY})`,
  'u',
);

/** Digits and their signs on both sides of a tag, "2026</b>-12-01": a number, and no name nor address. */
const NUMBER_BEFORE = /(?:^|[^\p{L}\p{N}@._;-])[\d.-]+$/u;
const NUMBER_AFTER = /^[\d.-]+(?:$|[^\p{L}\p{N}@._&-])/u;

/** What may stand between two words of a name, on either side of a tag. */
const BETWEEN = String.raw`(?:\s|&nbsp;|&#160;|[.,'\u2019-])`;
const BETWEEN_BEFORE = new RegExp(`${BETWEEN}{0,8}$`);
const BETWEEN_AFTER = new RegExp(`^${BETWEEN}{0,8}`);

/** The most characters an entity and what stands between two words take. */
const NEAR = 24;

/** Where the last word of some that a name may begin with starts; before the first, where none is. */
export type LastBeginning = (words: string) => number;

/** Whether a character is a letter from A to Z, told by its code: most of those beside a tag are. */
const isAToZ = (code: number): boolean => (code | 32) >= 97 && (code | 32) <= 122;

const SPACE = 32;

/** How a name may run over a place of a line: within one of its words, between two, or not at all. */
function sidesOf(line: string, place: number): 'within' | 'between' | undefined {
  // Most stand after a letter or a space, and before one: told without a slice of the line.
  const [last, first] = [line.charCodeAt(place - 1), line.charCodeAt(place)];
  const endsAWord = isAToZ(last) || (last === SPACE && isAToZ(line.charCodeAt(place - 2)));
  const startsAWord = isAToZ(first) || (first === SPACE && isAToZ(line.charCodeAt(place + 1)));
  if (endsAWord && startsAWord) return last === SPACE || first === SPACE ? 'between' : 'within';
  const before = line.slice(Math.max(0, place - NEAR), place);
  const after = line.slice(place, place + NEAR);
  if (WORD_AFTER.test(after) && WORD_BEFORE.test(before)) {
    // A phone of the record is looked for as what begins before the tag is.
    return NUMBER_BEFORE.test(before) && NUMBER_AFTER.test(after) ? 'between' : 'within';
  }
  if (!WORD_AFTER.test(after.replace(BETWEEN_AFTER, ''))) return undefined;
  return WORD_BEFORE.test(before.replace(BETWEEN_BEFORE, '')) ? 'between' : undefined;
}

/** A link up to the end of a text, as a tag right after it ends it; the tags within it are its own. */
const ENDS_ON_A_LINK = /\b(?:https?:\/\/|www\.)(?:[^\s<>"']|<[^<>]*>)*$/i;

/** The most characters of a link, and of its tags, before the one that ends it. */
const LINK_REACH = 300;

/**
 * What a tag of a line reads: nothing, or a space where it closes what holds a
 * link, "https://x.example/p</a>Astrid": the word after it is none of the link's.
 *
 * @param from - Where its line starts in the text.
 */
export function readsAs(
  { index, found }: { index: number; found: string },
  text: string,
  from: number,
): string {
  const name = /^<\/([\w:-]+)/.exec(found)?.[1];
  const link =
    name && ENDS_ON_A_LINK.exec(text.slice(Math.max(from, index - LINK_REACH), index))?.[0];
  if (!link) return '';
  // "https://x.example/in/<b>astrid</b>-lindqvist" goes on: what the tag closes began within the link.
  const theirs = [...link.matchAll(new RegExp(`<(/?)${name}(?![\\w:-])`, 'gi'))];
  const opened = theirs.filter(([, closes]) => closes === '').length;
  return 2 * opened > theirs.length ? '' : ' ';
}

/**
 * The stretches of a line to read, each whole words, one for tags near one
 * another: about the tags within a word, and those a name may begin before.
 */
function stretchesOf(
  line: string,
  places: readonly number[],
  lastBeginning: LastBeginning,
): Array<[start: number, end: number]> {
  const stretches: Array<[number, number]> = [];
  const isSpace = (at: number): boolean => /\s/.test(line.charAt(at));
  let last: [number, number] | undefined;
  // Each word before a tag is read once, however many tags come after it.
  let readTo = 0;
  let beginning = -1;
  // About the sign of an address spelled out, "<b>zq</b> (at) acme.example", or a dot of it.
  const spells = maySpellASign(line);
  const isNearASign = (place: number): boolean =>
    spells && maySpellASign(line.slice(Math.max(0, place - BESIDE_REACH), place + BESIDE_REACH));
  for (const place of places) {
    const sides = isNearASign(place) ? 'within' : sidesOf(line, place);
    if (sides === undefined) continue;
    if (sides === 'between') {
      const from = Math.max(readTo, place - BESIDE_REACH);
      const begins = lastBeginning(line.slice(from, place));
      if (begins >= 0) beginning = from + begins;
      readTo = place;
      if (beginning < Math.max(0, place - BESIDE_REACH)) continue;
    }
    const past = last?.[1] ?? 0;
    let start = Math.max(past, place - BESIDE_REACH);
    while (start > past && !isSpace(start - 1)) start--;
    let end = Math.max(past, Math.min(line.length, place + BESIDE_REACH));
    while (end < line.length && !isSpace(end)) end++;
    if (last && start === past) last[1] = end;
    else stretches.push((last = [start, end]));
  }
  return stretches;
}

/**
 * The lines a rich text reads without its tags, about each tag that may cut a name.
 *
 * @param tags - In order, those the text is cut at.
 * @param endsNoLine - Whether what stands before a tag goes on after it.
 * @param lastBeginning - Where a name may begin in the words before a tag, one
 *   that stands between two words.
 */
export function linesOverTags(
  text: string,
  tags: ReadonlyArray<{ index: number; found: string }>,
  endsNoLine: (tag: string) => boolean,
  lastBeginning: LastBeginning,
): LineOverTags[] {
  const lines: LineOverTags[] = [];
  let from = 0;
  let cuts: Piece[] = [];
  const read = (end: number): void => {
    if (cuts.length === 0) return;
    const line = new PiecesRead(text.slice(from, end), cuts);
    const places: number[] = [];
    let gone = 0;
    for (const cut of cuts) {
      const place = cut.start - gone;
      if (place !== places.at(-1)) places.push(place);
      gone += cut.end - cut.start - cut.reads.length;
    }
    for (const [start, stop] of stretchesOf(line.text, places, lastBeginning)) {
      lines.push({
        text: line.text.slice(start, stop),
        ahead: line.text.slice(Math.max(0, start - BESIDE_REACH), start),
        behind: line.text.slice(stop, stop + BESIDE_REACH),
        at: start,
        from,
        read: line,
        tags: cuts,
      });
    }
  };
  for (const tag of tags) {
    const { index, found } = tag;
    const end = index + found.length;
    if (endsNoLine(found)) {
      cuts.push({ start: index - from, end: end - from, reads: readsAs(tag, text, from) });
    } else {
      read(index);
      from = end;
      cuts = [];
    }
  }
  read(text.length);
  return lines;
}

/** The sign of an address, as a rich text writes it. */
const SIGN_OF_AN_ADDRESS = /@|%40|&commat;|&#(?:0*64|x0*40);/i;

type Stretch = Pick<Change, 'start' | 'end'>;

const overlaps = (one: Stretch, other: Stretch): boolean =>
  one.start < other.end && other.start < one.end;

/** What is left of some stretches of a text once others, in order, are out of them. */
function without(stretches: readonly Stretch[], others: readonly Stretch[]): Stretch[] {
  let left = [...stretches];
  for (const other of others) {
    left = left.flatMap((each) =>
      overlaps(each, other)
        ? [
            { start: each.start, end: other.start },
            { start: other.end, end: each.end },
          ].filter(({ start, end }) => start < end)
        : [each],
    );
  }
  return left;
}

/** The parts of a stretch of a line between its tags, as the text writes them. */
function partsOf({ from, read, tags }: LineOverTags, start: number, end: number): Stretch[] {
  const [first, last] = [read.startOf(start), read.endOf(end)];
  const within = tags.filter((tag) => tag.start < last && first < tag.end);
  return without([{ start: first, end: last }], within).map((part) => ({
    start: part.start + from,
    end: part.end + from,
  }));
}

/**
 * The changes of a rich text, with those a line reads over its tags. Each tag
 * stays, and what it says in its attributes becomes what it did: what replaces
 * a name stands where its first letters stood. A name each half of which was
 * replaced by itself stays so, each in its tag, and so does an address whole
 * between two: "<b>Email</b>zq@acme.example" is no "Emailzq@acme.example".
 *
 * @param changes - Those of the text, each part between two tags read by itself, in order.
 * @param lines - What its lines read, in order, each with the changes of what it reads.
 */
export function withWordsOverTags(
  text: string,
  changes: readonly Change[],
  lines: ReadonlyArray<{ line: LineOverTags; found: readonly Change[] }>,
): Change[] {
  const written: Change[] = [];
  let next = 0;
  for (const { line, found } of lines) {
    for (const change of found) {
      const [start, end] = [change.start + line.at, change.end + line.at];
      if (!line.read.runsOverACut(start, end)) continue;
      const parts = partsOf(line, start, end);
      const last = parts.at(-1);
      if (!last) continue;
      // Those before it stay; the ones it runs over are few.
      while (next < changes.length && changes[next].end <= parts[0].start) {
        written.push(changes[next++]);
      }
      let past = next;
      while (past < changes.length && changes[past].start < last.end) past++;
      const beside = changes.slice(next, past);
      const theirs = beside.filter((other) => parts.some((part) => overlaps(part, other)));
      const isReplaced = !without(parts, theirs).some((left) =>
        /[\p{L}\p{N}]/u.test(text.slice(left.start, left.end)),
      );
      const holdsAnAddress = theirs.some((other) =>
        SIGN_OF_AN_ADDRESS.test(text.slice(other.start, other.end)),
      );
      if (isReplaced || holdsAnAddress) continue;
      // One that goes on past the name keeps its own place.
      const isPast = (other: Change): boolean =>
        other.start < parts[0].start || other.end > last.end;
      const kept = beside.filter((other) => !theirs.includes(other) || isPast(other));
      const taken = without(parts, theirs.filter(isPast)).map((part, at) => ({
        ...part,
        replacement: at === 0 ? change.replacement : '',
      }));
      written.push(...[...kept, ...taken].sort((a, b) => a.start - b.start));
      next = past;
    }
  }
  return [...written, ...changes.slice(next)];
}
