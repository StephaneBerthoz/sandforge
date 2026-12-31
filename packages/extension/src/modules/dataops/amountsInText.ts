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
 * What says so is a word of a sentence as often: "2125550147 to confirm",
 * "2125550147 Ms Kessler", "caller 2125550147 requests a callback" each kept a
 * phone in clear, "to" read as terabytes and "Ms" as milliseconds. A unit is
 * read as it is written alone, "To", "ms", and where no word follows. After
 * what may be dialled as it stands, ten digits in a row or "612 345 678", so is
 * all that is no currency's own sign or code.
 *
 * Pure: a text and a place in, where the amount that stands there ends.
 */

import { passesLuhn } from '../../core/precheck/paymentIdentifiers.js';
import { provesItself } from './dataInText.js';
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
  'rows|records|lines|entries|users|people|persons|inhabitants|visitors|visits|views|hits|clicks|tokens|' +
  'requests|files|items|units|pieces|pcs|seconds|milliseconds|tons|tonnes|liters|litres|' +
  'lignes|enregistrements|unit\u00e9s|pi\u00e8ces|habitants|personnes|utilisateurs|visiteurs|visites|vues|clics|' +
  'requ\u00eates|fichiers|exemplaires|articles|secondes|millisecondes|' +
  'zeilen|datens\u00e4tze|st\u00fcck|stueck|stk|einheiten|einwohner|personen|nutzer|besucher|aufrufe|dateien|sekunden|tonnen|liter|' +
  'filas|registros|unidades|piezas|habitantes|personas|usuarios|visitas|archivos|segundos|toneladas|litros|' +
  'linhas|registos|pe\u00e7as|pessoas|usu\u00e1rios|utilizadores|arquivos|ficheiros|' +
  'righe|unit\u00e0|pezzi|abitanti|persone|utenti|stuks|' +
  '\u4ef6|\u500b|\u884c|\u4eba|\u540d|\u679a|\u53f0|\u56de|\u672c|\u30d0\u30a4\u30c8';

/** What counts or measures and says nothing else. */
const SURE_MEASURES =
  '%|\u2030|&percnt;|(?:pour cent|per ?cent|prozent|por ?ciento|por cento|bytes|octets)';

/** A unit as it is written: "to", "go", "Ms" and "KO" are words. */
const UNITS = 'bits?|[KMGT]i?B|[kmgt]b|[KMGT]i?o|ms|k[mg]|k[Ww]h|m[23\u00b2\u00b3]';

/** Those of a number so long: a billion of the larger ones is no size, and "Mo", "Go" and "GB" follow a phone. */
const UNITS_OF_BILLIONS = 'bits?|Ki?B|kb|Ki?o|ms|k[mg]|k[Ww]h|m[23\u00b2\u00b3]';

/** Where no word follows, nor a number: a sentence ends there, a line, a cell, or a share of what is counted does. */
const NO_WORD_AFTER = String.raw`(?=\s*(?:$|[\n.,;!?()\]"'<|/]|(?:per|par|pro|por)(?!\p{L})))`;

const ENDS = String.raw`(?![\p{L}\p{N}])`;

/** What says, just after a number, that it is an amount: none another number follows, as "612 345 678 EUR 50" is. */
const IS_AN_AMOUNT = [
  new RegExp(String.raw`^\s?(?:${CURRENCY_CODES})(?![\p{L}\p{N}]|\s*\d)`, 'u'),
  new RegExp(String.raw`^\s?(?:${CURRENCY_NAMES})(?![\p{L}\p{N}]|\s*\d)`, 'iu'),
];

/** The same, that it counts or measures. */
const IS_A_MEASURE = [
  new RegExp(String.raw`^\s?(?:${SURE_MEASURES}|${COUNTED_THINGS})${ENDS}`, 'iu'),
  new RegExp(String.raw`^\s?(?:${UNITS})${ENDS}${NO_WORD_AFTER}`, 'u'),
];

/** The codes that are the name of nothing else: "PHP", "CAD" and "INR" are. */
const SURE_CODES =
  'EUR|USD|GBP|CHF|AUD|NZD|JPY|CNY|RMB|BRL|MXN|ZAR|SEK|NOK|DKK|PLN|CZK|HUF|BGN|RUB|UAH|AED|QAR|KWD|EGP|TND|DZD|' +
  String.raw`XOF|XAF|F?CFA|F\.? ?CFA|SGD|HKD|TWD|KRW|THB|IDR|MYR|VND|CLP`;

