/**
 * The names of people the links of a text hold: a profile's address,
 * "https://people.example/in/astrid-lindqvist", says who it is of.
 *
 * A text read for names leaves its links alone, whose words are an address's
 * (`redactText`). A dataset goes into a repository, and its control refuses it
 * where a redacted text still says the full name of someone: a link that held
 * one refused the extraction for good. So the links of its texts are read too,
 * for both names of someone side by side: a dot, a hyphen, an underscore, a
 * plus sign or an escaped space between them read as a space, and the escapes
 * of a letter as that letter. A first or a last name alone, whoever the text is
 * about, "www.lindqvist-plumbing.example", and two names run together stay, as
 * in any text redacted.
 */

import type { NameFound } from '../dataops/textRedaction.js';
import { linksOf } from '../dataops/webAddresses.js';

/** A full name a link holds: where it stands in the text, what takes its place, and its words. */
export interface NameInALink extends NameFound {
  name: string;
}

/** Whether a name found is the first and the last one of someone, together. */
export const isFullName = ({ alone, last, beside }: NameFound): boolean =>
  alone === undefined && last === undefined && beside === undefined;

/** What joins two words of a link. */
const JOINED = /^[-._+\s]$/;

/** What would end a link, or say something else in it, were a name written with it. */
const UNSAFE = /[\s<>"'%#?&/]/g;

/** A link read as words. */
interface LinkRead {
  /** Its characters, its escapes read and what joins two words a space. */
  words: string;
  /** Where each of them stands in the link, and where the link ends. */
  at: number[];
}

function readLink(link: string): LinkRead {
  let words = '';
  const at: number[] = [];
  const give = (char: string, index: number): void => {
    for (let unit = 0; unit < char.length; unit++) at.push(index);
    words += JOINED.test(char) ? ' ' : char;
  };
  for (const { 0: part, index } of link.matchAll(/(?:%[\da-f]{2})+|[\s\S]/gi)) {
    let decoded = part;
    try {
      if (part.length > 1) decoded = decodeURIComponent(part);
    } catch {
      // Escapes of no text: left as they are written.
    }
    const escaped = decoded !== part;
    let from = index;
    for (const char of decoded) {
      give(char, from);
      from += escaped ? 3 * Buffer.byteLength(char) : char.length;
    }
  }
  return { words, at: [...at, link.length] };
}

/** A name as a link holds it, its words joined as those it replaces were. */
const joinedAs = (name: string, sign: string): string =>
  name
    .split(/\s+/)
    .map((word) =>
      word.replace(UNSAFE, (char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`),
    )
    .join(sign);

/**
 * The full names the links of a text hold, first to last.
 *
 * @param foundIn - The names a text holds, the link read as words given for one.
 */
export function namesInLinks(
  text: string,
  foundIn: (words: string) => readonly NameFound[],
): NameInALink[] {
  return linksOf(text).flatMap(([start, end]) => {
    const { words, at } = readLink(text.slice(start, end));
    return foundIn(words).flatMap((found): NameInALink[] => {
      if (!isFullName(found)) return [];
      const name = words.slice(found.start, found.end);
      const between = found.start + name.indexOf(' ');
      const sign = name.includes(' ')
        ? text.slice(start + at[between], start + at[between + 1])
        : '-';
      return [
        {
          start: start + at[found.start],
          end: start + at[found.end],
          replacement: joinedAs(found.replacement, sign),
          name,
        },
      ];
    });
  });
}
