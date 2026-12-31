/**
 * The figures of a text that are no one's number, each told by itself,
 * whatever digits stand beside it: a run that anonymizes everything reads no
 * phone, no card and no account in them.
 *
 * A long text takes eight digits with a space, a dot or a dash among them for
 * a phone. What made them something else was looked for in the whole of a run
 * alone: a day before its hour was written over, "On +33639980966:30, the
 * server stopped". Here a run is read figure by figure, from its first digit
 * and past each of its spaces; what is left of it is read as before.
 *
 * Pure: a text in, where its figures stand.
 */

import { NUMBER_IN_TEXT } from './cardNumbersInText.js';
import { dateAt } from './datesInText.js';

/** Where a figure starts and ends in the text. */
export type Figure = readonly [start: number, end: number];

/** The digits from which a number is read as someone's. */
const LEAST_DIGITS = 8;
const HOLDS_AS_MANY = new RegExp(String.raw`\d(?:\D*\d){${LEAST_DIGITS - 1}}`);

/** What parts two figures of one run. */
const SIGN = /[ .-]/;

/** The figures of one run of digits and signs, first to last. */
function figuresOfARun(text: string, start: number, end: number): Figure[] {
  const figures: Figure[] = [];
  let at = start;
  let isFirst = true;
  let isAfterADay = false;
  while (at < end) {
    const day = dateAt(text, at, { isFirst, isAfterADay });
    if (day !== undefined) {
      figures.push([at, day]);
      at = SIGN.test(text.charAt(day)) ? day + 1 : day;
      isAfterADay = true;
      isFirst = true;
      if (!/\d/.test(text.charAt(at))) break;
      continue;
    }
    const space = text.indexOf(' ', at);
    if (space === -1 || space >= end) break;
    at = space + 1;
    isFirst = false;
    isAfterADay = false;
  }
  return figures;
}

/**
 * The figures of a text (see the module's comment), in the order they stand,
 * none over another.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function figuresIn(text: string): Figure[] {
  if (!HOLDS_AS_MANY.test(text)) return [];
  const figures: Figure[] = [];
  for (const { 0: number, index } of text.matchAll(NUMBER_IN_TEXT)) {
    // A number after its country code is a phone.
    if (number.startsWith('+') || !HOLDS_AS_MANY.test(number)) continue;
    figures.push(...figuresOfARun(text, index, index + number.length));
  }
  return figures;
}
