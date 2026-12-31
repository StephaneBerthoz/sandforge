/**
 * The names of people the links of a text hold: a profile's address,
 * "https://people.example/in/astrid-lindqvist", says who it is of.
 *
 * A text is read for names out of its links, whose words are an address's
 * (`redactText`). A run that anonymizes everything reads the links by
 * themselves too, for both names of someone side by side: a dot, a hyphen, an
 * underscore, a plus sign or an escaped space between them read as a space, and
 * so what parts two folders of an address or two answers of its question,
 * "?firstName=Astrid&lastName=Lindqvist". A first or a last name alone of someone else the run copies,
 * "www.lindqvist-plumbing.example", stays: it is a brand's as often.
 *
 * An address written without its `https://`, "linkedin.com/in/astrid-lindqvist",
 * is read so as well, and as a part of its sentence besides.
 *
 * Pure: a link as its text reads it (`encodedText.ts`), what it says out.
 */

import { saysOneOfTheTwo, type SaysOneOfTheTwo } from './labelledNames.js';
import { apartFrom } from './textReading.js';
import type { NameFound } from './textRedaction.js';
import { linksOf } from './webAddresses.js';

/** Whether a name found is the first and the last one of someone, together. */
export const isFullName = ({ alone, last, beside }: NameFound): boolean =>
  alone === undefined && last === undefined && beside === undefined;

/** What joins two words of a link: a sign, or the space an escape writes (`SPACE_IN_A_LINK`). */
// oxlint-disable-next-line no-control-regex
const JOINED = /[-._+\u0001]/g;

/**
 * Words an underscore joins out of any link, "astrid_lindqvist" or
 * "CV_2026_Jean-Pierre_Vasseur": a login's, a file's, and the names of someone
 * in them all the same.
 */
