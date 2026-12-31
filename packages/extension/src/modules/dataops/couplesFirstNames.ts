/**
 * The first name of a couple kept as one contact, "Odile & Marc", "Jean et
 * Anne": a text writes either of the two, "Odile a appelé", or both joined
 * otherwise or the other way round, "Marc et Odile Vasseur", and none of these
 * was the first name the record holds.
 *
 * Both are first names, one of them one people are known to have: "Research &
 * Development" is a service, and "Jean Marc" one name.
 *
 * Pure: a first name in, the others its people are written by out.
 */

import { isAWordOfWork, readsAs } from './commonLastNames.js';
import { folded } from './firstNameAlone.js';
import { isAFirstName } from './firstNamesKnown.js';

/** The words that join two people. */
const JOINED_BY = ['et', 'and', 'und', 'y', 'e', 'i', 'en', 'og', 'och', 'и', 'та', 'και', 've'];

const JOINED = new RegExp(String.raw`\s*[&+/]\s*|\s+(?:${JOINED_BY.join('|')})\s+`, 'iu');

/** A first name of one word or two, with its capital. */
const A_FIRST_NAME = /^\p{Lu}[\p{L}\p{M}'\u2019]+(?:[ -]\p{L}[\p{L}\p{M}'\u2019]+)?$/u;

/** Whether a word is one people may have for a first name, and names no service nor thing. */
const mayBeOne = (word: string): boolean =>
  isAFirstName(word) || (readsAs(word) === 'name' && !isAWordOfWork(word));

/** The two first names of a couple; undefined for any other value. */
function twoOf(first: string): [string, string] | undefined {
  const names = first.trim().split(JOINED);
  if (names.length !== 2 || !names.every((name) => A_FIRST_NAME.test(name))) return undefined;
  const words = names.map((name) => folded(name).split(/[ -]/)[0]!);
  if (!words.some(isAFirstName) || !words.every(mayBeOne)) return undefined;
  return names as [string, string];
}

/** The first names a couple is written by, besides the one held: each of the two, then both together. */
export function firstNamesOfACouple(first: string): string[] {
  const names = twoOf(first);
  if (!names) return [];
  const [one, other] = names;
  const together = [
    [one, other],
    [other, one],
  ].flatMap((two) => ['', ...JOINED_BY].map((by) => two.join(by === '' ? ' ' : ` ${by} `)));
  return [one, other, ...together.filter((each) => each !== first)];
}

/** A name that holds a couple's whole, up to their last name: "Odile & Marc Vasseur". */
const WHOLE = new RegExp(
  String.raw`^\s*(\p{Lu}[\p{L}\p{M}-]+(?:${JOINED.source})\p{Lu}[\p{L}\p{M}-]+)\s+(\p{L}.*)$`,
  'iu',
);

/** The whole name of each of the two, of such a name; none for any other. */
export function wholeNamesOfACouple(name: string): string[] {
  // Most names join no one.
  const read = /[&+/]|\s\S{1,3}\s/.test(name) ? WHOLE.exec(name) : null;
  if (!read) return [];
  return (twoOf(read[1]!) ?? []).map((first) => `${first} ${read[2]!}`);
}
