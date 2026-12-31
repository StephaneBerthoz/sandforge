/**
 * What a text writes of someone in a way a run leaves as it is, on the records
 * of others above all: their two names joined to other words by hyphens or
 * slashes, `CV-Marie-Dupont.pdf`, `/docs/Marie/Dupont`; one letter at a time,
 * "D U P O N T"; or their last name said once for two people, "Marie and Paul
 * Dupont".
 *
 * None proves whose name it is: a product, a path and another couple are
 * written so too. A verification reads them again as the names they may be,
 * for someone to look at (`PeopleOfTheRun.doubtsIn`).
 *
 * Pure: a text in, the words to look for names in out.
 */

import { linksOf } from './webAddresses.js';

/**
 * Words three or more of which a hyphen or a slash joins, or two after the
 * slash of a path; none begins with a digit. Each is read so far and no
 * further: from every sign of a text of "a.a.a." it was read to its end again.
 */
const WORD = String.raw`\p{L}[\p{L}\p{M}\p{N}'\u2019._]{0,60}`;
const JOINED = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{N}])(?:[/\\]?${WORD}(?:[-/\\]${WORD}){2,}|[/\\]${WORD}[/\\]${WORD})`,
  'gu',
);

/** Four letters or more, each apart from the next by one space or a dot. */
const LETTERS = /(?<![\p{L}\p{M}\p{N}])\p{L}(?:[ .\u00a0]\p{L}){3,}(?![\p{L}\p{M}\p{N}])/gu;

/** The two first names of a couple before the last name they share, each of no more letters than a name has. */
const A_NAME = String.raw`\p{Lu}[\p{L}\p{M}'\u2019-]{1,40}`;
const COUPLE = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{N}])(${A_NAME})[^\S\r\n]+(?:et|and|und|y|e|i|en|og|och|и|та|και|ve|[&+])` +
    String.raw`[^\S\r\n]+${A_NAME}[^\S\r\n]+(${A_NAME}(?:[^\S\r\n]+${A_NAME})?)`,
  'gu',
);

/** What a text writes of names so. */
export interface SpelledApart {
  /** The words of each chain side by side, and the first name of a couple beside the last one they share. */
  both: string[];
  /** Each word written a letter at a time, whole. */
  whole: string[];
}

/** The names a text may write so; undefined for a text that writes none. */
export function spelledApartIn(text: string): SpelledApart | undefined {
  const links = linksOf(text);
  const joined = Array.from(text.matchAll(JOINED), ({ 0: words, index }) => ({ words, index }))
    .filter(({ index }) => !links.some(([start, end]) => start <= index && index < end))
    .map(({ words }) => words.replace(/[-/\\]/g, ' ').trim());
  const couples = Array.from(text.matchAll(COUPLE), ([, first, last]) => `${first} ${last}`);
  const whole = Array.from(text.matchAll(LETTERS), ([letters]) =>
    letters.replace(/[ .\u00a0]/g, ''),
  );
  const both = [...joined, ...couples];
  return both.length + whole.length === 0 ? undefined : { both, whole };
}
