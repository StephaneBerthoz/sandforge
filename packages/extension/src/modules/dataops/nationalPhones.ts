/**
 * The phone numbers a text of one line writes without their country code.
 *
 * Ten digits in a row are an order number as often as a phone, and stay. A
 * number is read as a phone's where it is written as one:
 * - in the groups of a national layout — "06 12 34 56 78", "(212) 555-0123",
 *   "212-555-0123", "020 7946 0958" —, one sign between them all. But for a
 *   French one, a code is written in such groups too: they are not read after
 *   a word that names one, "Order 212-555-0123", nor inside a longer code,
 *   "Part-212-555-0123". The groups of an Australian mobile, "0412 345 678",
 *   are those of a company's number in Belgium, "BE 0412.345.678";
 * - in any layout after a word that says phone — "Tel", "Mobile", "Portable".
 *   A mobile and a "portable" are things sold as well: after those, only the
 *   digits of a mobile's number are read, never "PC portable 0123456789".
 *
 * Three groups of three, "912 345 678", are a SIREN or an amount as often:
 * they are read after such a word alone.
 */

import { EXTENSION_TAKEN, besideItsCurrency } from './textRedaction.js';

/** A phone number of a text, its extension with it. */
export interface NationalPhone {
  start: number;
  end: number;
  /** Its digits, the extension's left out. */
  digits: string;
}

