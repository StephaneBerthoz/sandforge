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
import { asThePageWrites, encodedRead, entitiesOf } from './encodedText.js';
import { BESIDE_REACH } from './firstNameAlone.js';
import { nameOfAnElement } from './pageTags.js';
import { countUpTo, overlapping, PiecesRead, type Change, type Piece } from './textReading.js';
import { linksOf } from './webAddresses.js';
import { UNSEEN_SIGN } from './wordsCut.js';
import {
  goesOnInLowerCase,
  beginsANumber,
  isANumberAfterAWord,
  isBeforeANumberOfItsOwn,
  isCutByOne,
  isWithinANumber,
  PARTED,
  readWithin,
  SIGN_BEFORE_ONE,
  whichHolds,
  type PhonesIn,
  type ReadsWithin,
} from './wordsParted.js';

/** A tag that raises or lowers what it holds, and the one that ends it. */
const RAISES = /^<su[bp](?![\w:-])/i;
const RAISES_NO_MORE = /^<\/su[bp](?![\w:-])/i;

/** What a note says after a number, "12 500 000<sup>2</sup>", and more digits past it, which a note ends. */
const A_NOTE = /^\d{1,3}(?:, ?\d{1,3})*$/;
const MORE_DIGITS = /^[\s.-]*\d/;

/** The most tags of a note, a link to what it says among them. */
const NOTE_TAGS = 6;

/** The name of an element whose value may be a part of a phone, "AreaCode" beside "Number", and how many digits one has at most. */
const OF_A_PHONE =
  /phone|mobile|cell|fax|(?:area|country)[_-]?code|prefix|dial|^(?:cc|ext|local|number|tel)$/i;
const DIGITS_OF_A_PART = 8;

/** What a line of a rich text reads without its tags, about those that may cut a name. */
export interface LineOverTags {
  readonly text: string;
  /** What stands right before it and right after it on its line, as far as a name is read by it. */
  readonly ahead: string;
  readonly behind: string;
  /** Where it starts in the line, the line in the text, and what the line reads, its entities as their characters. */
  readonly at: number;
  readonly from: number;
  readonly read: PiecesRead;
  readonly tags: readonly Piece[];
}

/**
 * What a name or an address holds right before a tag, or after one: a letter,
 * a digit, or a sign between two; and past it what nobody sees.
 */
const WORD_BEFORE = new RegExp(
  String.raw`(?:[\p{L}\p{M}\p{N}]|[\p{L}\p{N}][@._-])${UNSEEN_SIGN}*$`,
  'u',
);
const WORD_AFTER = new RegExp(
  String.raw`^${UNSEEN_SIGN}*(?:[\p{L}\p{M}\p{N}]|[@._-](?=[\p{L}\p{N}]))`,
  'u',
);

/** Digits and their signs on both sides of a tag, "2026</b>-12-01": a number, and no name nor address. */
const NUMBER_BEFORE = /(?:^|[^\p{L}\p{N}@._;-])[\d.-]+$/u;
const NUMBER_AFTER = /^[\d.-]+(?:$|[^\p{L}\p{N}@._&-])/u;

/**
 * What may stand between two words of a name, on either side of a tag: what a
 * text that is the name and nothing else holds there, "<b>Dupont</b> (Marie)".
 */
const BETWEEN_BEFORE = /[^\p{L}\p{M}\p{N}]{0,8}$/u;
const BETWEEN_AFTER = /^[^\p{L}\p{M}\p{N}]{0,8}/u;