/** What makes an amount, or a count, of what may be dialled as it stands. */
const AFTER_A_PHONE = [
  new RegExp(
    String.raw`^\s?(?:[A-Za-z]{0,2}\p{Sc}(?:\s?(?:US|us))?|${SURE_CODES}|US [Dd]ollars?|[Dd]ollars? US|` +
      String.raw`[Ff]rancs (?:CFA|suisses)|z\u0142otych|(?:euros?|dollars?|Euros?|Dollars?)(?!\s\p{Lu})|` +
      String.raw`[\u4e07\u5104\u5146]?(?:\u5186|\u5143|\u30c9\u30eb|\u30e6\u30fc\u30ed)|\uc6d0)(?![\p{L}\p{N}]|\s*\d)`,
    'u',
  ),
  new RegExp(String.raw`^\s?(?:${SURE_MEASURES})${ENDS}`, 'iu'),
  new RegExp(
    String.raw`^\s?(?:${UNITS_OF_BILLIONS}|CAD|INR|ILS|MAD|PHP|COP|ARS|SAR|RON|ISK|TRY)${ENDS}${NO_WORD_AFTER}`,
    'u',
  ),
  new RegExp(String.raw`^\s?(?:${COUNTED_THINGS})${ENDS}${NO_WORD_AFTER}`, 'iu'),
];

/** What a label has between a currency and its number: "Total (EUR): ", "Montant en EUR = ". */
const TO_ITS_NUMBER = String.raw`\s?(?:[)\]]\s?)?[:=]?\s?[-\u2212]?$`;

/** A currency before a number: "US$ ", "F CFA ". */
const CURRENCY_AHEAD = new RegExp(
  String.raw`(?:(?<!\d\s?)\p{Sc}|(?<![\p{L}\p{N}]|\d\s)(?:EUR|USD|GBP|CHF|CAD|AUD|JPY|CNY|INR|BRL|MXN|SEK|NOK|DKK|PLN|CZK|XOF|XAF|MAD|` +
    String.raw`[Ee]uros?|US [Dd]ollars?|[Dd]ollars?|F\.? ?CFA|D[Hh][Ss]?|SFr\.))${TO_ITS_NUMBER}`,
  'u',
);

/** The same before what may be dialled: "DHS 2125550147" and "CAD: 2125550147" say whom to call. */
const BEFORE_A_PHONE = new RegExp(
  String.raw`(?:(?<!\d\s?)\p{Sc}|(?<![\p{L}\p{N}]|\d\s)(?:${SURE_CODES}))${TO_ITS_NUMBER}`,
  'u',
);

/** How far around a number its currency, or what it counts, is looked for. */
const REACH = 24;

const DECIMAL = /(?:0|[1-9]\d{0,14})\.\d{1,18}(?![.\d])/uy;
const IN_SPACES = /[1-9]\d{0,2}(?: \d{3}){1,6}(?!\d)/uy;
const IN_DOTS = /[1-9]\d{0,2}(?:\.\d{3}){2,6}(?!\.?\d)/uy;
const WHOLE = /[1-9]\d*(?!\.?\d)/uy;

/**
 * The cents of an amount in thousands: with a point after spaces alone,
 * "12.500.00" is none, and where its digits end, as "31 612.345.678", a day and
 * a phone, do not.
 */
const CENTS_AFTER_DOTS = /^,\d{1,2}(?!\d)/;
const CENTS_AFTER_SPACES = /^(?:,\d{1,2}|\.\d{1,3})(?![.-]?\d)/;

/** Round to a thousand, as no phone ends: "10 000 000", "250 000 000", and neither "612 345 000" nor "2125500000". */
const ROUND =
  /^(?:\d{1,2}(?:([ .])\d{3}){1,2}(?<=000)|\d{1,3}(?:([ .])\d{3}){2,}(?<=000[ .]000)|\d{1,3}0{7,})$/;

/**
 * What may be dialled as it stands: ten digits in a row or more, but for ten
 * that no code of an area or of a German mobile starts, "1073741824"; three
 * groups of three; and more of them after a country's code.
 */
