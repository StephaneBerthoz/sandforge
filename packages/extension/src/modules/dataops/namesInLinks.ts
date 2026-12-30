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

import { inALink } from './encodedText.js';
import type { NameFound } from './textRedaction.js';

/** Whether a name found is the first and the last one of someone, together. */
export const isFullName = ({ alone, last, beside }: NameFound): boolean =>
  alone === undefined && last === undefined && beside === undefined;

/** What joins two words of a link: a sign, or the space an escape writes (`SPACE_IN_A_LINK`). */
// oxlint-disable-next-line no-control-regex
const JOINED = /[-._+\u0001]/g;

/** What stands in a link and what takes its place. */
interface FoundInALink {
  start: number;
  end: number;
  replacement: string;
}

/**
 * What the links of a text hold, each read as words.
 *
 * @param links - Where they stand in it, start and end.
 * @param foundIn - What the words of a link hold.
 * @returns Each where it stands in the text, what takes its place joined as
 *   what it replaces was.
 */
export function wordsInLinks(
  text: string,
  links: ReadonlyArray<readonly [number, number]>,
  foundIn: (words: string) => readonly FoundInALink[],
): FoundInALink[] {
  return links.flatMap(([from, to]) => {
    const link = text.slice(from, to);
    const words = link.replace(JOINED, ' ');
    return foundIn(words).map(({ start, end, replacement }) => {
      const between = words.slice(start, end).indexOf(' ');
      const joined =
        between === -1
          ? replacement
          : replacement.trim().replace(/\s+/g, link.charAt(start + between));
      return { start: from + start, end: from + end, replacement: inALink(joined) };
    });
  });
}
