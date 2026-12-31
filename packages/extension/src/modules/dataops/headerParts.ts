/**
 * A parameter an email's header writes in several parts (RFC 2231), a long
 * file name among them: `filename*0*=UTF-8''Robert; filename*1*=%20Kesselring.pdf`,
 * `name*0="Robert Kes"; name*1="selring.pdf"`. The parts are one value, which
 * its reader joins, and the name one of them starts goes on in the next.
 *
 * What is changed over two of them is written in the first, and the next one
 * keeps the rest: no part is missing from the count.
 *
 * Pure: a text in, what it reads out.
 */

import { PiecesRead, type Piece, type Reading } from './textReading.js';

/** All the parts of one parameter, one after another, each in quotes or not. */
const PARTS =
  /([\w-]+)\*0\*?=(?:"[^"\r\n]*"|[^"; \t\r\n]*)(?:;\s*\1\*\d{1,3}\*?=(?:"[^"\r\n]*"|[^"; \t\r\n]*))+/gi;

/** What stands between two of them, the quotes that close one and open the other among it. */
const BETWEEN = /"?;\s*[\w-]+\*\d{1,3}\*?="?/g;

/** A text with the parts of each of its parameters read as one; undefined where it holds none. */
export function headerPartsRead(text: string): Reading | undefined {
  if (!text.includes('*0')) return undefined;
  const pieces = Array.from(text.matchAll(PARTS)).flatMap(({ 0: parts, index }) =>
    Array.from(parts.matchAll(BETWEEN), ({ 0: sign, index: at }): Piece => ({
      start: index + at,
      end: index + at + sign.length,
      reads: '',
    })),
  );
  if (pieces.length === 0) return undefined;
  return new PiecesRead(
    text,
    pieces,
    (replacement, stretch) => replacement + (stretch.match(BETWEEN) ?? []).join(''),
  );
}
