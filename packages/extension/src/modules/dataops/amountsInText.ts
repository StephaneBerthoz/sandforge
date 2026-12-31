/**
 * Where an amount, a quantity or a number with a decimal point ends in a text:
 * "250000.00 EUR", "EUR 45000-55000", "12 345 678 US dollars", "10 000 000",
 * "1073741824 bytes".
 *
 * Eight digits with a dot, a space or a dash among them have the shape of a
 * phone, and ten in a row its digits. An amount was told apart by the dots or
 * the spaces of its thousands beside a currency alone, and one without them,
 * "Total: 250000.00 EUR", was written over. A number is an amount, or a
 * measure:
 * - with one dot in it, and no zero but the one before that dot: "250000.00",
 *   "8.34615917". Past the first groups of a phone it is one more of them,
 *   "0171 123.4567", "212 555.0123";
 * - in thousands, with its cents or round to a thousand, "12 500 000,50",
 *   "10 000 000": in others, "612 345 678", it is a phone as often;
 * - any that a currency stands beside, a sign that counts, "%", or the name of
 *   what is counted, "rows", "octets"; and the two ends of a span of them.
 *
 * Pure: a text and a place in, where the amount that stands there ends.
 */

import { passesLuhn } from '../../core/precheck/paymentIdentifiers.js';
import { besideItsCurrency } from './textRedaction.js';
import { matchesIn } from './textReading.js';

/** The codes of a currency, or of a tax, that are no word another way: "TRY AGAIN" is one. */
const CURRENCY_CODES = String.raw`TRY(?!\s\p{Lu})|TL|RON|D[Hh][Ss]?|dhs?|F\.? ?CFA|HT|TTC|S?Fr\.|k\u20ac|\u20acuros?`;

/** The names a currency has beside its sign, its code and its name in English, in any case. */
const CURRENCY_NAMES =
  String.raw`[a-z]{1,2}?\p{Sc}(?:\s?us)?|us dollars?|dollars? us|francs (?:cfa|suisses)|liras?|lei|reais|` +
  String.raw`z\u0142otych|z\u0142ote|korun|kronor|kroner|forint|livres|libras|cents|centimes|` +
  String.raw`mio\.?|mrd\.?|millions?|milliards?|millionen|milliarden|millones|milh\u00f5es|bilh\u00f5es|billions?|` +
  String.raw`[\u4e07\u5104\u5146]?(?:\u5186|\u5143|\u30c9\u30eb|\u30e6\u30fc\u30ed|\u30dd\u30f3\u30c9)|\uc6d0`;

/** What is counted, in the languages texts are written in: in the plural, "612 345 678, line 2" being a phone's. */
const COUNTED_THINGS =
  'bytes|octets|bits|[kmgt]i?[bo]|ms|km|kg|kwh|m2|m\u00b2|m3|m\u00b3|' +
  'rows|records|lines|entries|users|people|persons|inhabitants|visitors|visits|views|hits|clicks|tokens|' +
  'requests|files|items|units|pieces|pcs|seconds|milliseconds|tons|tonnes|liters|litres|' +
  'lignes|enregistrements|unit\u00e9s|pi\u00e8ces|habitants|personnes|utilisateurs|visiteurs|visites|vues|clics|' +
  'requ\u00eates|fichiers|exemplaires|articles|secondes|millisecondes|' +
  'zeilen|datens\u00e4tze|st\u00fcck|stueck|stk|einheiten|einwohner|personen|nutzer|besucher|aufrufe|dateien|sekunden|tonnen|liter|' +
  'filas|registros|unidades|piezas|habitantes|personas|usuarios|visitas|archivos|segundos|toneladas|litros|' +
  'linhas|registos|pe\u00e7as|pessoas|usu\u00e1rios|utilizadores|arquivos|ficheiros|' +
  'righe|unit\u00e0|pezzi|abitanti|persone|utenti|stuks|' +
  '\u4ef6|\u500b|\u884c|\u4eba|\u540d|\u679a|\u53f0|\u56de|\u672c|\u30d0\u30a4\u30c8';

/** What says, just after a number, that it is an amount: none another number follows, as "612 345 678 EUR 50" is. */
const IS_AN_AMOUNT = [
  new RegExp(String.raw`^\s?(?:${CURRENCY_CODES})(?![\p{L}\p{N}]|\s*\d)`, 'u'),
  new RegExp(String.raw`^\s?(?:${CURRENCY_NAMES})(?![\p{L}\p{N}]|\s*\d)`, 'iu'),
];

