/**
 * What the tags within a word read as: nothing where they cut it,
 * "Quill<b>feather</b>", and what parts two words where a tag alone stands
 * between them, "<b>Contact</b>Isaure". A page shows both without a space: which of
 * the two it is, is told by the names the run knows, by the links and the
 * numbers a line holds, and else a line is read in both ways.
 *
 * Pure: a line without its tags and where they stood in, what each reads out.
 */

import { mayBeACivility } from './civilities.js';
import { isAParticle } from './commonLastNames.js';
import { BESIDE_REACH, folded } from './firstNameAlone.js';
import { provenNumbersIn } from './provenNumbers.js';
import { UNSEEN_SIGN } from './wordsCut.js';

/** Where a part of a rich text ends, in one read at once: no name goes on over it. */
export const PARTED = ' |||| ';

/** What a login or a country code is written after: "@zquorvath", "ACME\\zquorvath", "+33". */
export const SIGN_BEFORE_ONE = /[@\\+]$/;

/** The start of an address in lower case, "ast<b>rid@acme.example</b>", which a label has a capital for. */
const IN_LOWER_CASE = /^\p{Ll}[\p{Ll}\p{M}\p{N}]*$/u;

/** But for a word an address is told by, with its space forgotten: "mail<b>zq@acme.example</b>". */
const BEFORE_AN_ADDRESS =
  /^(?:e?mail|mailto|courriel|correo|contacto?|kontakt|adresse|address|direcci[oó]n|endere[cç]o|[aàáeo]|an|at|au|aux|b?cc|by|cci|con|de|do|et|from|mit|of|on|or|oder|ou|par|para|por|pour|sur|to|und|via|von|write|\p{L}*(?:crire|crivez|pondre))$/u;

/**
 * Whether an address goes on back over a tag into what stands before it: a
 * word in lower case, which a label has a capital for, and none an address is
 * told by.
 *
 * @param parts - What stands before it, each between two tags.
 */
export function goesOnInLowerCase(parts: readonly string[]): boolean {
  let first = parts.length;
  while (first > 0 && IN_LOWER_CASE.test(parts[first - 1])) first--;
  return first < parts.length && !BEFORE_AN_ADDRESS.test(parts.slice(first).join(''));
}

/** A part of a word, before a tag or after one. */
const PART = String.raw`(?:[\p{L}\p{M}\p{N}]|${UNSEEN_SIGN}|<wbr\s*\/?>)*`;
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

/**
 * Whether a tag alone parts a title from a name, "<b>Mme</b><i>Petit</i>",
 * which a page may show apart: the title is whole before it, and the name
 * begins after it with its capital.
 */
export const isATitleBefore = (before: string, after: string): boolean =>
  before.length > 1 && /^\p{Lu}/u.test(after) && mayBeACivility(folded(before));

/** What the tags at a place of a line read as, and whether they may read as nothing there. */
export interface ReadsWithin {
  reads: string;
  isSure: boolean;
}

const AS_NOTHING: ReadsWithin = { reads: '', isSure: true };

/** The shortest name told from the start of another word: "Li</b>sa". */
const SHORTEST_NAME = 3;

/** The first group of an IBAN, or all of it, which a tag cuts: "FR<b>76</b> 3000". */
const STARTS_AN_IBAN = /^[A-Z]{2}\d{2}(?:[A-Z\d]{11,30})?$/;