const UNDERSCORED =
  /(?<![\p{L}\p{N}_]|[\p{L}\p{N}]['\u2019-])[\p{L}\p{N}]+(?:['\u2019-][\p{L}\p{N}]+)*(?:_+[\p{L}\p{N}]+(?:['\u2019-][\p{L}\p{N}]+)*)+/gu;

/** Where a text holds words so joined, start and end. */
export const underscoredIn = (text: string): Array<[number, number]> =>
  text.includes('_')
    ? Array.from(text.matchAll(UNDERSCORED), ({ 0: words, index }) => [index, index + words.length])
    : [];

/** The page of a site, the address written with no scheme nor "www.", and up to the end of its sentence. */
const PAGE =
  /(?<![\p{L}\p{N}@/\\:._-])(?![Ww]{3}\.)(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62}[\p{L}\p{N}])?\.)+\p{L}{2,24}(?::\d{1,5})?\/[^\s<>"'|]*[^\s<>"'|.,;:!?)\]}]/gu;
const MAY_HOLD_A_PAGE = /\.\p{L}{2,24}(?::\d{1,5})?\//u;

/** Where a text gives the address of a page as one says it, "linkedin.com/in/astrid-lindqvist", start and end. */
export const pagesIn = (text: string): Array<[number, number]> =>
  MAY_HOLD_A_PAGE.test(text)
    ? Array.from(text.matchAll(PAGE), ({ 0: page, index }) => [index, index + page.length])
    : [];

/** Every stretch of a text whose words a sign joins: its links, the pages it names, what an underscore joins out of them. */
export function joinedIn(
  text: string,
  links: ReadonlyArray<readonly [number, number]> = linksOf(text),
): Array<readonly [number, number]> {
  const addresses = [...links, ...pagesIn(text)];
  const isInNoAddress = apartFrom(addresses);
  return [
    ...addresses,
    ...underscoredIn(text).filter(([start]) => isInNoAddress(start, start + 1)),
  ];
}

/** What stands in a stretch of a text and what takes its place. */
interface FoundInWords {
  start: number;
  end: number;
  replacement: string;
}

/** What parts two words of a link that stand side by side: a folder, or the name of the next answer. */
const PARTED = /[/?#&]*[?&](?:amp;)?([\w.[\]-]{1,64})=|[/?#&]+/g;

/** Where a part of a link stands in the words read of it, and in the link. */
interface Part {
  at: number;
  from: number;
  length: number;
}

/** A part of a link as it is written, and which of someone's two names its answer says it is. */
interface Answer {
  from: number;
  to: number;
  says?: SaysOneOfTheTwo | undefined;
}

/** The most people one link names so, each under the names of its answers. */
const MOST_PEOPLE = 8;

/**
 * The parts of a link, a first and a last name its answers say with others
 * between them side by side after the rest: "first=Astrid&city=Malmo&last=Lindqvist"
 * says who it is as "first=Astrid&last=Lindqvist" does.
 */
function withNamesTogether(answers: readonly Answer[]): readonly Answer[] {
  const each = answers.filter(({ says }) => says !== undefined);
  const isOneKind = each.every(({ says }) => says?.says === each[0]?.says?.says);
  const ofAny = isOneKind ? each.filter(({ says }) => says?.isAnyName) : [];
  // "name=Astrid&surname=Lindqvist": of any name, it is the one no other answer says.
  const isTheOther = ofAny.length < each.length;
  const those = (kind: 'first' | 'last') =>
    each
      .filter((one) => (one.says?.says === kind) !== (isTheOther && ofAny.includes(one)))
      .slice(0, MOST_PEOPLE);
  const lasts = those('last');
  const apart = those('first').flatMap((first, nth) => {
    const last = lasts[nth];
    if (!last || Math.abs(answers.indexOf(first) - answers.indexOf(last)) === 1) return [];
    return [first, last];
  });
  return apart.length === 0
    ? answers
    : [...answers.filter((answer) => !apart.includes(answer)), ...apart];
}

/**
 * A link as its words, a space for what joins two of them and a line for each
 * of its parts: a name goes on in the next one, "astrid/lindqvist", and what a
 * whole answer holds between the two is no middle name of theirs. What its
 * answers are named comes last, apart: "forms example Astrid Lindqvist |
 * firstName | lastName".
 */
function asWords(written: string): { words: string; parts: Part[] } {
  const parts: Part[] = [];
  const names: Array<[number, number]> = [];
  let words = '';
  const read = (from: number, to: number, after: string): void => {
    if (words !== '') words += after;
    parts.push({ at: words.length, from, length: to - from });
    words += written.slice(from, to);
  };
  const answers: Answer[] = [];
  let from = 0;
  let says: Answer['says'];
  for (const { 0: sign, 1: name, index } of written.matchAll(PARTED)) {
    if (index > from) answers.push({ from, to: index, says });
    from = index + sign.length;
    says = name ? saysOneOfTheTwo(name) : undefined;
    if (name) names.push([from - 1 - name.length, from - 1]);
  }
  if (from < written.length) answers.push({ from, to: written.length, says });
  for (const { from: start, to } of withNamesTogether(answers)) read(start, to, '\n');
  for (const [start, end] of names) read(start, end, ' | ');
  return { words: words.replace(JOINED, ' '), parts };
}

/**
 * What stretches of a text hold, its links among them, each read as words.
 *
 * @param stretches - Where they stand in it, start and end.
 * @param foundIn - What the words of one hold.
 * @returns Each where it stands in the text, what takes its place joined as
 *   what it replaces was; one that two parts of a link share, half in each.
 */
export function wordsJoinedIn(
  text: string,
  stretches: ReadonlyArray<readonly [number, number]>,
  foundIn: (words: string) => readonly FoundInWords[],
): FoundInWords[] {
  return stretches.flatMap(([from, to]) => {
    const written = text.slice(from, to);
    const { words, parts } = asWords(written);
    return foundIn(words).flatMap(({ start, end, replacement }) => {
      const held = parts
        .filter(({ at, length }) => at < end && start < at + length)
        .map(({ at, from: own, length }) => ({
          start: own + Math.max(start, at) - at,
          end: own + Math.min(end, at + length) - at,
        }));
      const says = replacement.trim().split(/\s+/);
      return held.map((half, nth) => {
        // Half of a name in each part that held one of it; within one, joined as it was.
        const own = nth === held.length - 1 ? says.slice(nth) : says.slice(nth, nth + 1);
        // The hyphen of "Jean-Pierre_Vasseur" joins no two of them.
        const signs = written.slice(half.start, half.end).match(JOINED) ?? [];
        const sign = signs.find((each) => each !== '-') ?? signs[0] ?? ' ';
        return { start: from + half.start, end: from + half.end, replacement: own.join(sign) };
      });
    });
  });
}
