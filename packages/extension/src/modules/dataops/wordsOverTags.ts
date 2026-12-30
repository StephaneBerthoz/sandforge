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
import { isAParticle } from './commonLastNames.js';
import { BESIDE_REACH, folded } from './firstNameAlone.js';
import { PiecesRead, type Change, type Piece } from './textReading.js';
import { UNSEEN_SIGN } from './wordsCut.js';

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

/** A tag that ends no line: what stands before it goes on after it, "Mme <b>Petit</b>". */
const WITHIN_A_LINE =
  /^<\/?(?:a|abbr|b|big|cite|code|del|em|font|i|ins|mark|s|small|span|strike|strong|sub|sup|u)(?![a-z0-9])/i;

/**
 * The others, read by a run that reads every form a text writes a name in: a
 * comment, which nothing shows, and what a page or a mail program puts around
 * a few words, `<st1:PersonName>`.
 */
const SHOWS_NO_END =
  /^<(?:!--|\/?(?:acronym|bdi|bdo|data|dfn|kbd|label|nobr|o:p|output|q|samp|st\d+:\w+|time|tt|var|wbr)(?![a-z0-9]))/i;

/**
 * Whether what stands before a tag goes on after it on the same line.
 *
 * @param everyForm - Whether every form a text writes a name in is read.
 */
export const isWithinALine = (tag: string, everyForm: boolean): boolean =>
  WITHIN_A_LINE.test(tag) || (everyForm && SHOWS_NO_END.test(tag));

/** Where a part of a rich text ends, in one read at once: no name goes on over it. */
export const PARTED = ' |||| ';

/** The space no line is cut at, as an entity writes it. */
const BLANK = String.raw`&(?:nbsp|#0*160|#x0*[aA]0);`;

/** An entity that writes a letter. */
const ENTITY = String.raw`(?!${BLANK})&(?!amp;|lt;|gt;|quot;)#?\w{2,10};`;

/**
 * What a name or an address holds right before a tag, or after one: a letter,
 * a digit, or a sign between two; and past it what nobody sees.
 */
const WORD_BEFORE = new RegExp(
  String.raw`(?:[\p{L}\p{M}\p{N}]|[\p{L}\p{N}][@._-]|${ENTITY})${UNSEEN_SIGN}*$`,
  'u',
);
const WORD_AFTER = new RegExp(
  String.raw`^${UNSEEN_SIGN}*(?:[\p{L}\p{M}\p{N}]|[@._-](?=[\p{L}\p{N}])|${ENTITY})`,
  'u',
);

/** Digits and their signs on both sides of a tag, "2026</b>-12-01": a number, and no name nor address. */
const NUMBER_BEFORE = /(?:^|[^\p{L}\p{N}@._;-])[\d.-]+$/u;
const NUMBER_AFTER = /^[\d.-]+(?:$|[^\p{L}\p{N}@._&-])/u;

/** What may stand between two words of a name, on either side of a tag. */
const BETWEEN = String.raw`(?:\s|${BLANK}|[.,'\u2019-]|${UNSEEN_SIGN})`;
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

/** A part of a word, before a tag or after one. */
const PART = String.raw`(?:[\p{L}\p{M}\p{N}]|${UNSEEN_SIGN}|<wbr\s*\/?>|${ENTITY})*`;
const PART_BEFORE = new RegExp(`${PART}$`, 'iu');
const PART_AFTER = new RegExp(`^${PART}`, 'iu');

/** How many parts of a word its tags may leave, to be read together. */
const MOST_PARTS = 8;

/** The sign of an address, as a rich text writes it. */
const SIGN_OF_AN_ADDRESS = /@|%40|&commat;|&#(?:0*64|x0*40);/i;

/** Whether a stretch of a line is within an address or a link: its letters go on over a tag, whoever they name. */
function isWithinAnAddress(line: string, start: number, end: number): boolean {
  const before = /\S*$/.exec(line.slice(Math.max(0, start - BESIDE_REACH), start))![0];
  const after = /^\S*/.exec(line.slice(end, end + BESIDE_REACH))![0];
  const around = before + after;
  return around.includes('/') || SIGN_OF_AN_ADDRESS.test(around);
}

/** What the tags at a place of a line read as, and whether they may read as nothing there. */
interface ReadsWithin {
  reads: string;
  isSure: boolean;
}

/** The shortest name told from the start of another word: "Li</b>sa". */
const SHORTEST_NAME = 3;

/**
 * What the tags read as at the places of a line where they stand within what
 * reads as a word: nothing where they cut one of a name,
 * "Quill<b>feather</b>", a space between two such words, "Isaure</b><b>Quill",
 * and {@link PARTED} beside any other, "Contact</b>Isaure". That is sure where
 * one of the two is a name: "IsaureContact" was read as a first name nobody
 * knows after her last one, and the label went with it.
 */