/** A link of a line, one a tag alone parts from the word before it included, "Contact</b>https://x.example". */
const LINK = /(?:https?:\/\/|www\.)[^\s<>"']*/gi;

/** What is left of an address up to its sign, or past it. */
const UP_TO_ITS_SIGN = /^[\p{L}\p{M}\p{N}._%+-]*@/u;

/** An address up to a tag, whole: another one after it is its own, "zq@acme.example</b>astrid@acme.example". */
const ENDS_AN_ADDRESS = /@[^\s@]*\.\p{L}{2,}$/u;

/** A stretch of a line no word goes on out of: a link, or what stands about one or about a number. */
interface Reach {
  start: number;
  end: number;
  isALink: boolean;
}

/**
 * The stretches of a line between its links and the numbers that stand beside
 * a word, in order.
 *
 * @param parted - The places a tag alone parts a number from a word at, in order.
 */
function reachesOf(line: string, parted: readonly number[]): Reach[] {
  const reaches: Reach[] = [];
  let next = 0;
  const upTo = (start: number, end: number, isALink: boolean): void => {
    let from = start;
    for (; next < parted.length && parted[next] <= end; next++) {
      reaches.push({ start: from, end: parted[next], isALink });
      from = parted[next];
    }
    reaches.push({ start: from, end, isALink });
  };
  let at = 0;
  for (const { 0: link, index } of line.matchAll(LINK)) {
    upTo(at, index, false);
    upTo(index, (at = index + link.length), true);
  }
  upTo(at, line.length, false);
  return reaches;
}

/** The most characters of a number, what parts its groups among them, and the fewest digits of one. */
const NUMBER_REACH = 44;
const FEWEST_DIGITS = 8;

/** A number right after a tag, "Contact</b>+33 7 11 22 33 44", "Contact</b>FR76 3000". */
const STARTS_A_NUMBER = /^(?:[+(]? ?\d|[A-Z]{2}\d)/;

const isSaid = (line: string, place: number): boolean => /[\p{L}\p{N}]/u.test(line.charAt(place));

/** Whether a number begins at a place of a line, right after a word a tag alone parts it from. */
export const isANumberAfterAWord = (line: string, place: number): boolean =>
  isSaid(line, place - 1) && STARTS_A_NUMBER.test(line.slice(place, place + 4));

/** Whether a number that proves what it is begins at a place of a line. */
export const beginsANumber = (line: string, place: number): boolean =>
  provenNumbersIn(line.slice(place, place + NUMBER_REACH)).some(({ start }) => start === 0);

/** Whether a number that proves what it is begins before a stretch of a line and goes on past it: "FR<sup>76</sup> 3000 6000". */
export function isWithinANumber(line: string, start: number, end: number): boolean {
  const from = Math.max(0, start - NUMBER_REACH);
  return provenNumbersIn(line.slice(from, end + NUMBER_REACH)).some(
    (each) => each.start + from < start && each.end + from > end,
  );
}

/** Digits right before a tag, or right after one, spaces between. */
const DIGITS_BEFORE = /\d[^\S\r\n]{0,3}$/;
const DIGITS_AFTER = /^[^\S\r\n]{0,3}(?=[+(\dA-Z])/;

/**
 * Whether a number that proves what it is begins right after a tag that stands
 * after another one: "<b>75011</b> 01 23 45 67 89", "12 m<sup>2</sup> 06 12 34
 * 56 78". Read as one, the first went with the phone.
 */
export function isBeforeANumberOfItsOwn(line: string, place: number): boolean {
  if (!DIGITS_BEFORE.test(line.slice(Math.max(0, place - 4), place))) return false;
  const spaces = DIGITS_AFTER.exec(line.slice(place, place + 5))?.[0].length;
  if (spaces === undefined) return false;
  return beginsANumber(line, place + spaces);
}

/**
 * Whether what stands on both sides of a place of a line is one number that
 * proves what it is, up to an end, and what stands before it is none.
 */
export function isCutByOne(line: string, place: number, end: number): boolean {
  const from = Math.max(0, place - NUMBER_REACH);
  const endsAt = (at: number): boolean =>
    provenNumbersIn(line.slice(from, at)).some((each) => each.end === at - from);
  return endsAt(end) && !endsAt(place);
}

/** Where the phones of the record a text is of stand in a line, in order: one may prove nothing by itself, "0171/1234567". */
export type PhonesIn = (line: string) => ReadonlyArray<{ start: number; end: number }>;

/** Which of some stretches of a line, in order, a place stands within, asked from the first place to the last. */
export function whichHolds(
  stretches: ReturnType<PhonesIn>,
): (place: number) => { start: number; end: number } | undefined {
  let next = 0;
  return (place) => {
    while (next < stretches.length && stretches[next].end <= place) next++;
    return next < stretches.length && stretches[next].start < place ? stretches[next] : undefined;
  };
}

/** Whether a stretch of a line is a number by itself, whatever word stands before it. */
const provesAlone = (number: string): boolean =>
  provenNumbersIn(number).some(({ start, end }) => start === 0 && end === number.length);

/**
 * The number that proves what it is about a place of a line: one that begins
 * there, ends there or goes on over it.
 *
 * @param from - Where what stands before the place is read from.
 * @param ends - The places after it, the last first, one of which may end it.
 */
function provenAbout(
  line: string,
  place: number,
  from: number,
  ends: readonly number[],
): { start: number; end: number } | undefined {
  const last = Math.min(line.length, place + NUMBER_REACH);
  // Only what a word is glued to begins or ends one at a tag: any other is read with what is around it.
  const begins = isANumberAfterAWord(line, place) ? [from, place] : [from];
  const glued = ends.filter((at) => isSaid(line, at) && /\d/.test(line.charAt(at - 1)));
  // One goes on to the end of its digits before a tag ends it: "0171/1<b>234</b>567 12".
  const groups = ends.map((at) => at + /^\d*/.exec(line.slice(at, last))![0].length);
  for (const start of begins) {
    for (const end of new Set([last, ...groups, ...glued])) {
      const read = line.slice(start, end);
      if (read.replace(/\D/g, '').length < FEWEST_DIGITS) continue;
      const found = provenNumbersIn(read)
        .map((each) => ({ start: each.start + start, end: each.end + start }))
        .find(
          (each) =>
            (start === place ? each.start === place : each.start < place && each.end >= place) &&
            (end === last ? each.end < last || last === line.length : each.end === end) &&
            // "Tel 12 0171/1<b>23</b>4567": any digits are a phone after such a word, and more of them follow.
            (!/\d/.test(line.charAt(each.end)) || provesAlone(line.slice(each.start, each.end))),
        );
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * What the tags beside a number that proves what it is, or within it, read as:
 * nothing within it, "4111 1<b>111 1111 1111", and {@link PARTED} where a tag
 * alone parts it from what stands before it or after it.
 */
function readBesideNumbers(
  line: string,
  places: readonly number[],
  reads: Map<number, ReadsWithin>,
): void {
  const parts = (place: number): void => {
    if (isSaid(line, place - 1) && /[^\s]/.test(line.charAt(place))) {
      reads.set(place, { reads: PARTED, isSure: true });
    }
  };
  let past = 0;
  for (const [at, place] of places.entries()) {
    if (place < past) continue;
    if (!/\d/.test(line.charAt(place - 1)) && !STARTS_A_NUMBER.test(line.slice(place, place + 4))) {
      continue;
    }
    let from = Math.max(past, place - NUMBER_REACH);
    while (from > past && from < place && isSaid(line, from - 1)) from++;
    const ends: number[] = [place];
    for (let next = at + 1; next < places.length && places[next] <= place + NUMBER_REACH; next++) {
      ends.unshift(places[next]);
    }
    const found = ends.length > MOST_PARTS ? undefined : provenAbout(line, place, from, ends);
    if (!found) {
      if (isBeforeANumberOfItsOwn(line, place)) reads.set(place, { reads: PARTED, isSure: true });
      continue;
    }
    if (found.start === place) parts(place);
    for (const within of ends) {
      if (within > found.start && within < found.end) reads.set(within, AS_NOTHING);
      else if (within === found.end) parts(within);
    }
    past = found.end;
  }
}

/** The parts of what reads as a word, each from a bound to the next. */
interface WordInParts {
  line: string;
  bounds: number[];
  isALink: boolean;
}

/** What the tags within one word read as. */
function readInParts(
  { line, bounds, isALink }: WordInParts,
  isOfAName: (word: string) => boolean,
  reads: Map<number, ReadsWithin>,
): void {
  const isAName = (from: number, to: number): boolean =>
    isOfAName(line.slice(bounds[from], bounds[to]));
  const isCapital = (place: number): boolean => /\p{Lu}/u.test(line.charAt(place));
  /**
   * Whether some parts are one name: not one followed by another with its
   * capital, "Lind<b>qvist</b><i>Astrid", a login of theirs too, or by a count,
   * "Waters</b>12".
   */
  const isOneName = (from: number, to: number): boolean => {
    if (!isAName(from, to)) return false;
    for (let mid = from + 1; mid < to; mid++) {
      const rest = line.slice(bounds[mid], bounds[to]);
      const isAnother = isCapital(bounds[mid]) && isOfAName(rest);
      if ((isAnother || /^\d+$/.test(rest)) && isAName(from, mid)) return false;
    }
    return true;
  };
  const isLong = (from: number, to: number): boolean => {
    const word = line.slice(bounds[from], bounds[to]);
    return word.length >= SHORTEST_NAME && !isAParticle(folded(word));
  };
  const mayGoOn = isALink || isWithinAnAddress(line, bounds[0], bounds.at(-1)!);
  // "zq@acme<b>.example</b>": the sign after the tag, or before it in an address, goes on what it is beside.
  if (bounds.at(-1) === bounds.at(-2)) reads.set(bounds.pop()!, AS_NOTHING);
  if (bounds[0] === bounds[1] && mayGoOn) reads.set(bounds.shift()!, AS_NOTHING);
  const isBeforeItsSign =
    mayGoOn && UP_TO_ITS_SIGN.test(line.slice(bounds.at(-1)!, bounds.at(-1)! + BESIDE_REACH));
  let apartFrom = 0;
  const isAfterAnAddress = (place: number): boolean =>
    isBeforeItsSign &&
    ENDS_AN_ADDRESS.test(line.slice(Math.max(apartFrom, place - BESIDE_REACH), place));
  /** "Mme Petit R<b>ef 12</b>", "val<b>jean@acme.example</b>": a word goes on in lower case. */
  const goesOn = (from: number): boolean => {
    if (!/^\p{Ll}/u.test(line.charAt(bounds[from]))) return false;
    if (!mayGoOn) return true;
    const before = bounds.slice(0, from).map((at, part) => line.slice(at, bounds[part + 1]));
    return isBeforeItsSign && goesOnInLowerCase(before);
  };
  /** "<b>Contact</b>Mm<i>e</i> Waters": a title is one word wherever a tag cuts it, and ends the word it stands in. */
  const isATitleCut = (from: number, to: number): boolean =>
    to === bounds.length - 1 && mayBeACivility(folded(line.slice(bounds[from], bounds[to])));
  let last: { from: number; isOne: boolean; isLong: boolean } | undefined;
  for (let from = 0; from < bounds.length - 1;) {
    // "Isaure</b>Quillfeather" is two names, each whole in its part.
    let to = Math.min(bounds.length - 1, from + MOST_PARTS);
    while (to > from + 1 && !isOneName(from, to) && !isATitleCut(from, to)) to--;
    for (const cut of bounds.slice(from + 1, to)) reads.set(cut, AS_NOTHING);
    const isOne = isAName(from, to);
    const one = { from, isOne, isLong: isOne && isLong(from, to) };
    if (last) {
      const isATitle = isATitleBefore(
        line.slice(bounds[last.from], bounds[from]),
        line.slice(bounds[from], bounds[to]),
      );
      const place = bounds[from];
      // "Lind<b>qvist</b>valjean@acme.example": an address has no capital, and none takes the end of a link.
      const isAfterAName =
        isBeforeItsSign && last.isLong && !isOne && (isALink || isCapital(bounds[last.from]));
      const isApart = isAfterAnAddress(place) || isAfterAName;
      const isCut = !isApart && !last.isOne && (isALink || (!isOne && goesOn(from)));
      // "Astrid</b>Lindqvist", each with its capital, is two names, and a login of theirs in lower case.
      const areTwo = last.isLong && one.isLong && isCapital(place);
      const isSure = (last.isLong || one.isLong) && !mayGoOn && (areTwo || !isAName(last.from, to));
      if (!isCut) apartFrom = place;
      reads.set(
        place,
        isCut
          ? AS_NOTHING
          : {
              reads: isOne && (last.isOne || isATitle) ? ' ' : PARTED,
              isSure: isApart || isSure,
            },
      );
    }
    last = one;
    from = to;
  }
}

/**
 * What the tags read as at the places of a line where they stand within what
 * reads as a word: nothing where they cut one of a name,
 * "Quill<b>feather</b>", a space between two such words, "Isaure</b><b>Quill",
 * or after a title, "Mme</b><b>Quill", and {@link PARTED} beside any other,
 * "Contact</b>Isaure". That is sure where one of the two is a name:
 * "IsaureContact" was read as a first name nobody knows after her last one,
 * and the label went with it; and where a link begins or goes on. Nothing
 * within a phone of the record.
 */
export function readWithin(
  line: string,
  places: readonly number[],
  isOfAName: (word: string) => boolean,
  phonesIn: PhonesIn = () => [],
): Map<number, ReadsWithin> {
  const reads = new Map<number, ReadsWithin>();
  const phoneAt = whichHolds(phonesIn(line));
  const others = places.filter((place) => {
    if (!phoneAt(place)) return true;
    reads.set(place, AS_NOTHING);
    return false;
  });
  readBesideNumbers(line, others, reads);
  const parted = [...reads].filter(([, { reads: as }]) => as !== '').map(([place]) => place);
  const reaches = reachesOf(
    line,
    parted.sort((a, b) => a - b),
  );
  let next = 0;
  /** The stretch a place stands in, or begins. */
  const reachOf = (place: number): Reach => {
    while (next < reaches.length - 1 && reaches[next].end <= place) next++;
    return reaches[next];
  };
  for (let at = 0; at < places.length;) {
    const first = places[at];
    if (reads.has(first)) {
      at++;
      continue;
    }
    const reach = reachOf(first);
    if (reach.isALink && reach.start === first && isSaid(line, first - 1)) {
      reads.set(first, { reads: PARTED, isSure: true });
      at++;
      continue;
    }
    const endOf = (place: number): number =>
      place +
      PART_AFTER.exec(line.slice(place, Math.min(reach.end, place + BESIDE_REACH)))![0].length;
    const before = PART_BEFORE.exec(
      line.slice(Math.max(reach.start, first - BESIDE_REACH), first),
    )![0];
    // The parts of what reads as a word, each from a place to the next.
    const bounds = [first - before.length, first];
    for (
      at++;
      at < places.length &&
      places[at] < reach.end &&
      !reads.has(places[at]) &&
      endOf(bounds.at(-1)!) >= places[at];
      at++
    ) {
      bounds.push(places[at]);
    }
    bounds.push(endOf(bounds.at(-1)!));
    // "@<b>zquorvath</b>": what stands after its sign is no word of its own.
    if (before === '' && SIGN_BEFORE_ONE.test(line.charAt(first - 1))) bounds.shift();
    const word = line.slice(bounds[0], bounds.at(-1));
    // "D<b>r</b>. Rand" is a title, and no initial after a letter.
    if (STARTS_AN_IBAN.test(word) || mayBeACivility(folded(word))) {
      for (const cut of bounds.slice(1, -1)) reads.set(cut, AS_NOTHING);
    } else readInParts({ line, bounds, isALink: reach.isALink }, isOfAName, reads);
  }
  return reads;
}