/** The most characters what stands between two words takes, and a part of each. */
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
  if (line.startsWith(PARTED, place)) return undefined;
  const before = line.slice(Math.max(0, place - NEAR), place);
  const after = line.slice(place, place + NEAR);
  if (WORD_AFTER.test(after)) {
    // "@<b>zquorvath</b>", a login after its sign, "+<b>33 6 12 34 56 78</b>".
    if (SIGN_BEFORE_ONE.test(before)) return 'within';
    if (WORD_BEFORE.test(before)) {
      // A phone of the record is looked for as what begins before the tag is.
      return NUMBER_BEFORE.test(before) && NUMBER_AFTER.test(after) ? 'between' : 'within';
    }
  }
  if (!WORD_AFTER.test(after.replace(BETWEEN_AFTER, ''))) return undefined;
  return WORD_BEFORE.test(before.replace(BETWEEN_BEFORE, '')) ? 'between' : undefined;
}

/** A link up to the end of a text, as a tag right after it ends it; the tags within it are its own. */
const ENDS_ON_A_LINK = /\b(?:https?:\/\/|www\.)(?:[^\s<>"']|<[^<>]*>)*$/i;

/** The most characters of a link, and of its tags, before the one that ends it. */
const LINK_REACH = 300;

/** The signs a link goes on by past a tag: at its end before the tag, "/in/</b>astrid", or right after it, "</b>/in/astrid". */
const LINK_GOES_ON = /[/=?&_-]$/;
const GOES_ON_A_LINK = /^[./?=&%#_-]/;

/**
 * What a tag of a line reads: nothing, or a space where it closes what holds a
 * link, "https://x.example/p</a>Astrid", the word after it being none of the
 * link's.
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
  if (!link || LINK_GOES_ON.test(link)) return '';
  const next = text.charAt(index + found.length);
  if (name.toLowerCase() !== 'a' && GOES_ON_A_LINK.test(next)) return '';
  // "https://x.example/in/<b>astrid</b>-lindqvist" goes on: what the tag closes began within the link.
  const theirs = [...link.matchAll(new RegExp(`<(/?)${name}(?![\\w:-])`, 'gi'))];
  const opened = theirs.filter(([, closes]) => closes === '').length;
  return 2 * opened > theirs.length ? '' : ' ';
}

/** Whether a place of a line stands within one of its links, asked from the first place to the last. */
function withinALink(line: string): (place: number) => boolean {
  const links = linksOf(line);
  let next = 0;
  return (place) => {
    while (next < links.length && links[next][1] <= place) next++;
    return next < links.length && links[next][0] < place;
  };
}

/**
 * The stretches of a line to read, each whole words, one for tags near one
 * another: about the tags within a word or a link, and those a name may begin
 * before.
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
  const isInALink = withinALink(line);
  for (const place of places) {
    const sides = isInALink(place) || isNearASign(place) ? 'within' : sidesOf(line, place);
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

/** A line of a rich text without its tags, each entity read as its character. */
interface LineRead {
  read: PiecesRead;
  /** Where each tag stands in what the line reads. */
  places: readonly number[];
}

/** @param entities - Those of the line out of its tags, in order. */
function lineRead(line: string, tags: readonly Piece[], entities: readonly Piece[]): LineRead {
  const pieces: Piece[] = [];
  const places: number[] = [];
  let next = 0;
  let gone = 0;
  const take = (piece: Piece): void => {
    pieces.push(piece);
    gone += piece.end - piece.start - piece.reads.length;
  };
  for (const tag of tags) {
    while (next < entities.length && entities[next].start < tag.start) take(entities[next++]);
    places.push(tag.start - gone);
    take(tag);
  }
  while (next < entities.length) take(entities[next++]);
  return { read: new PiecesRead(line, pieces), places };
}

/** A line of a rich text that its tags cut: where it starts, those that end none, and its entities. */
interface CutLine {
  from: number;
  written: string;
  tags: Piece[];
  entities: Piece[];
}

/**
 * The tags of a line in each way it is read: with nothing where they stand,
 * and with what parts two words where a tag alone stands between them; in one
 * where nothing parts any, or where all that does is sure ({@link readWithin}).
 */
function waysToRead(
  { written, tags, entities }: CutLine,
  isOfAName: (word: string) => boolean,
  phonesIn?: PhonesIn,
): Array<readonly Piece[]> {
  const { read, places } = lineRead(written, tags, entities);
  const within = [...new Set(places)].filter(
    (place) =>
      sidesOf(read.text, place) === 'within' ||
      isANumberAfterAWord(read.text, place) ||
      isBeforeANumberOfItsOwn(read.text, place),
  );
  if (within.length === 0) return [tags];
  const reads = readWithin(read.text, within, isOfAName, phonesIn);
  const parting = [...reads.values()].filter((each) => each.reads !== '');
  if (parting.length === 0) return [tags];
  const as = (isRead: (each: ReadsWithin) => boolean): Piece[] =>
    tags.map((tag, at) => {
      // Of several at one place, the first says it.
      const each = places[at] === places[at - 1] ? undefined : reads.get(places[at]);
      return each && isRead(each) ? { ...tag, reads: each.reads } : tag;
    });
  const inAll = as(() => true);
  return parting.every(({ isSure }) => isSure) ? [inAll] : [as(({ isSure }) => isSure), inAll];
}

/** A line whose links go on past the tags that may end them, "<b>https://x.example/in/ast</b>rid-lindqvist"; none where none may. */
function withLinksGoingOn(line: CutLine): CutLine[] {
  if (line.tags.every(({ reads }) => reads !== ' ')) return [];
  const tags = line.tags.map((tag) => (tag.reads === ' ' ? { ...tag, reads: '' } : tag));
  return [{ ...line, tags }];
}

/**
 * A line whose notes are parted from the number each is raised or lowered
 * after, "07 11 22 33 44<sup>2</sup>", or before, "12 m<sup>2</sup> 612 345
 * 678". One raised in the middle of a number, or
 * the end of one that proves what it is, is no note: "07 1<sup>1</sup> 22 33 44".
 *
 * @param phonesIn - Where the phones of the record stand in a line.
 */
function withNotesApart(line: CutLine, phonesIn: PhonesIn): CutLine {
  const { written, tags, entities } = line;
  const isOne = (tag: Piece | undefined, as: RegExp): boolean =>
    tag !== undefined && as.test(written.slice(tag.start, tag.start + 6));
  if (!tags.some((tag) => isOne(tag, RAISES))) return line;
  const { read, places } = lineRead(written, tags, entities);
  const { text } = read;
  let phoneAt: ReturnType<typeof whichHolds> | undefined;
  /** The tags a note is parted at: where it begins after a number, and where it ends before one. */
  const apart = new Set<number>();
  for (const [at, place] of places.entries()) {
    if (!isOne(tags[at], RAISES)) continue;
    let past = at + 1;
    while (past - at < NOTE_TAGS && past < tags.length && !isOne(tags[past], RAISES_NO_MORE)) {
      past++;
    }
    const end = places[past] ?? text.length;
    if (!A_NOTE.test(text.slice(place, Math.min(end, place + NEAR)))) continue;
    const goesOn = MORE_DIGITS.test(text.slice(end, end + NEAR));
    if (/\d/.test(text.charAt(place - 1))) {
      phoneAt ??= whichHolds(phonesIn(text));
      const isOfAPhone = (phoneAt(place)?.end ?? 0) >= end;
      if (!goesOn && !isOfAPhone && !isCutByOne(text, place, end)) apart.add(at);
    } else if (
      goesOn &&
      /\p{L}/u.test(text.charAt(place - 1)) &&
      !beginsANumber(text, place) &&
      !isWithinANumber(text, place, end)
    ) {
      // "CO<sub>2</sub> 612 345 678": the word goes on in what is lowered, and the number begins past it.
      apart.add(past);
    }
  }
  if (apart.size === 0) return line;
  return {
    ...line,
    tags: tags.map((tag, at) => (apart.has(at) ? { ...tag, reads: PARTED } : tag)),
  };
}

/**
 * A line whose values are each the one of an element, "<Qty>5</Qty><OrderId>
 * 7004512345</OrderId>": no page has those, and two of them are two numbers,
 * where nothing stands between what a page shows of them. But for the parts of
 * a phone, as their names or the record say, and those of a number that proves
 * what it is.
 *
 * @param phonesIn - Where the phones of the record stand in a line.
 */
function withValuesApart(line: CutLine, phonesIn: PhonesIn): CutLine {
  const { written, tags, entities } = line;
  const apart = new Set<number>();
  for (let at = 1; at < tags.length; at++) {
    const [ends, begins] = [tags[at - 1], tags[at]];
    if (!/\d/.test(written.charAt(ends.start - 1)) || !/\d/.test(written.charAt(begins.end)))
      continue;
    if (!written.startsWith('</', ends.start) || written.startsWith('</', begins.start)) continue;
    if (written.slice(ends.end, begins.start).trim() !== '') continue;
    const names = [ends, begins].map((tag) =>
      nameOfAnElement(written.slice(tag.start, tag.end).replace('</', '<')),
    );
    if (names.includes(undefined)) continue;
    const values = [
      written.slice(tags[at - 2]?.end ?? 0, ends.start),
      written.slice(begins.end, tags[at + 1]?.start),
    ];
    const areParts =
      names.every((name) => OF_A_PHONE.test(name!)) &&
      values.every((value) => value.replace(/\D/g, '').length <= DIGITS_OF_A_PART);
    if (!areParts) apart.add(at);
  }
  if (apart.size === 0) return line;
  const { read, places } = lineRead(written, tags, entities);
  const { text } = read;
  const phoneAt = whichHolds(phonesIn(text));
  for (const at of apart) {
    const end = places[at + 1] ?? text.length;
    if (phoneAt(places[at]) || isCutByOne(text, places[at], end)) apart.delete(at);
  }
  return {
    ...line,
    tags: tags.map((tag, at) => (apart.has(at) ? { ...tag, reads: PARTED } : tag)),
  };
}

/**
 * The lines of a rich text, each with the tags within it.
 *
 * @param tags - In order, those the text is cut at.
 * @param endsNoLine - Whether what stands before a tag goes on after it.
 */
function cutLinesOf(
  text: string,
  tags: ReadonlyArray<{ index: number; found: string }>,
  endsNoLine: (tag: string) => boolean,
  phonesIn: PhonesIn = () => [],
): CutLine[] {
  const lines: CutLine[] = [];
  const entities = entitiesOf(text);
  let next = 0;
  let from = 0;
  let cuts: Piece[] = [];
  let own: Piece[] = [];
  const takeUpTo = (end: number): void => {
    for (; next < entities.length && entities[next].start < end; next++) {
      const { start, end: past, reads } = entities[next];
      own.push({ start: start - from, end: past - from, reads });
    }
  };
  const endAt = (end: number): void => {
    const line = { from, written: text.slice(from, end), tags: cuts, entities: own };
    lines.push(withValuesApart(withNotesApart(line, phonesIn), phonesIn));
  };
  for (const tag of tags) {
    const { index, found } = tag;
    const end = index + found.length;
    takeUpTo(index);
    // Those a tag holds are its own.
    while (next < entities.length && entities[next].start < end) next++;
    if (endsNoLine(found)) {
      cuts.push({ start: index - from, end: end - from, reads: readsAs(tag, text, from) });
    } else {
      endAt(index);
      [from, cuts, own] = [end, [], []];
    }
  }
  takeUpTo(text.length);
  endAt(text.length);
  return lines;
}

/**
 * The lines a rich text reads without its tags, about each tag that may cut a
 * name, its entities read as their characters: a space another entity writes
 * parts two words as `&nbsp;` does, and the letter one writes is a word's. One
 * where a tag alone stands between two words may be read in two ways: as a
 * word it cuts, then as two ({@link waysToRead}).
 *
 * @param tags - In order, those the text is cut at.
 * @param endsNoLine - Whether what stands before a tag goes on after it.
 * @param lastBeginning - Where a name may begin in the words before a tag, one
 *   that stands between two words.
 * @param isOfAName - Whether a word is one of a name, its first or another, of parts a tag cuts.
 * @param phonesIn - Where the phones of the record stand in a line.
 */
export function linesOverTags(
  text: string,
  tags: ReadonlyArray<{ index: number; found: string }>,
  endsNoLine: (tag: string) => boolean,
  lastBeginning: LastBeginning,
  isOfAName: (word: string) => boolean,
  phonesIn?: PhonesIn,
): LineOverTags[] {
  return cutLinesOf(text, tags, endsNoLine, phonesIn)
    .filter((line) => line.tags.length > 0)
    .flatMap((line) =>
      [line, ...withLinksGoingOn(line)]
        .flatMap((each) => waysToRead(each, isOfAName, phonesIn))
        .flatMap((parted) => {
          const { read, places } = lineRead(line.written, parted, line.entities);
          return stretchesOf(read.text, [...new Set(places)], lastBeginning).map(
            ([start, stop]) => ({
              text: read.text.slice(start, stop),
              ahead: read.text.slice(Math.max(0, start - BESIDE_REACH), start),
              behind: read.text.slice(stop, stop + BESIDE_REACH),
              at: start,
              from: line.from,
              read,
              tags: line.tags,
            }),
          );
        }),
    );
}

/**
 * A rich text without its tags, in each way {@link linesOverTags} reads its
 * lines, for what looks for a name in it and writes nothing: a name a tag cuts
 * beside an address a tag alone parts from it is in neither the text with
 * nothing where its tags stand nor the one with all of its words apart.
 *
 * @param end - What stands where a line ends.
 */
export function readOverTags(
  text: string,
  tags: ReadonlyArray<{ index: number; found: string }>,
  endsNoLine: (tag: string) => boolean,
  isOfAName: (word: string) => boolean,
  end: string,
): string[] {
  const lines = cutLinesOf(text, tags, endsNoLine).map((line) => ({
    line,
    ways: waysToRead(line, isOfAName),
  }));
  const isParted = lines.some(({ line, ways }) => ways.some((way) => way !== line.tags));
  if (!isParted) return [];
  const as = (wayOf: (ways: Array<readonly Piece[]>) => readonly Piece[]): string =>
    lines.map(({ line, ways }) => new PiecesRead(line.written, wayOf(ways)).text).join(end);
  return [as((ways) => ways[0]), as((ways) => ways.at(-1)!)];
}

/** A stretch of a text. */
type Stretch = Pick<Change, 'start' | 'end'>;

/** What is left of a stretch of a text once others, in order and none over another, are out of it. */
export function without({ start, end }: Stretch, others: readonly Stretch[]): Stretch[] {
  const left: Stretch[] = [];
  let at = start;
  for (const other of others) {
    if (other.end <= start || other.start >= end) continue;
    if (at < other.start) left.push({ start: at, end: other.start });
    at = Math.max(at, other.end);
  }
  if (at < end) left.push({ start: at, end });
  return left;
}

/** The tags of a line that stand within a stretch of what it reads. */
function tagsWithin({ read, tags }: LineOverTags, start: number, end: number): Piece[] {
  const [first, last] = [read.startOf(start), read.endOf(end)];
  // A line may hold a hundred thousand tags, and as many names: only those within are looked at.
  let at = countUpTo(tags, (tag) => tag.end <= first);
  const within: Piece[] = [];
  for (; at < tags.length && tags[at].start < last; at++) within.push(tags[at]);
  return within;
}

/** Whether a stretch of what a line reads runs over a tag. */
export const runsOverATag = (line: LineOverTags, start: number, end: number): boolean =>
  tagsWithin(line, start, end).length > 0;

/** Whether a tag stands between two digits of a stretch of what a line reads. */
export function isCutWithinItsDigits(
  line: LineOverTags,
  { start, end }: Pick<Change, 'start' | 'end'>,
): boolean {
  const { at, read } = line;
  const isADigit = (place: number): boolean => /\d/.test(read.text.charAt(place));
  for (let place = start + at + 1; place < end + at; place++) {
    if (!isADigit(place - 1) || !isADigit(place)) continue;
    if (runsOverATag(line, place - 1, place + 1)) return true;
  }
  return false;
}

/** The parts of a stretch of a line between its tags, as the text writes them. */
function partsOf(line: LineOverTags, start: number, end: number): Stretch[] {
  const { from, read } = line;
  const whole = { start: read.startOf(start), end: read.endOf(end) };
  return without(whole, tagsWithin(line, start, end)).map((part) => ({
    start: part.start + from,
    end: part.end + from,
  }));
}

/** A word of a name: what stands between two of them stays, "Dupont (Marie)". */
const WORD =
  /(?:<wbr\s*\/?>|[^\s,;:/_|()[\]{}<>"\u201c-\u201e\u00ab\u00bb\u2013-\u2015\u2022\u2026\u00b7])+/giu;

/** What nobody sees at the end of a word, which stays where it stands. */
const UNSEEN_AT_ITS_END = new RegExp(`${UNSEEN_SIGN}+$`, 'u');

/** The words of a name, and where each starts. */
const wordsOf = (name: string): Array<{ word: string; index: number }> =>
  Array.from(name.matchAll(WORD), ({ 0: word, index }) => ({
    word: word.replace(UNSEEN_AT_ITS_END, ''),
    index,
  }));

/** Whether nothing shows between two words. */
const IS_BLANK = new RegExp(`^(?:\\s|${UNSEEN_SIGN})*$`, 'u');

/** What replaces no name word by word: a token, "[CARD NUMBER]", a number or an address. */
const IN_ONE_PIECE = /^(?:\[[^\]]*\]$|[+(]?\d)|@/;

/** What parts the words of a name, one after another. */
const signsOf = (name: string): string => name.replace(WORD, '|');

/**
 * A name in as many words as another has: those of the two where the same
 * signs part them, and else the last takes what is left of it, and those past
 * its end nothing.
 */
function inWords(name: string, as: string, count: number): string[] {
  if (signsOf(name) === signsOf(as)) return wordsOf(name).map(({ word }) => word);
  // "fake_ab12", what a run may write for a name, is one word.
  const words = name
    .split(as.includes('_') ? /[\s,;/_]+/ : /[\s,;/]+/)
    .filter((word) => word !== '');
  const first = words.slice(0, count - 1);
  const last = words.slice(count - 1).join(' ') || (first.length > 1 ? first.pop()! : '');
  return Array.from({ length: count }, (_, at) => (at === count - 1 ? last : (first[at] ?? '')));
}

/**
 * What a line holds over a tag, as the changes of its words, each where it
 * stands; one that becomes nothing goes with the space before it.
 */
function byWords(line: string, change: Change): Change[] {
  const name = line.slice(change.start, change.end);
  const words = wordsOf(name);
  if (words.length < 2 || IN_ONE_PIECE.test(change.replacement)) return [change];
  const written = inWords(change.replacement, name, words.length);
  let past = change.start;
  return words.map(({ word, index }, at) => {
    const from = change.start + index;
    const isGone = written[at] === '' && IS_BLANK.test(line.slice(past, from));
    const start = isGone ? past : from;
    past = from + word.length;
    return { start, end: past, replacement: written[at] };
  });
}

/** A change of what a line reads that runs over a tag, and its parts between the tags of the text. */
interface OverATag {
  line: LineOverTags;
  change: Change;
  parts: Stretch[];
  /** Whether it ends before what its line reads there: one that ends there of itself goes before it. */
  isCutShort?: boolean;
}

/**
 * Those of some, in order, none over another: of those over one another,
 * the ones that take the most of the text, "Quorvath Ada" twice in "Quorvath
 * Ada. Quorvath Ada" before the "Ada. Quorvath" a line reads in its middle.
 */
function noneOverAnother(all: OverATag[]): OverATag[] {
  const endOf = ({ parts }: OverATag): number => parts.at(-1)!.end;
  all.sort((a, b) => endOf(a) - endOf(b));
  // How many end before each starts, and the most those up to it take.
  const free: number[] = [];
  const most = [0];
  for (const [at, one] of all.entries()) {
    const before = countUpTo(all, (other) => endOf(other) <= one.parts[0].start);
    free.push(before);
    const takes = one.change.end - one.change.start - (one.isCutShort ? 1 : 0);
    most.push(Math.max(most[at], most[before] + takes));
  }
  const kept: OverATag[] = [];
  for (let at = all.length; at > 0;) {
    if (most[at] === most[at - 1]) at--;
    else {
      kept.push(all[at - 1]);
      at = free[at - 1];
    }
  }
  return kept.reverse();
}

/** Whether some words of a text hold a letter or a digit. */
const saysAny = (text: string, stretches: readonly Stretch[]): boolean =>
  stretches.some(({ start, end }) => /[\p{L}\p{N}]/u.test(text.slice(start, end)));

/**
 * What an address goes on by over a tag: a sign on either side of it,
 * "astrid.<b>lindqvist@acme.example</b>", or one between two letters before
 * it, "astrid.lind<b>qvist@acme.example</b>".
 */
const GOES_ON = /[\p{L}\p{N}](?:[._+-]|[._][\p{L}\p{N}]+)$/u;
const GOES_ON_AFTER = /^[@._+-]/;

/**
 * How the run knows an address: `held` where it is one the record holds,
 * `named` where all it begins with is the name of someone it copies,
 * `theirs` where it says one beside other words; undefined for any other.
 */
export type HowKnown = (address: string) => 'held' | 'named' | 'theirs' | undefined;

/** A whole address at the end of some words. */
const ENDS_ON_AN_ADDRESS = /@[^\s@]*\.\p{L}{2,}$/u;

/**
 * The part an address begins in: the first it is known from, and as far back
 * as a sign goes on over a tag, "jean.val<b>jean@acme.example</b>", or a word
 * in lower case before one that is no first name and last name together.
 *
 * @param at - The part its sign stands in.
 */
function beginsAt(said: readonly string[], at: number, howKnown: HowKnown): number {
  const known = said.slice(0, at + 1).map((_, from) => howKnown(said.slice(from).join('')));
  if (known.includes('held')) return known.indexOf('held');
  const how = known.includes('named') ? 'named' : 'theirs';
  let first = known.includes(how) ? known.indexOf(how) : at;
  const isWhole = known[first] === 'named' && /[._-][^@]*@/.test(said.slice(first).join(''));
  const goesOn = (part: number): boolean => {
    const ahead = said.slice(0, part);
    if (GOES_ON.test(ahead.join('')) || GOES_ON_AFTER.test(said[part])) return true;
    return !isWhole && goesOnInLowerCase(ahead);
  };
  while (first > 0 && goesOn(first)) first--;
  return first;
}

/**
 * What a line reads over a tag: as it is, but for an address, which takes no
 * word a tag alone parts from it, "<b>Email</b>zq@acme<i>.example</i>Astrid":
 * the parts it is made of. Undefined for one that is whole in one part, which
 * its own reading replaces.
 */
function asItStands(text: string, one: OverATag, howKnown: HowKnown): OverATag | undefined {
  const { line, change, parts } = one;
  const read = line.text.slice(change.start, change.end);
  if (!read.includes('@') || howKnown(read) === 'held') return one;
  const said = parts.map(({ start, end }) => {
    const part = text.slice(start, end);
    return part.includes('&') ? (encodedRead(part)?.text ?? part) : part;
  });
  const at = Math.max(
    0,
    said.findIndex((part) => part.includes('@')),
  );
  const past = said.findIndex(
    (part, next) =>
      next > at &&
      !GOES_ON_AFTER.test(part) &&
      ENDS_ON_AN_ADDRESS.test(said.slice(at, next).join('')),
  );
  const last = (past < 0 ? parts.length : past) - 1;
  const first = beginsAt(said.slice(0, last + 1), at, howKnown);
  if (first === last) return undefined;
  if (first === 0 && last === parts.length - 1) return one;
  let { start, end } = change;
  while (line.read.startOf(start + line.at) + line.from < parts[first].start) start++;
  while (line.read.endOf(end + line.at) + line.from > parts[last].end) end--;
  return {
    line,
    change: { ...change, start, end },
    parts: parts.slice(first, last + 1),
    isCutShort: true,
  };
}

/**
 * The changes of a rich text, with those a line reads over its tags. Each tag
 * stays, and what it says in its attributes becomes what it did: each word of
 * what replaces a name stands where one of its words stood, in the first part
 * of one a tag cuts. A name each half of which was replaced by itself stays
 * so, each in its tag. An address whole between two tags keeps its place too,
 * "<b>Email</b>zq@acme.example" being no "Emailzq@acme.example", and a name
 * beside it is read without it, "Quor<b>vath</b><i>zq@acme.example</i>".
 *
 * @param changes - Those of the text, each part between two tags read by itself, in order.
 * @param lines - What its lines read, in order, each with the changes of what it reads.
 * @param howKnown - How the run knows an address a tag cuts, as a line reads it.
 */
export function withWordsOverTags(
  text: string,
  changes: readonly Change[],
  lines: ReadonlyArray<{ line: LineOverTags; found: readonly Change[] }>,
  howKnown: HowKnown = () => undefined,
): Change[] {
  const over = noneOverAnother(
    lines.flatMap(({ line, found }) =>
      found.flatMap((change): OverATag[] => {
        const [start, end] = [change.start + line.at, change.end + line.at];
        if (!runsOverATag(line, start, end)) return [];
        const parts = partsOf(line, start, end);
        const stands =
          parts.length > 0 ? asItStands(text, { line, change, parts }, howKnown) : undefined;
        return stands ? [stands] : [];
      }),
    ),
  ).filter(({ parts }) =>
    saysAny(
      text,
      parts.flatMap((part) => without(part, overlapping(changes, part))),
    ),
  );
  const taken = over.flatMap(({ parts }) => parts).map((part) => ({ ...part, replacement: '' }));
  // One a line reads whole goes for what the line writes there; one that goes on past it keeps its place.
  const kept = changes.filter((change) => {
    const others = overlapping(taken, change);
    if (others.length === 0) return true;
    return saysAny(text, without(change, others));
  });
  const written = over.flatMap(({ line, change }) =>
    byWords(line.text, change)
      .map((word) => ({
        ...word,
        parts: partsOf(line, word.start + line.at, word.end + line.at),
      }))
      .map(({ parts, ...word }) => ({
        ...word,
        parts: IN_ONE_PIECE.test(word.replacement)
          ? // What a word beside it keeps is none of it, and all the rest is.
            parts.flatMap((part) => without(part, overlapping(kept, part)))
          : parts.filter((_, __, all) => all.every((part) => overlapping(kept, part).length === 0)),
      }))
      .flatMap(({ parts, replacement }) =>
        parts.map((part, at) => ({
          ...part,
          replacement:
            at === 0 ? asThePageWrites(replacement, text.slice(part.start, part.end)) : '',
        })),
      ),
  );
  return [...kept, ...written].sort((a, b) => a.start - b.start);
}