/** The same, that it counts or measures. */
const IS_A_MEASURE = new RegExp(
  String.raw`^\s?(?:%|\u2030|&percnt;|(?:pour cent|per ?cent|prozent|por ?ciento|por cento|${COUNTED_THINGS})(?![\p{L}\p{N}]))`,
  'iu',
);

/** A currency before a number, between the two what a label has: "US$ ", "F CFA ", "Total (EUR): ", "Montant en EUR = ". */
const CURRENCY_AHEAD = new RegExp(
  String.raw`(?:(?<!\d\s?)\p{Sc}|(?<![\p{L}\p{N}]|\d\s)(?:EUR|USD|GBP|CHF|CAD|AUD|JPY|CNY|INR|BRL|MXN|SEK|NOK|DKK|PLN|CZK|XOF|XAF|MAD|` +
    String.raw`[Ee]uros?|US [Dd]ollars?|[Dd]ollars?|F\.? ?CFA|D[Hh][Ss]?|SFr\.))\s?(?:[)\]]\s?)?[:=]?\s?[-\u2212]?$`,
  'u',
);

/** How far around a number its currency, or what it counts, is looked for. */
const REACH = 24;

const DECIMAL = /(?:0|[1-9]\d{0,14})\.\d{1,18}(?![.\d])/uy;
const IN_SPACES = /[1-9]\d{0,2}(?: \d{3}){1,6}(?!\d)/uy;
const IN_DOTS = /[1-9]\d{0,2}(?:\.\d{3}){2,6}(?!\.?\d)/uy;
const WHOLE = /[1-9]\d*(?!\.?\d)/uy;

/** The cents of an amount in thousands: with a point after spaces alone, "12.500.00" is none. */
const CENTS_AFTER_DOTS = /^,\d{1,2}(?!\d)/;
const CENTS_AFTER_SPACES = /^(?:,\d{1,2}|\.\d{1,3})(?!\d)/;

/** Round to a thousand, as no phone ends: "10 000 000", "250 000 000", and not "612 345 000". */
const ROUND =
  /^(?:\d{1,2}(?:([ .])\d{3})+(?<=000)|\d{3}(?:([ .])\d{3}){2,}(?<=000[ .]000)|\d{5,}0{5})$/;