function readWithin(
  line: string,
  places: readonly number[],
  isOfAName: (word: string) => boolean,
): Map<number, ReadsWithin> {
  const reads = new Map<number, ReadsWithin>();
  const endOf = (place: number): number =>
    place + PART_AFTER.exec(line.slice(place, place + BESIDE_REACH))![0].length;
  for (let at = 0; at < places.length;) {
    const first = places[at];
    const before = PART_BEFORE.exec(line.slice(Math.max(0, first - BESIDE_REACH), first))![0];
    // The parts of what reads as a word, each from a place to the next.
    const bounds = [first - before.length, first];
    for (at++; at < places.length && endOf(bounds.at(-1)!) >= places[at]; at++) {
      bounds.push(places[at]);
    }
    bounds.push(endOf(bounds.at(-1)!));
    const isAName = (from: number, to: number): boolean =>
      isOfAName(line.slice(bounds[from], bounds[to]));
    const areNames = (from: number, to: number): boolean =>
      bounds.slice(from, to).every((_, part) => isAName(from + part, from + part + 1));
    const isLong = (from: number, to: number): boolean => {
      const word = line.slice(bounds[from], bounds[to]);
      return word.length >= SHORTEST_NAME && !isAParticle(folded(word));
    };
    const mayGoOn = isWithinAnAddress(line, bounds[0], bounds.at(-1)!);
    let last: { from: number; isOne: boolean; isLong: boolean } | undefined;
    for (let from = 0; from < bounds.length - 1;) {
      // "Isaure</b>Quillfeather" is two names, each whole in its part.
      let to = Math.min(bounds.length - 1, from + MOST_PARTS);
      while (to > from + 1 && (!isAName(from, to) || areNames(from, to))) to--;
      for (const cut of bounds.slice(from + 1, to)) reads.set(cut, { reads: '', isSure: true });
      const isOne = isAName(from, to);
      const one = { from, isOne, isLong: isOne && isLong(from, to) };
      if (last) {
        reads.set(bounds[from], {
          reads: last.isOne && isOne ? ' ' : PARTED,
          isSure: (last.isLong || one.isLong) && !mayGoOn && !isAName(last.from, to),
        });
      }
      last = one;
      from = to;
    }
  }
  return reads;
}

/**
 * The tags of a line in each way it is read: with nothing where they stand,
 * and with what parts two words where a tag alone stands between them; in one
 * where nothing parts any, or where all that does is sure ({@link readWithin}).
 */
function waysToRead(
  line: string,
  tags: readonly Piece[],
  isOfAName: (word: string) => boolean,
): Array<readonly Piece[]> {
  const { text } = new PiecesRead(line, tags);
  let gone = 0;
  const places = tags.map(({ start, end, reads }) => {
    const place = start - gone;
    gone += end - start - reads.length;
    return place;
  });
  const within = [...new Set(places)].filter((place) => sidesOf(text, place) === 'within');
  if (within.length === 0) return [tags];
  const reads = readWithin(text, within, isOfAName);
  const parting = [...reads.values()].filter((read) => read.reads !== '');
  if (parting.length === 0) return [tags];
  const as = (isRead: (read: ReadsWithin) => boolean): Piece[] =>
    tags.map((tag, at) => {
      // Of several at one place, the first says it.
      const read = places[at] === places[at - 1] ? undefined : reads.get(places[at]);
      return read && isRead(read) ? { ...tag, reads: read.reads } : tag;
    });
  const inAll = as(() => true);
  return parting.every(({ isSure }) => isSure) ? [inAll] : [as(({ isSure }) => isSure), inAll];
}

/**
 * The lines a rich text reads without its tags, about each tag that may cut a
 * name. One where a tag alone stands between two words may be read in two
 * ways: as a word it cuts, then as two ({@link waysToRead}).
 *
 * @param tags - In order, those the text is cut at.
 * @param endsNoLine - Whether what stands before a tag goes on after it.
 * @param lastBeginning - Where a name may begin in the words before a tag, one
 *   that stands between two words.
 * @param isOfAName - Whether a word is one of a name, its first or another, of parts a tag cuts.
 */
