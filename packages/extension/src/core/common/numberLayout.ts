/**
 * The layout a made-up phone number is written in: that of the number it
 * replaces, there where it stands. One number of the source is one made-up
 * number of a run, and a field and a text seldom write it alike:
 * `01 98 76 54 32`, `0198765432`, `+33 1 98 76 54 32`.
 *
 * Pure: a number read and one made up in, one written out.
 */

import { digitsOf } from './contactPointLists.js';
import { inTheRangeOfFiction, isNumberOfNoOne } from './numbersOfNoOne.js';

/** A value made of a number alone: digits, a `+`, and the separators a number is written with. */
const NUMBER_ONLY = /^[\d\s.()/+-]+$/;

/**
 * Whether a number is already one of the range kept for fiction, written with
 * its country code — `+33`, `0033`, with `(0)` or not — or in the national
 * form.
 */
export function isFictionalNumber(value: string): boolean {
  return /^(?:(?:00)?330?|0)63998\d{4}$/.test(digitsOf(value));
}

/**
 * The fictional number `drawn` (`+3363998XXXX`) written in the layout of
 * `value`, the number it replaces: every digit of `value` replaced in turn,
 * every other character left where it is. The digits are those of a form of
 * the fiction as long as `value`'s — national (`0` and nine digits), with the
 * country code (`33`), with `(0)` after it (`330`), or after `00` — of the
 * forms a number starting with `+` can be when it does. The country code goes
 * without a `+` or a `00` only over a number that has it so: "0171/3920012"
 * became "3363/9981234", which reads as no number kept for fiction. Null when
 * no form is that long, or when `value` holds more than a number.
 */
export function inLayoutOf(value: string, drawn: string): string | null {
  if (!NUMBER_ONLY.test(value)) return null;
  const subscriber = drawn.slice(3);
  const digits = value.replace(/\D/g, '');
  const forms = /^[\s(]*\+/.test(value)
    ? [`33${subscriber}`, `330${subscriber}`]
    : [
        `0${subscriber}`,
        ...(digits.startsWith('33') ? [`33${subscriber}`, `330${subscriber}`] : []),
        `0033${subscriber}`,
        `00330${subscriber}`,
      ];
  const form = forms.find((candidate) => candidate.length === digits.length);
  if (form === undefined) return null;
  let next = 0;
  return value.replace(/\d/g, () => form[next++]);
}

/** How the fourteen digits of a number nobody has are parted: its country code, then by three. */
const PARTS_OF_NO_ONES = [2, 3, 3, 3, 3];

/** What parts the digits of a number, as it is written: a space, a dot, a dash or a slash. */
const PARTED_BY = /\d\)?([ .\-/])\(?\d/;

/** A number nobody has, `+34…`, parted by the sign that parts `value`; in one run where none does. */
function partedAs(value: string, digits: string): string {
  const sign = PARTED_BY.exec(value)?.[1];
  if (sign === undefined) return `+${digits}`;
  let at = 0;
  return `+${PARTS_OF_NO_ONES.map((size) => digits.slice(at, (at += size))).join(sign)}`;
}

/** An extension after a number, "x12", "ext. 12", "poste 12". */
const EXTENSION = /\s*(?:x|ext\.?|extension|poste)\s*\d{1,6}\s*$/iu;

/** A number without its extension, which is no part of it. */
export const withoutExtension = (written: string): string => written.replace(EXTENSION, '');

/** The hyphens and the dashes a word processor writes for one. */
const HYPHENS = /[\u2010-\u2015\u2212]/g;

/** Whether a number made up reads as one of the range, its `0` or its country code left out, as a field of numbers holds it. */
const OF_THE_RANGE = /^(?:(?:00)?330?|0)?63998(\d{4})$/;

/** Whether one reads as a number nobody has, its `+` left out, as a field of numbers holds it. */
const OF_NO_ONE = /^(?:00)?(343\d{11})$/;

/**
 * The number a run made up, written where a text holds the one it replaces: in
 * the layout found there. Any other value a run writes in a phone field, a
 * mask, a token, is written as it is.
 *
 * @param found - The number as the text writes it.
 * @param made - What the run writes in place of it, in whatever layout.
 * @param room - The characters the text may still take; absent, no bound.
 */
export function writtenAs(found: string, made: string, room = Infinity): string {
  const value = withoutExtension(found).replace(HYPHENS, '-').trim();
  const digits = /^[\d\s.()/+-]+$/.test(made) ? digitsOf(made) : '';
  const fits = (number: string): boolean => number.length <= value.length + room;
  const inTheRange = (last: string): string => {
    const drawn = `+3363998${last}`;
    return inLayoutOf(value, drawn) ?? (fits(drawn) ? drawn : `063998${last}`);
  };
  const [, last] = OF_THE_RANGE.exec(digits) ?? [];
  if (last !== undefined) return inTheRange(last);
  const [, nobodys] = OF_NO_ONE.exec(digits) ?? [];
  if (nobodys === undefined) return made;
  const forms = [partedAs(value, nobodys), `+${nobodys}`];
  return forms.find(fits) ?? inTheRange(inTheRangeOfFiction(nobodys).slice(-4));
}

/** Whether a number reaches nobody: one of the range kept for fiction, or one no country gives (`numbersOfNoOne.ts`). */
export function reachesNobody(value: string): boolean {
  return isFictionalNumber(value) || isNumberOfNoOne(value);
}
