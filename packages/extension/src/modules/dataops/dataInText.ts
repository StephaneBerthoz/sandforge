/**
 * The numbers a machine writes in a text: the values of a JSON body, the time
 * it counts in seconds or in milliseconds, an error code, the figures of a
 * drawing.
 *
 * Read as the digits of a sentence are, the body of a call kept in a
 * description no longer parsed, `{"id":+33639982499,"qty":3}`, the time of a
 * record was a social security number, `{"created":[SSN]}`, and a picture
 * drawn in a page changed its size. A value with no quotes is a number, and
 * stays one: where its key, its check digits or the record says that it is
 * someone's, another number is written in its place.
 *
 * Pure: texts in, places and texts out.
 */

import { apiNameWords } from '../../core/precheck/PIIDetector.js';
import { cardNumbersIn } from './cardNumbersInText.js';
import { namesACode } from './codeWords.js';
import { nirsWithTheirKey } from './provenNumbers.js';
import { countUpTo, matchesIn, type Change } from './textReading.js';

/** A number as JSON writes one. */
const NUMBER = String.raw`-?(?:0|[1-9]\d{0,40})(?:\.\d{1,40})?(?:[eE][+-]?\d{1,4})?`;

/** A key in quotes, then a number with none, or a list of them: `"id": 7004512345`, `"ids":[1,2]`. */
const BARE = new RegExp(
  String.raw`(["'])([^"'\n{}[\]]{1,80})\1\s{0,4}:\s{0,4}` +
    String.raw`(?:(${NUMBER})(?=\s*(?:[,}\]]|\n|$))|\[((?:\s*${NUMBER}\s*,)*\s*${NUMBER})\s*\])`,
  'gu',
);

/** A value of a JSON body that is a number with no quotes, a minus sign left out. */
export interface BareNumber {
  /** The key it stands under, the first quotation mark of which starts at `keyAt`. */
  key: string;
  keyAt: number;
  start: number;
  end: number;
}