export function linesOverTags(
  text: string,
  tags: ReadonlyArray<{ index: number; found: string }>,
  endsNoLine: (tag: string) => boolean,
  lastBeginning: LastBeginning,
  isOfAName: (word: string) => boolean,
): LineOverTags[] {
  const lines: LineOverTags[] = [];
  let from = 0;
  let cuts: Piece[] = [];
  const read = (end: number, pieces: readonly Piece[]): void => {
    const line = new PiecesRead(text.slice(from, end), pieces);
    const places: number[] = [];
    let gone = 0;
    for (const { start, end: past, reads } of pieces) {
      const place = start - gone;
      if (place !== places.at(-1)) places.push(place);
      gone += past - start - reads.length;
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
  const readTo = (end: number): void => {
    if (cuts.length === 0) return;
    for (const pieces of waysToRead(text.slice(from, end), cuts, isOfAName)) read(end, pieces);
  };
  for (const tag of tags) {
    const { index, found } = tag;
    const end = index + found.length;
    if (endsNoLine(found)) {
      cuts.push({ start: index - from, end: end - from, reads: readsAs(tag, text, from) });
    } else {
      readTo(index);
      from = end;
      cuts = [];
    }
  }
  readTo(text.length);
  return lines;
}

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

/** How many of the first `count` of some in order, looked at by their place, are before a point. */
function countBefore(count: number, isBefore: (at: number) => boolean): number {
  let from = 0;
  for (let past = count; from < past;) {
    const middle = (from + past) >> 1;
    if (isBefore(middle)) from = middle + 1;
    else past = middle;
  }
  return from;
}

/** The parts of a stretch of a line between its tags, as the text writes them. */
function partsOf({ from, read, tags }: LineOverTags, start: number, end: number): Stretch[] {
  const [first, last] = [read.startOf(start), read.endOf(end)];
  // A line may hold a hundred thousand tags, and as many names: only those within are looked at.
  let at = countBefore(tags.length, (tag) => tags[tag].end <= first);
  const within: Piece[] = [];
  for (; at < tags.length && tags[at].start < last; at++) within.push(tags[at]);
  return without([{ start: first, end: last }], within).map((part) => ({
    start: part.start + from,
    end: part.end + from,
  }));
}

/** That space, or a word of a name: what stands between two of them stays. */
const WORD_OR_BLANK = new RegExp(
  String.raw`${BLANK}|((?:(?!${BLANK})(?:&#?\w{2,10};|[^\s,;/_]))+)`,
  'gi',
);

/** Whether nothing shows between two words. */
const IS_BLANK = new RegExp(String.raw`^(?:\s|${BLANK})*$`, 'i');

/** What stands for a value that is no name, "[CARD NUMBER]". */
const TOKEN = /^\[[^\]]*\]$/;

const wordsOf = (name: string): RegExpExecArray[] =>
  [...name.matchAll(WORD_OR_BLANK)].filter((found) => found[1] !== undefined);

/** A name in as many words as another has: the last takes what is left of it, and those past its end nothing. */
function inWords(name: string, count: number): string[] {
  const words = wordsOf(name).map(([word]) => word);
  const first = words.slice(0, count - 1);
  const last = words.slice(count - 1).join(' ') || (first.length > 1 ? first.pop()! : '');
  return Array.from({ length: count }, (_, at) => (at === count - 1 ? last : (first[at] ?? '')));
}

/**
 * What a line holds over a tag, as the changes of its words, each where it
 * stands; one that becomes nothing goes with the space before it.
 */
function byWords(line: string, change: Change): Change[] {
  const words = wordsOf(line.slice(change.start, change.end));
  if (words.length < 2 || TOKEN.test(change.replacement)) return [change];
  const written = inWords(change.replacement, words.length);
  let past = change.start;
  return words.map(({ 0: word, index }, at) => {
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
}

/**
 * Those of the lines, in order, none over another: of those over one another,
 * the ones that take the most of the text, "Quorvath Ada" twice in "Quorvath
 * Ada. Quorvath Ada" before the "Ada. Quorvath" a line reads in its middle.
 */
function changesOverATag(
  lines: ReadonlyArray<{ line: LineOverTags; found: readonly Change[] }>,
): OverATag[] {
  const all = lines.flatMap(({ line, found }) =>
    found.flatMap((change): OverATag[] => {
      const [start, end] = [change.start + line.at, change.end + line.at];
      if (!line.read.runsOverACut(start, end)) return [];
      const parts = partsOf(line, start, end);
      return parts.length > 0 ? [{ line, change, parts }] : [];
    }),
  );
  const endOf = ({ parts }: OverATag): number => parts.at(-1)!.end;
  all.sort((a, b) => endOf(a) - endOf(b));
  // How many end before each starts, and the most those up to it take.
  const free: number[] = [];
  const most = [0];
  for (const [at, one] of all.entries()) {
    const before = countBefore(at, (other) => endOf(all[other]) <= one.parts[0].start);
    free.push(before);
    most.push(Math.max(most[at], most[before] + one.change.end - one.change.start));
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

/**
 * The changes of a rich text, with those a line reads over its tags. Each tag
 * stays, and what it says in its attributes becomes what it did: each word of
 * what replaces a name stands where one of its words stood, in the first part
 * of one a tag cuts. A name each half of which was replaced by itself stays
 * so, each in its tag, and so does an address whole between two:
 * "<b>Email</b>zq@acme.example" is no "Emailzq@acme.example".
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
  for (const { line, change, parts } of changesOverATag(lines)) {
    const last = parts.at(-1)!;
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
    const isPast = (other: Change): boolean => other.start < parts[0].start || other.end > last.end;
    const kept = beside.filter((other) => !theirs.includes(other) || isPast(other));
    const goingOn = theirs.filter(isPast);
    const taken = byWords(line.text, change).flatMap((word) =>
      without(partsOf(line, word.start + line.at, word.end + line.at), goingOn).map((part, at) => ({
        ...part,
        replacement: at === 0 ? word.replacement : '',
      })),
    );
    written.push(...[...kept, ...taken].sort((a, b) => a.start - b.start));
    next = past;
  }
  return [...written, ...changes.slice(next)];
}