/** A Spanish or a Portuguese phone's groups, first in a line or in a cell: digits after a comma are the next cell's there. */
const A_PHONES_GROUPS = /^[5-9]\d{2} \d{3} \d{3}$/;
const STARTS_A_CELL = /(?:^|[\n,;|\t])\s?["']?$/;

/** What parts the two ends of a span: "45000-55000", "10 000 000 \u00e0 12 345 678 EUR". */
const TO_ANOTHER =
  /\s?(?:-|\u2013|\u2014|\u00e0|et|to|and|bis|und|y|a|e|at\u00e9|al)\s?(?=[1-9])/iuy;
/** The least digits of the other end: "612 345 678 and 50 EUR" is a phone and an amount. */
const OTHER_END_LEAST = 5;

/** Digits alone after a number, up to the end of its run: the last groups of a phone. */
const DIGITS_ALONE = /^(?: \d+)+(?![.-]?\d)/;

/** The digits a phone has, its country code with them. */
const PHONE_LEAST = 8;
const PHONE_MOST = 13;
/** The longest number of a card's length that a currency beside it makes an amount. */
const AMOUNT_LONGEST = 14;

/** What of a run of digits stands before a place of it. */
export interface GroupsBefore {
  /** Whether a phone may have begun there: a group that starts with a zero or a bracket, its digits not all there yet. */
  isInAPhone: boolean;
  /** The group just before that place, where nothing says what it is. */
  previous: string;
}

/** The digits a stretch of a text holds. */
const digitsOf = (written: string): string => written.replace(/\D/g, '');

const endOf = (pattern: RegExp, text: string, at: number): number | undefined => {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : undefined;
};

/** Whether a number with one dot is but the next groups of a phone: "212 555.0123", "49 171.1234567", "1.212 555 0123". */
function isOfAPhone(
  text: string,
  at: number,
  end: number,
  { isInAPhone, previous }: GroupsBefore,
): boolean {
  const written = text.slice(at, end);
  const whole = written.indexOf('.');
  if (isInAPhone) return whole <= 3;
  if (/^\d{1,3}$/.test(previous) && whole === 3 && written.length > 6) return true;
  const digits = written.length - 1;
  if (digits >= PHONE_LEAST) return false;
  const rest = DIGITS_ALONE.exec(text.slice(end, end + REACH))?.[0];
  if (rest === undefined) return false;
  const last = end + rest.length;
  if (isCounted('', text.slice(last, last + REACH))) return false;
  const all = digits + digitsOf(rest).length;
  return all >= PHONE_LEAST && all <= PHONE_MOST;
}

/** Whether what is written around a number says that it is an amount, or counts. */
const isCounted = (before: string, after: string): boolean =>
  besideItsCurrency(before, after) ||
  CURRENCY_AHEAD.test(before) ||
  IS_A_MEASURE.test(after) ||
  IS_AN_AMOUNT.some((said) => said.test(after));

/** The end of a number that stands at a place, in thousands or whole. */
const endOfANumber = (text: string, at: number): number | undefined =>
  endOf(IN_SPACES, text, at) ?? endOf(IN_DOTS, text, at) ?? endOf(WHOLE, text, at);

/** Whether an amount's thousands say one by themselves: with cents, or round. */
function saysItself(text: string, at: number, end: number, before: string): boolean {
  const written = text.slice(at, end);
  if (ROUND.test(written)) return true;
  const isInDots = written.includes('.');
  if (!isInDots && !written.includes(' ')) return false;
  const cents = isInDots ? CENTS_AFTER_DOTS : CENTS_AFTER_SPACES;
  if (!cents.test(text.slice(end, end + REACH))) return false;
  return !(A_PHONES_GROUPS.test(written) && text.charAt(end) === ',' && STARTS_A_CELL.test(before));
}

/** Whether digits in a row may be a card's: a currency beside those makes no amount of them. */
function mayBeACard(written: string): boolean {
  const digits = digitsOf(written);
  if (digits.length < 13 || /[ .]/.test(written)) return false;
  return digits.length > AMOUNT_LONGEST || (passesLuhn(digits) && !digits.endsWith('00'));
}

/**
 * Where the amount, the quantity or the decimal number that stands at `at`
 * ends, that of the span it starts with it; undefined where none does.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 * @param at - A digit no other stands right before.
 * @param before - What stands before it, its last characters at least.
 */
export function amountAt(
  text: string,
  at: number,
  before: string,
  groups: GroupsBefore,
): number | undefined {
  const decimal = endOf(DECIMAL, text, at);
  if (decimal !== undefined) return isOfAPhone(text, at, decimal, groups) ? undefined : decimal;
  if (groups.isInAPhone) return undefined;
  const end = endOfANumber(text, at);
  if (end === undefined) return undefined;
  const written = text.slice(at, end);
  // The last groups of a number read from its first, which is none.
  if (/^\d{1,3}$/.test(groups.previous) && /^\d{1,3}(?!\d)/.test(written)) return undefined;
  if (saysItself(text, at, end, before)) return end;
  if (mayBeACard(written)) return undefined;
  const isBeside = isCounted(before, text.slice(end, end + REACH));
  // The other end of a span, a currency before the first or after the last: "EUR 45000-55000".
  const next = endOf(TO_ANOTHER, text, end);
  const last = next === undefined ? undefined : endOfANumber(text, next);
  if (next !== undefined && last !== undefined) {
    const other = text.slice(next, last);
    const past = text.slice(last, last + REACH);
    const isASpan = digitsOf(other).length >= OTHER_END_LEAST && !mayBeACard(other);
    if (isASpan && (isBeside || isCounted('', past))) return text.charAt(end) === '-' ? last : end;
  }
  return isBeside ? end : undefined;
}

/** A fraction after a comma, as most of Europe writes one: "0,12345678901". */
const FRACTION = /(?<![\d.,])(\d{1,3}),(\d{8,18})(?![\d.,]|[ -]\d)/gu;
/** The least digits of one a whole number stands before: "1,0612345678" is two cells. */
const FRACTION_LEAST = 12;
/** A phone's ten digits, in the cell after a zero. */
const A_PHONES_DIGITS = /^0[1-9]\d{8}$/;

/** The fractions a comma parts from their whole number, start and end of their digits, in order. */
export function fractionsIn(text: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (const { 0: written, 1: whole, 2: fraction, index } of matchesIn(text, FRACTION)) {
    if (fraction.length < FRACTION_LEAST && whole !== '0') continue;
    if (A_PHONES_DIGITS.test(fraction)) continue;
    if (fraction.length >= 13 && passesLuhn(fraction)) continue;
    const end = index + written.length;
    found.push([end - fraction.length, end]);
  }
  return found;
}