/** A run of pairs of digits, one sign between them all: "06 12 34 56 78". */
const PAIRS = /(?<![\p{L}\p{N}_#+])\d{2}([ .-])\d{2}(?:\1\d{2})*(?![\p{L}\p{N}_])/gu;

/** The pairs of a French number, and the characters they take, the sign after each but the last. */
const FRENCH_PAIRS = 5;
const FRENCH_LENGTH = 14;

/**
 * The other national layouts, "_" standing for the sign between their groups.
 * Two groups alone are read of a mobile's and of a British number, whose first
 * digits say it.
 */
const LAYOUTS = [
  // United States and Canada: neither the area code nor the exchange starts with 0 or 1.
  String.raw`(?:1_)?[2-9][0-8]\d_[2-9]\d{2}_\d{4}`,
  // The United Kingdom, Ireland, Germany, the Netherlands, Italy, Japan, Australia.
  String.raw`0[1-9]\d_\d{3,4}_\d{4}`,
  String.raw`0[1-9]\d{2}_\d{3}_\d{4}`,
  String.raw`0[2-9]_\d{4}_\d{4}`,
  String.raw`04\d{2}_\d{3}_\d{3}`,
  String.raw`0[17]\d{3}_\d{3}_?\d{3}`,
  String.raw`01[5-7]\d_\d{7,8}`,
  String.raw`06_\d{8}`,
  // Belgium, Switzerland, Turkey, Spain: pairs at the end.
  String.raw`0[1-9]\d{0,2}_\d{3}_\d{2}_\d{2}`,
  String.raw`0[1-9]\d{1,2}_\d{2}_\d{2}_\d{2}`,
  String.raw`[6-9]\d{2}_\d{2}_\d{2}_\d{2}`,
  // A country code of Europe after 00.
  String.raw`00[34]\d{1,2}(?:_\d{1,4}){3,5}`,
];

/** The layouts that hold two signs, an area code in brackets among them. */
const MIXED_LAYOUTS = [
  String.raw`(?:1[ -]?)?\([2-9][0-8]\d\) ?[2-9]\d{2}[ .-]\d{4}`,
  String.raw`\(0[1-9]\d{0,3}\) ?(?:\d{3,4}[ .-]\d{4}|\d{3}[ .-]\d{2}[ .-]\d{2}|\d{2}[ .-]\d{2}[ .-]\d{2})`,
  // Brazil.
  String.raw`\([1-9]\d\) ?9?\d{4}-\d{4}`,
  String.raw`[1-9]\d 9\d{4}-\d{4}`,
];

/** Layouts as a text is searched for them, none inside a longer code: "212-555-0123-A", "#212-555-0123". */
function layoutPattern(layouts: readonly string[], sign: string): RegExp {
  const written = layouts.map((layout) => layout.replaceAll('_', sign)).join('|');
  const spaced = sign === ' ';
  return new RegExp(
    String.raw`(?<![\p{L}\p{N}_#+/.\-]${spaced ? String.raw`|\d ` : ''})(?:${written})` +
      String.raw`(?![\p{L}\p{N}_]|[/.\-]\d|[/\-]\p{L}${spaced ? String.raw`| \d` : ''})`,
    'gu',
  );
}

const LAYOUT_PATTERNS: readonly RegExp[] = [
  layoutPattern(LAYOUTS, ' '),
  layoutPattern(LAYOUTS, String.raw`\.`),
  layoutPattern(LAYOUTS, '-'),
  layoutPattern(MIXED_LAYOUTS, '-'),
];

/** An address of the network, or a version: "010.12.34.56". */
const FOUR_PARTS = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** What says that a number is a number's: "n°", "no.", "Nr.", "number". */
const NUMBER_WORD = String.raw`(?:n[°ºo]|nr|num|number|nummer|num[eé]ro|n[uú]mero)`;

/** A word that names a code, just before it: "Order 212-555-0123", "Part no. 212-555-0123". */
const CODE_BEFORE = new RegExp(
  String.raw`(?<!\p{L})(?:order|commande|cmd|bestellung|auftrag|pedido|ordine|bestelling|r[eé]f|r[eé]f[eé]rence|` +
    String.raw`referenz|referencia|lot|batch|sku|part|p\/?n|s\/?n|po|serial|s[eé]rie|model|mod[eè]le|item|article|` +
    String.raw`product|produit|invoice|facture|rechnung|factura|fattura|quote|devis|contract|contrat|vertrag|` +
    String.raw`policy|police|case|ticket|incident|dossier|tracking|colis|code|id|ean|upc|gtin|isbn|sire[nt])` +
    String.raw`(?!\p{L})[\s.:#-]*(?:${NUMBER_WORD}(?!\p{L}))?[\s.:#-]*$`,
  'iu',
);

/** The words of a tax or of a register, just before a company's number: "TVA", "KBO nr". */
const REGISTER_BEFORE = new RegExp(
  String.raw`(?<!\p{L})(?:vat|tva|btw|mwst|ust|partita iva|tax|bce|kbo|kvk|abn|acn|rsin)(?!\p{L})` +
    String.raw`[\s.:#-]*(?:${NUMBER_WORD}(?!\p{L}))?[\s.:#-]*(?:be)?[\s.:#-]*$`,
  'iu',
);

/** The groups of a company's number in Belgium, and the words before it that are no register's. */
const BELGIAN_COMPANY = /^0\d{3}[ .]\d{3}[ .]\d{3}$/;
const BELGIAN_COMPANY_BEFORE =
  /(?<!\p{L})(?:be|entreprise|onderneming(?:snummer|snr)?)(?!\p{L})[\s.:#-]*$/iu;

/**
 * Whether a number in the groups of a phone is a company's: after a word that
 * says so, or, with the dots Belgium writes there, where its last two digits
 * check the others. A mobile's do once in a hundred.
 */
function isCompanyNumber(written: string, before: string): boolean {
  if (REGISTER_BEFORE.test(before)) return true;
  if (!BELGIAN_COMPANY.test(written)) return false;
  if (BELGIAN_COMPANY_BEFORE.test(before)) return true;
  const digits = written.replace(/\D/g, '');
  return (
    written.includes('.') && 97 - (Number(digits.slice(0, 8)) % 97) === Number(digits.slice(8))
  );
}

/** How far before a number the word that names a code is looked for. */
const CODE_REACH = 40;

/** The words that say phone, and nothing else. */
const PHONE_WORDS =
  't[eé]ls?|tlf|tfno|t[eé]l[eé]phones?|phones?|telefon|telefonnummer|telefoon|telefoonnummer|tel[eé]fonos?|telefones?|telefoni|' +
  'rufnummer|mobil|mobilnummer|handynummer|m[oó]vil|telem[oó]vel|celular|cellulare|gsm|fax|whatsapp';

/** Those that say a thing sold as well, or something else: a mobile, a "portable", a cell. */
const SOLD_WORDS = 'mobiles?|mob|cell|cel|portables?|handy';

/** What may stand between such a word and its number: "Tel. portable :", "Phone number is". */
const BETWEEN = String.raw`(?:[\s.:(-]*(?:${NUMBER_WORD}|${PHONE_WORDS}|${SOLD_WORDS}|fixe|pro|perso|home|work|office|is)(?!\p{L}))`;

/** A word that says phone and what stands between it and its number. */
const PHONE_WORD = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?:${PHONE_WORDS}|${SOLD_WORDS})(?![\p{L}_])${BETWEEN}{0,2}[\s.:=#\u2013-]*`,
  'giu',
);

/** Whether a word among them is a thing's too, and which one only a zero follows. */
const SOLD = new RegExp(String.raw`(?<!\p{L})(?:${SOLD_WORDS})(?!\p{L})`, 'iu');
const AFTER_A_ZERO = /(?<!\p{L})(?:portables?|handy)(?!\p{L})/iu;

/** The first digits of a mobile in the countries that write a zero before it, or of a country code after 00. */
const MOBILE_AFTER_ZERO = /^0(?:0|1[5-7]|[4-7])/;

/** A mobile's digits where no zero stands before it: North America, Spain and India, Brazil. */
const MOBILE_WITHOUT_ZERO = /^(?:[2-9]\d{2}[2-9]\d{6}|[6-9]\d{8,9}|[1-9]\d9\d{8})$/;

/** A number just after such a word: its digits in a row, or in groups split by a sign or two. */
const RUN_TOGETHER = /\d{8,15}(?![\p{L}\p{N}_]|[.,-]\d)/uy;
const IN_GROUPS =
  /\(?\d{1,5}\)?(?: ?[/\u2013-] ?|[ .]{1,2})\d{2,8}(?:[ ./\u2013-]{1,2}\d{2,8}){0,5}(?![\p{L}\p{N}_]|[ ./,\u2013-]\d)/uy;

/** What is no phone's even there: a date, a reference that starts with its year, a social security number. */
const NO_PHONE =
  /^(?:\d{1,2}[ ./-]\d{1,2}[ ./-](?:19|20)\d{2}|(?:19|20)\d{2}[./-].*|(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|\d{3}-\d{2}-\d{4})$/;

/** What parts two numbers one word says: "Tel 0612345678 / 0123456789". */
const NEXT_NUMBER = /\s*(?:[/,;&-]|(?:ou|or|et|and|und|oder|y|o|e|en|of)(?!\p{L}))?\s*/iuy;

/** A year standing alone just before a run of pairs, which are a date's and a time's then. */
const YEAR_BEFORE = /(?:^|[^\d/.-])(?:19|20)\d{2} $/;

/** Whether pairs are a month, a day, an hour, minutes and seconds: "2024 05 06 12 34 56". */
function isDateAndTime([month, day, hour, minute, second]: readonly number[]): boolean {
  return month <= 12 && day <= 31 && hour < 24 && minute < 60 && second < 60;
}

/** The French numbers of a run of pairs: five of them, or numbers side by side. */
function frenchPhones(text: string, run: RegExpMatchArray, lastEnd: number): NationalPhone[] {
  let start = run.index ?? 0;
  let written = run[0];
  const before = text.slice(Math.max(0, start - 8), start);
  const glue = /\d([/.:,-])$/.exec(before)?.[1];
  if (glue === run[1]) return [];
  if (glue !== undefined && lastEnd !== start - 1) {
    // The end of a date, "12/05 06 12 34 56 78": the number starts after it.
    start += 3;
    written = written.slice(3);
  }
  const pairs = written.split(run[1]).map(Number);
  if (pairs.length === 0 || pairs.length % FRENCH_PAIRS !== 0) return [];
  // A list, "Steps 01 02 03 04 05", or a date and its time.
  if (pairs.every((pair, at) => at === 0 || pair === pairs[at - 1] + 1)) return [];
  if (YEAR_BEFORE.test(before) && isDateAndTime(pairs)) return [];
  const numbers: NationalPhone[] = [];
  for (let at = 0; at < written.length; at += FRENCH_LENGTH + 1) {
    const number = written.slice(at, at + FRENCH_LENGTH);
    if (!/^0[1-9]/.test(number)) return [];
    numbers.push({
      start: start + at,
      end: start + at + FRENCH_LENGTH,
      digits: number.replace(/\D/g, ''),
    });
  }
  return numbers;
}

/** The number that stands at `at`, just after a word that says phone; none where it is no phone's. */
function numberAt(text: string, at: number, word: string): NationalPhone | undefined {
  for (const shape of [RUN_TOGETHER, IN_GROUPS]) {
    shape.lastIndex = at;
    const written = shape.exec(text)?.[0];
    if (written === undefined) continue;
    const digits = written.replace(/\D/g, '');
    const end = at + written.length;
    const most = digits.startsWith('00') ? 15 : 12;
    if (digits.length < 8 || digits.length > most || NO_PHONE.test(written)) return undefined;
    if (besideItsCurrency('', text.slice(end, end + 16))) return undefined;
    if (SOLD.test(word)) {
      const mobile =
        (digits.length > 8 && MOBILE_AFTER_ZERO.test(digits)) ||
        (!AFTER_A_ZERO.test(word) && MOBILE_WITHOUT_ZERO.test(digits));
      if (!mobile) return undefined;
    }
    return { start: at, end, digits };
  }
  return undefined;
}

/** The numbers a word that says phone is written before. */
function phonesAfterWords(text: string): NationalPhone[] {
  const numbers: NationalPhone[] = [];
  for (const word of text.matchAll(PHONE_WORD)) {
    let number = numberAt(text, word.index + word[0].length, word[0]);
    while (number !== undefined) {
      numbers.push(number);
      NEXT_NUMBER.lastIndex = number.end;
      const next = number.end + (NEXT_NUMBER.exec(text)?.[0].length ?? 0);
      const other = next > number.end ? numberAt(text, next, word[0]) : undefined;
      number = other?.digits.startsWith('0') === number.digits.startsWith('0') ? other : undefined;
    }
  }
  return numbers;
}

/**
 * The phone numbers a text writes without their country code (see the module's
 * comment), in the order they stand, none over another.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function nationalPhonesIn(text: string): NationalPhone[] {
  const numbers: NationalPhone[] = phonesAfterWords(text);
  let lastEnd = -1;
  for (const run of text.matchAll(PAIRS)) {
    const french = frenchPhones(text, run, lastEnd);
    lastEnd = french.at(-1)?.end ?? lastEnd;
    numbers.push(...french);
  }
  for (const pattern of LAYOUT_PATTERNS) {
    for (const { 0: written, index } of text.matchAll(pattern)) {
      if (FOUR_PARTS.test(written)) continue;
      const before = text.slice(Math.max(0, index - CODE_REACH), index);
      if (CODE_BEFORE.test(before) || isCompanyNumber(written, before)) continue;
      numbers.push({
        start: index,
        end: index + written.length,
        digits: written.replace(/\D/g, ''),
      });
    }
  }
  numbers.sort((a, b) => a.start - b.start || b.end - a.end);
  const apart: NationalPhone[] = [];
  for (const number of numbers) {
    if (number.start < (apart.at(-1)?.end ?? 0)) continue;
    const extension = EXTENSION_TAKEN.exec(text.slice(number.end, number.end + 20))?.[0] ?? '';
    apart.push({ ...number, end: number.end + extension.length });
  }
  return apart;
}
