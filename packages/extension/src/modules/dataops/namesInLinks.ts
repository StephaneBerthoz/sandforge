/**
 * The names of people the links of a text hold: a profile's address,
 * "https://people.example/in/astrid-lindqvist", says who it is of.
 *
 * A text is read for names out of its links, whose words are an address's
 * (`redactText`). A run that anonymizes everything reads the links by
 * themselves too, for both names of someone side by side: a dot, a hyphen, an
 * underscore, a plus sign or an escaped space between them read as a space. A
 * first or a last name alone of someone else the run copies,
 * "www.lindqvist-plumbing.example", stays: it is a brand's as often.
 *
 * Pure: a link as its text reads it (`encodedText.ts`), what it says out.
 */

import type { NameFound } from './textRedaction.js';

/** Whether a name found is the first and the last one of someone, together. */
export const isFullName = ({ alone, last, beside }: NameFound): boolean =>
  alone === undefined && last === undefined && beside === undefined;

/** What joins two words of a link: a sign, or the space an escape writes (`SPACE_IN_A_LINK`). */
// oxlint-disable-next-line no-control-regex
const JOINED = /[-._+\u0001]/g;

/**
 * Words an underscore joins out of any link, "astrid_lindqvist": a login's, a
 * file's, and the names of someone in them all the same.
 */
const UNDERSCORED = /(?<![\p{L}\p{N}_])\p{L}+(?:_\p{L}+)+(?![\p{L}\p{N}_])/gu;

/** Where a text holds words so joined, start and end. */
export const underscoredIn = (text: string): Array<[number, number]> =>
  text.includes('_')
    ? Array.from(text.matchAll(UNDERSCORED), ({ 0: words, index }) => [index, index + words.length])
    : [];

/** What stands in a stretch of a text and what takes its place. */
interface FoundInWords {
  start: number;
  end: number;
  replacement: string;
}

/**
 * What stretches of a text hold, its links among them, each read as words.
 *
 * @param stretches - Where they stand in it, start and end.
 * @param foundIn - What the words of one hold.
 * @returns Each where it stands in the text, what takes its place joined as
 *   what it replaces was.
 */
export function wordsJoinedIn(
  text: string,
  stretches: ReadonlyArray<readonly [number, number]>,
  foundIn: (words: string) => readonly FoundInWords[],
): FoundInWords[] {
  return stretches.flatMap(([from, to]) => {
    const written = text.slice(from, to);
    const words = written.replace(JOINED, ' ');
    return foundIn(words).map(({ start, end, replacement }) => {
      const between = words.slice(start, end).indexOf(' ');
      const joined =
        between === -1
          ? replacement
          : replacement.trim().replace(/\s+/g, written.charAt(start + between));
      return { start: from + start, end: from + end, replacement: joined };
    });
  });
}
