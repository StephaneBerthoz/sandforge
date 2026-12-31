/**
 * The last names someone is written by beside their first one where their
 * record holds a longer one: "Lucía Ferrándiz" is Lucía Ferrándiz Oquendo,
 * "Johannes Hoeven" and "Johannes v.d. Hoeven" Johannes van der Hoeven. The
 * whole last name was looked for as it is held, and none of these is it.
 *
 * - one of two names, joined by a space or a hyphen, or some of three side by
 *   side: "Marchadier" and "Loubet" of Marchadier-Loubet;
 * - without its particles, or with them shortened: "La Tour" and "Tour" of de
 *   La Tour, "vd Hoeven", "v. d. Berg";
 * - without what follows it and is no name: "Brannock" of "Brannock Jr.",
 *   "Wexforde" of "Wexforde (left company)", "Trevanion" of "Trevanion - DO
 *   NOT CALL";
 * - the one they were born with, beside the other: "Marchadier née Poulain".
 *
 * Each is looked for right beside their whole first name alone, in any text:
 * by itself it is another's as often. The same last name spelled with an
 * apostrophe or a space the record has not, or without the one it has,
 * "ORourke" and "O'Rourke", is theirs wherever the one held is
 * ({@link spellingsOf}).
 *
 * Pure: a last name as its record holds it, the others it is written as.
 */

import { isAParticle, isNoOnesName, readsAs } from './commonLastNames.js';
import { isAFirstName } from './firstNamesKnown.js';

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** What stands before the name someone was born with or took, without accents. */
const BORN = setOf(`
  ne nee born geb geborene geborener geborenen nata nato nacida nascida nascido ep epse epouse vve
  veuve verh aka alias formerly
`);

/** What follows a last name and is none, folded. */
const AFTER_IT = setOf(`
  jr sr jnr snr junior senior jun sen ii iii iv phd md esq cpa dds dvm rn mba msc bsc llm obe mbe
`);

/** What a particle is shortened as: "vd Hoeven", "v. d. Hoeven", "v. Bülow". */
const SHORTENED: ReadonlyMap<string, readonly string[]> = new Map([
  ['van der', ['vd', 'v d', 'v der', 'vander']],
  ['van den', ['vd', 'v d', 'v den', 'vanden']],
  ['van de', ['vd', 'v d', 'v de', 'vande']],
  ['von der', ['vd', 'v d', 'v der']],
  ['van', ['v']],
  ['von', ['v']],
  ['de la', ['dela', 'd l']],
]);

