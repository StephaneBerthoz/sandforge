/**
 * Whether a first name that stands alone in a text names the person it is
 * looked for: "Rappeler Marie demain" kept the name of the contact the task
 * is about, whom only "Marie Dupont" named.
 *
 * It is asked of a first name of the text's own record, or of someone that
 * record points at: whoever else is named Marie, a text about her says
 * nothing of them. It names her where it is written with its capital, and is
 * none of these:
 * - a word any sentence, a title or a calendar writes with a capital, "Dean
 *   of Students", "Grant request", "Due in May", a town or a country among
 *   them, "Paris" (`isAWordAlone`);
 * - the start or the end of a compound name, "Jean-Marie";
 * - a saint, and what is named after one, "Saint-Pierre", "San Diego".
 *
 * Pure: a text and where the name stands in it, a yes or a no out.
 */

import { isAWordAlone } from './commonWordNames.js';

const CAPITAL = /^\p{Lu}/u;

/** A word with its capital joined by a hyphen before, or after: a compound name's other half. */
const JOINED_BEFORE = /(?<![\p{L}\p{M}])\p{Lu}[\p{L}\p{M}]*-$/u;
const JOINED_AFTER = /^-\p{Lu}/u;

/** A saint's title, in the languages the texts are read in. */
const SAINT =
  /(?<![\p{L}\p{M}\p{N}])(?:saints?|saintes?|ste?|san|santa|santo|s[aã]o|sankt)[.\s-]+$/iu;

/** What makes a title of the word before it, whichever the word: "Dean of Students". */
const OF = /^\s+of\s/i;

/** The word right before a name and the one right after it, an apostrophe or spaces between. */
const WORD_BEFORE = /(\p{L}[\p{L}\p{M}]*)(?:\s+|\s*['\u2019]\s?)$/u;
const WORD_AFTER = /^\s+(\p{L}[\p{L}\p{M}]*)/u;

/** How far before and after a name the words beside it are read. */
const BESIDE_REACH = 40;

/** A word without its case nor its accents, as the words it is looked up among are. */
const folded = (word: string): string =>
  word
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();

/**
 * Whether a first name names its person where it stands alone: see the
 * module's comment.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function namesThemAlone(text: string, start: number, end: number): boolean {
  const name = text.slice(start, end);
  if (!CAPITAL.test(name)) return false;
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const after = text.slice(end, end + BESIDE_REACH);
  if (JOINED_BEFORE.test(before) || JOINED_AFTER.test(after)) return false;
  if (SAINT.test(before) || OF.test(after)) return false;
  return !isAWordAlone(
    folded(name),
    folded(WORD_BEFORE.exec(before)?.[1] ?? ''),
    folded(WORD_AFTER.exec(after)?.[1] ?? ''),
  );
}