const MAY_BE_DIALLED =
  /^(?:(?!1(?![5-7])\d{9}$)\d{10,}|\d{3}([ .])\d{3}\1\d{3}|[2-9]\d{1,2}([ .])\d{3}(?:\2\d{3}){2,})$/;

/** A Spanish or a Portuguese phone's groups, first in a line or in a cell: digits after a comma are the next cell's there. */
const A_PHONES_GROUPS = /^[5-9]\d{2} \d{3} \d{3}$/;
const STARTS_A_CELL = /(?:^|[\n,;|\t])\s?["']?$/;

/** What parts the two ends of a span: "45000-55000", "10 000 000 \u00e0 12 345 678 EUR". */
const TO_ANOTHER =
  /\s?(?:-|\u2013|\u2014|\u00e0|et|to|and|bis|und|y|a|e|at\u00e9|al)\s?(?=[1-9])/iuy;
/** The least digits of the other end, and as many but one as the first: "612 345 678 and 50000 EUR" is a phone and an amount. */
const OTHER_END_LEAST = 5;

/** More digits after a number, a sign between them. */
const GOES_ON = /^[ .-]\d/;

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
  if (isCounted('', text.slice(last, last + REACH), true)) return false;
  const all = digits + digitsOf(rest).length;
  return all >= PHONE_LEAST && all <= PHONE_MOST;
}

/**
 * Whether what is written around a number says that it is an amount, or counts.
 *
 * @param isDialled - Whether the number may be a phone as it stands ({@link MAY_BE_DIALLED}).
 */
export const isCounted = (before: string, after: string, isDialled: boolean): boolean =>
  isDialled
    ? BEFORE_A_PHONE.test(before) || AFTER_A_PHONE.some((said) => said.test(after))
    : besideItsCurrency(before, after) ||
      CURRENCY_AHEAD.test(before) ||
      [...IS_A_MEASURE, ...IS_AN_AMOUNT].some((said) => said.test(after));

/** The end of a number that stands at a place, in thousands or whole. */
const endOfANumber = (text: string, at: number): number | undefined =>
  endOf(IN_SPACES, text, at) ?? endOf(IN_DOTS, text, at) ?? endOf(WHOLE, text, at);

/** Whether an amount's thousands say one by themselves: with cents, or round. */
function saysItself(text: string, at: number, end: number, before: string): boolean {
  const written = text.slice(at, end);
  if (ROUND.test(written)) return true;
  const isInDots = written.includes('.');
  if (!isInDots && !written.includes(' ')) return false;
  const after = text.slice(end, end + REACH);
  const cents = (isInDots ? CENTS_AFTER_DOTS : CENTS_AFTER_SPACES).exec(after)?.[0];
  if (cents === undefined) return false;
  // "612 345 678,50 rue des Lilas": a phone, and what is beside it.
  if (MAY_BE_DIALLED.test(written)) {
    const past = after.slice(cents.length);
    if (/^\s\p{L}/u.test(past) && !isCounted(before, past, true)) return false;
  }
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
  const after = text.slice(end, end + REACH);
  const isDialled = MAY_BE_DIALLED.test(written);
  // The other end of a span, a currency before the first or after the last: "EUR 45000-55000".
  const next = endOf(TO_ANOTHER, text, end);
  const last = next === undefined ? undefined : endOfANumber(text, next);
  if (next !== undefined && last !== undefined) {
    const other = text.slice(next, last);
    const past = text.slice(last, last + REACH);
    const least = Math.max(OTHER_END_LEAST, digitsOf(written).length - 1);
    const isASpan = digitsOf(other).length >= least && !mayBeACard(other);
    const areCounted =
      isCounted(before, after, isDialled) || isCounted('', past, MAY_BE_DIALLED.test(other));
    if (isASpan && areCounted) return text.charAt(end) === '-' ? last : end;
  }
  // "DH 212 555 0147": the first groups of a phone.
  const isWhole = !GOES_ON.test(after);
  return isCounted(isWhole ? before : '', after, isDialled) ? end : undefined;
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
    if (provesItself(fraction)) continue;
    const end = index + written.length;
    found.push([end - fraction.length, end]);
  }
  return found;
}
