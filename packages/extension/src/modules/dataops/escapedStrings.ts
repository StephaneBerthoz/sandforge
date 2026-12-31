/**
 * What a payload pasted in a text writes escaped, as JSON, JavaScript and the
 * logs of an integration do: the end of a line in two characters, `\n`, a tab,
 * a quote, `\"`, a letter by its code, `\u00c9lo\u00efse`. Read letter for
 * letter, `Hello,\nRobert Kesselring` names a "nRobert" no record holds, and
 * his name stayed.
 *
 * A backslash is also what parts the folders of a path and the domain of a
 * login, `C:\temp\robert`, `ACME\nathan`: an `\n`, an `\r` or a `\t` between
 * two letters in lower case is one of these, unless the text is a payload,
 * where each backslash that is no escape is written twice.
 *
 * Pure: a text in, what it reads out.
 */

import { PiecesRead, type Piece, type Reading } from './textReading.js';

const ESCAPE = /\\(?:\\|["'/]|[nrt]|u(d[89ab][\da-f]{2})\\u(d[c-f][\da-f]{2})|u([\da-f]{4}))/gi;
const AN_ESCAPE = /\\(?:["'/\\nrt]|u[\da-f]{4})/;
const A_CODE = /\\u[\da-f]{4}/i;

/** What a string escapes and no sentence does: a quote, a letter by its code, the end of a line of Windows. */
const OF_A_PAYLOAD = /\\"|\\u[\da-f]{4}|\\r\\n|^\s*[[{][\s\S]{0,200}?"\s*:/i;

/** A path up to where one of its folders may start: `C:\`, `\\server\share\`. */
const IN_A_PATH = /(?:^|[\s"'(])(?:[a-z]:|\\\\)[^\s"']*$/i;
const PATH_REACH = 200;

const SPACES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t' };
const WRITTEN: Readonly<Record<string, string>> = {
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '"': '\\"',
  '\\': '\\\\',
};

/** What an escape reads as; undefined for one that is none there. */
function readAt(text: string, match: RegExpMatchArray, isAPayload: boolean): string | undefined {
  const { 0: escape, 1: high, 2: low, 3: code, index = 0 } = match;
  if (high && low) return String.fromCharCode(parseInt(high, 16), parseInt(low, 16));
  if (code) {
    const char = String.fromCharCode(parseInt(code, 16));
    if (/[\n\r\t]/.test(char)) return char;
    return /\p{C}/u.test(char) ? undefined : char;
  }
  const sign = escape.charAt(1);
  if (sign === '\\') return isAPayload ? sign : undefined;
  // As an entity's: a curved one ends no link.
  if (sign === "'") return '\u2019';
  if (!Object.hasOwn(SPACES, sign)) return sign;
  if (isAPayload) return SPACES[sign];
  const isBetweenLetters =
    /[\p{L}\p{N}]/u.test(text.charAt(index - 1)) && /\p{Ll}/u.test(text.charAt(index + 2));
  const before = text.slice(Math.max(0, index - PATH_REACH), index);
  return isBetweenLetters || IN_A_PATH.test(`${before}\\`) ? undefined : SPACES[sign];
}

/** What replaces a stretch, escaped where the stretch was. */
function asAString(replacement: string, stretch: string): string {
  if (!AN_ESCAPE.test(stretch)) return replacement;
  const signs = replacement.replace(/[\n\r\t"\\]/g, (sign) => WRITTEN[sign]);
  if (!A_CODE.test(stretch)) return signs;
  return signs.replace(
    /[\u0080-\uffff]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** A text with the escapes of a string read; undefined where it holds none. */
export function stringEscapesRead(text: string): Reading | undefined {
  if (!text.includes('\\')) return undefined;
  const isAPayload = OF_A_PAYLOAD.test(text);
  const pieces: Piece[] = [];
  for (const match of text.matchAll(ESCAPE)) {
    const reads = readAt(text, match, isAPayload);
    if (reads === undefined) continue;
    pieces.push({ start: match.index, end: match.index + match[0].length, reads });
  }
  return pieces.length === 0 ? undefined : new PiecesRead(text, pieces, asAString);
}
