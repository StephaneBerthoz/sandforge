/**
 * The coordinates of a place in a text, where a comma or a letter is what says
 * them: "48,8566140 2,3522219", as most of Europe writes a fraction, and
 * "48 51 24.012 N", in degrees, minutes and seconds. Those with a decimal point
 * are read as any number with one is (`amountsInText.ts`).
 *
 * Pure: a text in, where its coordinates stand out.
 */

import { matchesIn } from './textReading.js';

/** A fraction after its comma, of fewer digits than a phone's ten: "1,0612345678" is two cells. */
const ONE = String.raw`-?\d{1,3},\d{2,9}`;
/** Two of them side by side, or more. */
const SIDE_BY_SIDE = new RegExp(
  String.raw`(?<![\d.,])${ONE}(?:[ ;/]{1,3}${ONE}){1,8}(?![\d,.]\d|\d)`,
  'gu',
);

/** One alone, after the word that says it: "Latitude 48,8566140123". */
const AFTER_ITS_WORD =
  /(?<!\p{L})(?:lat(?:itude|itud)?|lng|lon|long(?:itude|itud)?|breite(?:ngrad)?|l(?:\u00e4|ae)nge(?:ngrad)?|latitudine|longitudine|gps|coord\p{L}*|\u7def\u5ea6|\u7d4c\u5ea6)(?!\p{L})[\s:=("']{0,4}-?\d{1,3},\d{2,18}(?![\d,.]\d|\d)/giu;

/** Degrees, minutes and seconds, then the point of the compass: "48 51 24.012 N", "2 21 08.123 E". */
const IN_DEGREES =
  /(?<![\p{L}\p{N}.,-]|\d )\d{1,3} [0-5]?\d [0-5]?\d(?:[.,]\d{1,6})? ?[NSEWO](?![\p{L}\p{N}])/gu;

/** Where the coordinates of a text start and end (see the module's comment), in no order. */
export function coordinatesIn(text: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  const patterns = [...(text.includes(',') ? [SIDE_BY_SIDE, AFTER_ITS_WORD] : []), IN_DEGREES];
  for (const pattern of patterns) {
    for (const { 0: written, index } of matchesIn(text, pattern)) {
      found.push([index + written.search(/\d/), index + written.length]);
    }
  }
  return found;
}