/** What ends a last name before a note: a bracket, a dash between spaces, a comma, a slash. */
const NOTE = /\s*[([{<*|/;,:"\u201c\u00ab]\s*|\s+[-\u2013\u2014]+\s+/u;

/** A name a slash or a bracket gives beside another: one word with its capital, "Dupont (Martin)". */
const ONE_NAME = /^\p{Lu}[\p{L}\p{M}'\u2019]*\p{Ll}[\p{L}\p{M}'\u2019]*[)\]}>]?$/u;

/** The fewest letters of one, and the most a last name gives. */
const FEWEST = 3;
const MOST = 16;

/** Where the capitals of a last name written in one word part it: "O|Rourke", "Mac|Giolla", "De|La|Tour". */
const BY_CAPITALS = /(?<=\p{Ll}\p{M}*)(?=\p{Lu})|(?<=\p{Lu}\p{M}*)(?=\p{Lu}\p{M}*\p{Ll})/u;

/** What stands before an apostrophe or a space of a last name, besides its particles: "O'Rourke", "Mc Kenna". */
const BEFORE_THE_REST = setOf('o d l dell dall sant mac mc fitz ben bin abu ibn');

/** The fewest letters of a last name looked for with its words run together. */
const FEWEST_TOGETHER = 5;

/** Most last names: one word, no capital within it. */
const IN_ONE_WAY = /^\p{Lu}?\p{Ll}+$/u;

/**
 * The same last name as others spell it, each by its words, folded: its words
 * run together where the record parts them, "ORourke", "Macgiolla"; and parted
 * where the record runs them together, "O'Hanlon" of OHanlon, told by the
 * capitals it has. None that is a first name or a word as well, "Daniel" of
 * D'Aniel, "Open" of O'Pen.
 *
 * @param last - As {@link otherLastNamesOf} takes it.
 * @param wordsOf - The words of a name, folded.
 */
export function spellingsOf(
  last: string,
  wordsOf: (name: string) => string[],
): ReadonlyArray<readonly string[]> {
  if (IN_ONE_WAY.test(last)) return [];
  const words = wordsOf(last);
  if (words.length > 1) {
    const together = words.join('');
    const isTheirs =
      together.length >= FEWEST_TOGETHER &&
      /^\p{L}+$/u.test(together) &&
      words.slice(0, -1).every((word) => isAParticle(word) || BEFORE_THE_REST.has(word)) &&
      !isAFirstName(together) &&
      readsAs(together) === 'name';
    return isTheirs ? [[together]] : [];
  }
  const parts = last
    .trim()
    .split(BY_CAPITALS)
    .flatMap((part) => wordsOf(part));
  if (parts.length < 2 || parts.join('') !== words[0]) return [];
  const isOne = (word: string): boolean => isAParticle(word) || BEFORE_THE_REST.has(word);
  return parts.slice(0, -1).every(isOne) && parts.at(-1)!.length >= FEWEST ? [parts] : [];
}

/** The names of a last name, each with its particles before it: "de la tour", "kervran". */
function namesOf(words: readonly string[]): string[][] {
  const names: string[][] = [];
  let name: string[] = [];
  for (const word of words) {
    name.push(word);
    if (isAParticle(word)) continue;
    names.push(name);
    name = [];
  }
  return names;
}

/** A name of some words without its particles, one after another, and with each shortened. */
function withFewerParticles(words: readonly string[]): string[][] {
  const forms = [[...words]];
  let first = 0;
  while (first < words.length - 1 && isAParticle(words[first]!)) {
    for (const count of [2, 1]) {
      const shortened = SHORTENED.get(words.slice(first, first + count).join(' ')) ?? [];
      if (first === 0) {
        for (const form of shortened) forms.push([...form.split(' '), ...words.slice(count)]);
      }
    }
    first++;
    forms.push(words.slice(first));
  }
  return forms;
}

/**
 * The other last names someone is written by beside their first one, each by
 * its words, folded: see the module's comment.
 *
 * @param last - Their last name, as their record holds it, its spaces and hyphens written as such.
 * @param wordsOf - The words of a name, folded.
 */
export function otherLastNamesOf(
  last: string,
  wordsOf: (name: string) => string[],
): ReadonlyArray<readonly string[]> {
  const spelled = spellingsOf(last, wordsOf);
  // Most last names are of one word.
  if (/^[\p{L}\p{M}]*$/u.test(last)) return spelled;
  const held = wordsOf(last).join(' ');
  const parts = last.trim().split(NOTE);
  const read = parts.flatMap((part, nth) => {
    const words = wordsOf(part);
    const isANote = nth > 0 && !BORN.has(words[0] ?? '');
    const [word = ''] = words;
    const isAName =
      words.length === 1 &&
      ONE_NAME.test(part.trim()) &&
      readsAs(word) === 'name' &&
      !AFTER_IT.has(word);
    return isANote && !isAName ? [] : [words];
  });
  const others = new Map(spelled.map((words) => [words.join(' '), words]));
  const take = (words: readonly string[]): void => {
    const name = words.join(' ');
    const own = words.at(-1) ?? '';
    if (name === held || others.size >= MOST || own.length < FEWEST) return;
    if (isAParticle(own) || readsAs(own) === 'small' || isNoOnesName(words)) return;
    others.set(name, words);
  };
  for (const words of read) {
    // "Marchadier née Poulain" holds two last names, "Brannock Jr." one.
    const each: string[][] = [[]];
    for (const word of words) {
      if (BORN.has(word)) each.push([]);
      else each.at(-1)!.push(word);
    }
    for (const name of each) {
      while (name.length > 1 && AFTER_IT.has(name.at(-1)!)) name.pop();
      const names = namesOf(name);
      for (let from = 0; from < names.length; from++) {
        for (let to = names.length; to > from; to--) {
          for (const form of withFewerParticles(names.slice(from, to).flat())) take(form);
        }
      }
    }
  }
  return [...others.values()];
}
