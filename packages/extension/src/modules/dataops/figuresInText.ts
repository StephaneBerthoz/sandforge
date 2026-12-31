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

import { amountAt, fractionsIn } from './amountsInText.js';
import { NUMBER_IN_TEXT } from './cardNumbersInText.js';
import { coordinatesIn } from './coordinatesInText.js';
import { bareNumbersIn, machineNumberAt, provesItself } from './dataInText.js';
import { dateAt, endOfFirst } from './datesInText.js';
import { machineIdsIn } from './machineIdsInText.js';
import { versionAt } from './versionsInText.js';

/** Where a figure starts and ends in the text. */
export type Figure = readonly [start: number, end: number];

/** The digits from which a number is read as someone's. */
const LEAST_DIGITS = 8;
const HOLDS_AS_MANY = new RegExp(String.raw`\d(?:\D*\d){${LEAST_DIGITS - 1}}`);

/** A reference that starts with its year: "2026-000123", "INV-2026-000123-01". */
const REFERENCE = /20[0-4]\d-\d{5,7}(?:-\d{1,3})?(?![.-]?\d)/uy;

/** What parts two figures of one run. */
const SIGN = /[ .-]/;

/** A group a phone starts with, and the digits from which it is whole. */
const STARTS_A_PHONE = /^(?:0\d|\()/;
const WHOLE_PHONE = 10;

/** How far before a number what says it is one is read. */
const BEFORE_REACH = 40;

/** The figures of one run of digits and signs, first to last. */
function figuresOfARun(
  text: string,
  start: number,
  end: number,
  before: (at: number) => string,
): Figure[] {
  const figures: Figure[] = [];
  let at = start;
  let isFirst = true;
  let isAfterADay = false;
  let previous = '';
  /** The digits of a phone that may have begun, not whole yet. */
  let ofAPhone = 0;
  while (at < end) {
    // "0151 20861212": digits run together past the first groups of a phone are no day.
    const isOfAPhone = ofAPhone > 0 && /^\d{8}(?!\d)/.test(text.slice(at, at + 9));
    const day: number | undefined = isOfAPhone
      ? undefined
      : dateAt(text, at, { isFirst, isAfterADay });
    const last =
      day ??
      (isFirst ? endOfFirst([REFERENCE], text, at) : undefined) ??
      amountAt(text, at, before(at), { isInAPhone: ofAPhone > 0, previous }) ??
      (isFirst
        ? (versionAt(text, at, before(at)) ?? machineNumberAt(text, at, before(at)))
        : undefined);
    if (last !== undefined) {
      figures.push([at, last]);
      at = SIGN.test(text.charAt(last)) ? last + 1 : last;
      isAfterADay = day !== undefined;
      isFirst = true;
      previous = '';
      ofAPhone = 0;
      if (!/\d/.test(text.charAt(at))) break;
      continue;
    }
    const space = text.indexOf(' ', at);
    if (space === -1 || space >= end) break;
    previous = text.slice(at, space);
    if (ofAPhone > 0 || STARTS_A_PHONE.test(previous)) {
      ofAPhone += previous.replace(/\D/g, '').length;
      if (ofAPhone >= WHOLE_PHONE) ofAPhone = 0;
    }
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
 * @param before - What stands before it: the label, or the cell, that says
 *   what a number it starts with is.
 */
export function figuresIn(text: string, before: () => string = () => ''): Figure[] {
  if (!HOLDS_AS_MANY.test(text)) return [];
  let ahead: string | undefined;
  const beforeIt = (at: number): string =>
    at >= BEFORE_REACH
      ? text.slice(at - BEFORE_REACH, at)
      : ((ahead ??= before()) + text.slice(0, at)).slice(-BEFORE_REACH);
  const bare = bareNumbersIn(text).filter(
    ([start, end]) => !provesItself(text.slice(start, end).replace(/\D/g, '')),
  );
  const figures: Figure[] = [
    ...machineIdsIn(text),
    ...fractionsIn(text),
    ...coordinatesIn(text),
    ...bare,
  ];
  for (const { 0: number, index } of text.matchAll(NUMBER_IN_TEXT)) {
    // A number after its country code is a phone.
    if (number.startsWith('+') || !HOLDS_AS_MANY.test(number)) continue;
    figures.push(...figuresOfARun(text, index, index + number.length, beforeIt));
  }
  return noneOverAnother(figures);
}

/** Those that start first and are the longest, in order, none over another. */
function noneOverAnother(figures: Figure[]): Figure[] {
  let at = 0;
  return figures
    .sort((a, b) => a[0] - b[0] || b[1] - a[1])
    .filter(([start, end]) => {
      if (start < at) return false;
      at = end;
      return true;
    });
}
