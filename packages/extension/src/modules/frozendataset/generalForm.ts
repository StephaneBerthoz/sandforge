/**
 * What the control holds a generalized value to: the part of the original a
 * rule lets the dataset say, read on the value itself. Asked of the rule's own
 * code instead, the control agreed with whatever that code wrote.
 */

import type { PseudonymGenerator } from './DeterministicPseudonymizer.js';

/** The generators that keep what is general of a value and drop the rest. */
export type GeneralizingGenerator =
  | 'postalCodeGeneralize'
  | 'dateMonthStart'
  | 'geoRound1'
  | 'kmRound10';

/** Per generator, whether `written` says no more of `original` than the rule lets it. */
const HELD: Record<GeneralizingGenerator, (original: unknown, written: unknown) => boolean> = {
  postalCodeGeneralize: (original, written) =>
    typeof written === 'string' && holdsTwoCharacters(String(original).trim(), written),
  dateMonthStart: (original, written) =>
    typeof written === 'string' && holdsTheMonth(String(original), written),
  geoRound1: (original, written) => isRounded(original, written, 0.1),
  kmRound10: (original, written) => isRounded(original, written, 10),
};

/** Whether `generator` writes a general form of the value, not another value. */
export function isGeneralizing(generator: PseudonymGenerator): generator is GeneralizingGenerator {
  return Object.prototype.hasOwnProperty.call(HELD, generator);
}

/**
 * Whether `written` is a general form of `original` under `generator`: the
 * first two characters of a postal code, the month of a date, a number to the
 * nearest tenth or ten. A value already general is its own: a birthdate on the
 * 1st is written as it was, and says no more than the rule lets it. An empty
 * value says nothing. False for a generator that does not generalize.
 */
export function isGeneralFormOf(
  generator: PseudonymGenerator,
  original: unknown,
  written: unknown,
): boolean {
  if (!isGeneralizing(generator)) return false;
  if (original === null || original === undefined) return false;
  return written === '' || HELD[generator](original, written);
}

/** Its first two characters kept, every letter after them an X and every digit a 0. */
function holdsTwoCharacters(original: string, written: string): boolean {
  if (written.slice(0, 2) !== original.slice(0, 2)) return false;
  const was = [...original.slice(2)];
  const is = [...written.slice(2)];
  return (
    is.length === was.length &&
    is.every((char, at) => {
      if (/\p{L}/u.test(was[at])) return char === 'X';
      if (/\p{N}/u.test(was[at])) return char === '0';
      return char === was[at];
    })
  );
}

/** The 1st of the original's month: at midnight in UTC for a datetime, no time for a date. */
function holdsTheMonth(original: string, written: string): boolean {
  const read = /^(\d{4}-\d{2})-\d{2}(T.*)?$/.exec(original.trim());
  if (!read) return false;
  return written === `${read[1]}-01${read[2] === undefined ? '' : 'T00:00:00.000Z'}`;
}

/** A multiple of `step`, at most half of one away from the original, a text staying text. */
function isRounded(original: unknown, written: unknown, step: number): boolean {
  if (typeof written !== typeof original || String(written).trim() === '') return false;
  const was = Number(original);
  const is = Number(written);
  if (!Number.isFinite(was) || !Number.isFinite(is)) return false;
  const steps = is / step;
  return (
    Math.abs(steps - Math.round(steps)) < 1e-6 &&
    Math.abs(is - was) <= step / 2 + 1e-9 * Math.max(1, Math.abs(was))
  );
}