/** Those values, in the order they stand. */
export function bareValuesIn(text: string): BareNumber[] {
  if (!/["']\s{0,4}:/.test(text)) return [];
  const found: BareNumber[] = [];
  for (const { 0: written, 2: key, 3: one, 4: several, index: keyAt } of matchesIn(text, BARE)) {
    const values = one ?? several;
    const from = keyAt + written.lastIndexOf(values);
    for (const { 0: value, index: at } of values.matchAll(/\d[\d.eE+-]*/g)) {
      found.push({ key, keyAt, start: from + at, end: from + at + value.length });
    }
  }
  return found;
}

/** Where they start and end. */
export const bareNumbersIn = (text: string): Array<[number, number]> =>
  bareValuesIn(text).map(({ start, end }) => [start, end]);

/** Whether such a value proves to be someone's by its own digits: a card's, or a social security number's by its key. */
export const provesItself = (digits: string): boolean =>
  digits.length >= 13 && (cardNumbersIn(digits).length > 0 || nirsWithTheirKey(digits).length > 0);

/** What a run writes over a number, as a value with no quotes holds it: its digits, or none for a mark in words. */
function asABareNumber(replacement: string): string {
  const digits = replacement.startsWith('[') ? '' : replacement.replace(/\D/g, '');
  return digits.replace(/^0+/, '') || '0';
}

/**
 * The changes of a text, those of a value with no quotes over the whole of it,
 * another number in its place: "[SSN]" there, or a number after its `+`, would
 * be no JSON any more.
 *
 * @param text - The one the changes are of, its spaces and hyphens written as such.
 */
export function asBareNumbers<T extends Change>(text: string, changes: T[]): T[] {
  const bare = changes.length === 0 ? [] : bareNumbersIn(text);
  if (bare.length === 0) return changes;
  return changes.map((change) => {
    const value = bare[countUpTo(bare, ([, end]) => end <= change.start)];
    if (value === undefined || value[0] >= change.end) return change;
    const [start, end] = value;
    return { ...change, start, end, replacement: asABareNumber(change.replacement) };
  });
}

/** The key a value stands after, in quotes, with an equals sign, or of several words run together. */
const KEY =
  /(?<![\p{L}\p{N}_])([\p{L}_][\p{L}\p{N}_.-]{0,60})(?:(\\?["'])\s?[:=]|(=)|\s?:)\s?\\?["']?$/u;
const RUN_TOGETHER = /_|\p{Ll}\p{Lu}/u;

/** The words of the key a text ends on, before its value: "order Id: " of `"orderId":"`; undefined after no key. */
function labelAtTheEnd(before: string): string | undefined {
  const [, name, quote, equals] = KEY.exec(before) ?? [];
  if (name === undefined) return undefined;
  if (quote === undefined && equals === undefined && !RUN_TOGETHER.test(name)) return undefined;
  return `${apiNameWords(name).join(' ')}: `;
}

/** What says that a machine counts a time: any word of a key, or the last ones before a number in a sentence. */
const TIME_IN_A_KEY =
  /time|date|stamp|created|modified|updated|changed|expir|epoch|(?<!\p{L})(?:ts|t|at|on|exp|iat|nbf|since|start(?:ed)?|end(?:ed)?|from|to|until|last|unix|m?s|fecha|heure|zeit)(?!\p{L})/iu;
const TIME_BEFORE = new RegExp(
  String.raw`(?<!\p{L})(?:time ?stamps?|epoch|unix(?: time)?|ts|millis(?:econds)?|horodatage|zeitstempel|exp|iat|nbf|since|` +
    String.raw`(?:issued|expir(?:es?|ed|y|ation|ing)|created|updated|modified|changed|started|ended|logged|refreshed|synced)` +
    String.raw`(?: (?:at|on|since|time|date))?)(?!\p{L})[^\p{L}\p{N}]{0,6}$`,
  'iu',
);

/** What says an error, or what a program ended on, and what names its code: "Code d'erreur : ", "errno ". */
const ERROR = String.raw`(?:errors?|erreurs?|fehler|errore?|erro|err)`;
const ERROR_CODE_BEFORE = new RegExp(
  String.raw`(?<!\p{L})(?:(?:${ERROR}|exit|return|status|result|reason|response)[ _-]?codes?|fehlercode|codes? (?:d['\u2019]? ?|di |de |do )?${ERROR}|` +
    String.raw`c[o\u00f3]digo de ${ERROR}|codice(?: di)? ${ERROR}|hresult|errno|sqlcode|ntstatus|\u30a8\u30e9\u30fc\u30b3\u30fc\u30c9)(?!\p{L})[^\p{L}\p{N}]{0,6}$`,
  'iu',
);
/** The same before a number under zero, where fewer words say so: "error -", "returned -", "0x80070005 (-". */
const UNDER_ZERO = new RegExp(
  String.raw`(?:(?<!\p{L})(?:${ERROR}|exit(?:ed with)?|exception|return(?:ed|s)?|failed(?: with)?|status|result|rc|hr)(?!\p{L})|` +
    String.raw`0x[\da-f]{8})[^\p{L}\p{N}]{0,6}-$`,
  'iu',
);
/** The lowest number of 32 bits, 2147483648 under zero, as an error's code is one; read with no sign, one is under twice that. */
const LOWEST = 2_147_483_648;

/** Someone called, within a word too: "R\u00fcckruf", "Contact". */
const SOMEONE_CALLED =
  /appel|joindre|joignable|[ck]onta[ck]t|compos|anruf|ruf(?!\p{Ll})|t[e\u00e9]l[e\u00e9]|phone|handy|mobil|portable|sms|whatsapp|num(?:m?er|[e\u00e9]ro)|(?<!\p{L})(?:t[e\u00e9]l|call|dial|ring|llam|fax|reach)/iu;

/** What comes after the time a line of a log starts with: the level of its message. */
const STARTS_A_LINE = /(?:^|\n)[ \t]*[[(]?$/;
const A_LEVEL =
  /^[\])]?[ \t:|,-]{1,4}[[(]?(?:TRACE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERROR|FATAL|SEVERE|CRITICAL)(?!\p{L})/u;

/** Digits in a row, none of them a sign apart. */
const IN_A_ROW = /[1-9]\d{7,}(?![.-]?\d)/uy;
/** The seconds since 1970, from 2001 to 2033, and the milli-, micro- and nanoseconds. */
const SECONDS = /^1\d{9}$/;
const MILLISECONDS = /^1\d{12}$/;
const FINER = /^1(?:\d{15}|\d{18})$/;
/** Whether the fourth and the fifth digits are a month, as a social security number's are: "1 85 05". */
const HAS_A_MONTH = /^\d{3}(?:0[1-9]|1[0-2])/;

/**
 * Where a number a machine writes in a row ends: a time it counts, an error's
 * code, a value whose key names a code; undefined where none stands.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 * @param at - A digit no other stands right before.
 * @param before - What stands before it, its last characters at least.
 */
export function machineNumberAt(text: string, at: number, before: string): number | undefined {
  IN_A_ROW.lastIndex = at;
  const digits = IN_A_ROW.exec(text)?.[0];
  if (digits === undefined) return undefined;
  const end = at + digits.length;
  const saysACode = ERROR_CODE_BEFORE.test(before.replace(/-$/, ''));
  if (saysACode && Number(digits) < LOWEST * 2) return end;
  if (UNDER_ZERO.test(before) && Number(digits) <= LOWEST) return end;
  const label = labelAtTheEnd(before.replace(/-$/, ''));
  const saysATime = TIME_BEFORE.test(before) || (label !== undefined && TIME_IN_A_KEY.test(label));
  // Ten digits that start with 1 are a mobile of Germany as often.
  if (SECONDS.test(digits)) {
    const isInALog = STARTS_A_LINE.test(before) && A_LEVEL.test(text.slice(end, end + 24));
    return (saysATime || isInALog) && !SOMEONE_CALLED.test(before) ? end : undefined;
  }
  if (MILLISECONDS.test(digits) && (saysATime || !HAS_A_MONTH.test(digits))) return end;
  if (FINER.test(digits) && (saysATime || digits.endsWith('000'))) return end;
  return label !== undefined && namesACode(label) && !provesItself(digits) ? end : undefined;
}

/** The attributes of a drawing, and those that say where a thing stands in a page or how large it is. */
const A_DRAWING =
  /^(?:viewbox|d|points|transform|(?:gradient|pattern)transform|[xyr]|[xy][12]|[cdfr][xyr]|width|height|coords|offset|values|key(?:times|splines|points)|from|to|by|begin|dur|path|stroke-[a-z]+|rotate|refx|refy)$/i;
/** What such an attribute holds: figures, the letters of a path and the names of a transformation. */
const FIGURES =
  /^(?:[\s\d.,;:+%-]|[mlhvcsqtaz](?![a-z])|e(?=[+-]?\d)|px|(?:matrix|translate|scale|rotate|skew[xy])\(|\))*$/i;

/** Whether the value of an attribute draws something, "0 0 1200 1200" of `viewBox`: no number of it is anyone's. */
export const isOfADrawing = (attribute: string, value: string): boolean =>
  A_DRAWING.test(attribute) && FIGURES.test(value);
