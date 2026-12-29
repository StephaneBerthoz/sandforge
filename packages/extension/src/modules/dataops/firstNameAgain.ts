/**
 * Whether a first name names its person again in a text that has named them,
 * "Spoke with Rémi. Close the rémi file.", and what of it a text about them
 * leaves for someone to read.
 *
 * On a record about the person, whatever the case: wherever nothing beside it
 * says the word, the town or the street it also is (`besideAWordName.ts`). A
 * town or a country, "livraison à nancy", waits for a word that says someone.
 * Where the sentence may say either, it stays and is given to read again; where
 * it plainly says the word, "we hope so", it stays and nothing is said.
 *
 * On a record about someone else, which named them in full, a word or a town
 * waits for a word that says someone too: "max amount 3000" and "livré en
 * france" are no news of Max Dupont nor of France Martin.
 *
 * Pure: a text and where the name stands in it, a yes or a no out.
 */

import { isAWordToo, isSomeoneThere, saysThere, type SaysThere } from './besideAWordName.js';
import { isAPlaceToo } from './commonWordNames.js';
import {
  BESIDE_REACH,
  CAPITAL,
  CAPITAL_AFTER,
  folded,
  isATitle,
  isOfAnotherName,
  isSomeone,
  namesThemAlone,
  OF,
} from './firstNameAlone.js';

/** Another word once its accents are read: "il est marié", "un rosé". */
const ANOTHER_WORD = /^(?:marié|rosé)$/iu;

/** "Elle se marie": the verb of any "marie". */
const A_VERB_OF_ONESELF = /(?<![\p{L}\p{M}])se\s+$/iu;

/** Before a country, in French: "livré en france". */
const EN = /(?<![\p{L}\p{M}])en\s+$/iu;

/** What a capital says after a first name besides a last name: a day, "Call Marie Monday". */
const A_DAY =
  /^\s+(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch)(?![\p{L}\p{M}])/iu;

/** What a first name says in a text of a record about its person. */
function saysOfThem(text: string, start: number, end: number): SaysThere {
  if (namesThemAlone(text, start, end)) return 'person';
  if (isOfAnotherName(text, start, end)) return 'word';
  const name = text.slice(start, end);
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const after = text.slice(end, end + BESIDE_REACH);
  if (ANOTHER_WORD.test(name.normalize('NFC')) || A_VERB_OF_ONESELF.test(before)) return 'word';
  const first = folded(name);
  if (isAPlaceToo(first)) {
    if (isSomeone(before, after) || isSomeoneThere(text, start, end)) return 'person';
    return !CAPITAL.test(name) && EN.test(before) ? 'word' : 'either';
  }
  // "Dean of Students", and "Mark of accounting".
  if (OF.test(after) && isATitle(first)) return 'word';
  const says = saysThere(text, start, end);
  return says === 'person' && OF.test(after) && isAWordToo(first) ? 'either' : says;
}

/**
 * Whether a first name names its person again in a text of a record about them
 * that has just named them.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function namesThemAgain(text: string, start: number, end: number): boolean {
  return saysOfThem(text, start, end) === 'person';
}

/**
 * Whether a first name names again someone a text has named in full, on a
 * record that is not about them. Before a word with its capital it is another
 * person's: "Marie Dupont agrees. Marie Laforet lamp to send".
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function namesNoOther(text: string, start: number, end: number): boolean {
  const name = text.slice(start, end);
  const after = text.slice(end, end + BESIDE_REACH);
  const isCapital = CAPITAL.test(name);
  // In a text in capitals, one more says nothing.
  const says = isCapital && name !== name.toUpperCase();
  if (says && CAPITAL_AFTER.test(after) && !A_DAY.test(after)) return false;
  if (isCapital) return namesThemAlone(text, start, end);
  const first = folded(name);
  if ((isAWordToo(first) || isAPlaceToo(first)) && !isSomeoneThere(text, start, end)) return false;
  return saysOfThem(text, start, end) === 'person';
}

/**
 * Whether a first name left in a text of a record about its person may be
 * theirs, for someone to read: "Livraison à Nancy", "Rose is late", "saw rémi
 * yesterday", "it needs hope". A street, a saint, "Dean of Students" and "Will
 * call back" are no one's, whoever reads them.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function mayNameThem(text: string, start: number, end: number): boolean {
  return saysOfThem(text, start, end) !== 'word';
}
