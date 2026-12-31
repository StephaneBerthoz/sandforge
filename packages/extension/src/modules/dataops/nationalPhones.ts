/**
 * The phone numbers a text of one line writes without their country code.
 *
 * Ten digits in a row are an order number as often as a phone, and stay. A
 * number is read as a phone's where it is written as one:
 * - in the groups of a national layout — "06 12 34 56 78", "(212) 555-0123",
 *   "212-555-0123", "020 7946 0958" —, one sign between them all. A code is
 *   written in such groups too: they are not read after a word that names one,
 *   "Order 212-555-0123", "Kundennummer 0123 456 7890", in a field whose own
 *   name does, `Serial_Number__c`, nor inside a longer code,
 *   "Part-212-555-0123". The five pairs of a French number are read there,
 *   "Commande 06 12 34 56 78", but for a version, a serial number or a draw,
 *   and a day and its time after a word that says one. The groups of an Australian mobile, "0412 345 678",
 *   are those of a company's number in Belgium, "BE 0412.345.678";
 * - in any layout after a word that says phone — "Tel", "Mobile", "Portable".
 *   A mobile and a "portable" are things sold as well: after those, only the
 *   digits of a mobile's number are read, never "PC portable 0123456789".
 *
 * Three groups of three, "912 345 678", are a SIREN or an amount as often:
 * they are read after such a word alone. So are eight and nine digits in a row,
 * "Tel: 612345679", which a long text is read for as one of one line is
 * ({@link phonesSaidIn}).
 */

import { apiNameWords } from '../../core/precheck/PIIDetector.js';
import { CODE_REACH, NUMBER_WORD, TO_THE_CODE, namesACode } from './codeWords.js';
import { bareValuesIn } from './dataInText.js';
import { dateAt } from './datesInText.js';
import { labelledIn } from './namedNumbers.js';
import { BEFORE_ITS_KEY, isAMobileOfACountry, isAPhoneUnder } from './phoneKeys.js';
import { matchesIn } from './textReading.js';
import { EXTENSION_TAKEN, besideItsCurrency } from './textRedaction.js';

/** A phone number of a text, its extension with it. */
export interface NationalPhone {
  start: number;
  end: number;
  /** Its digits, the extension's left out. */
  digits: string;
}

/**
 * A run of pairs of digits, one sign between them all: "06 12 34 56 78". The
 * minutes before "14:30 06.12.34.56.78" are none of the pairs that follow.
 */
const PAIRS =
  /(?<![\p{L}\p{N}_#+])\d{2}([ .-])\d{2}(?:\1\d{2})*(?![\p{L}\p{N}_]|(?<= \d{2})[.-]\d{2})/gu;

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
  // A country code of Europe after 00, and that of France with nothing before it.
  String.raw`00[34]\d{1,2}(?:_\d{1,4}){3,5}`,
  String.raw`33_[1-9](?:_\d{2}){4}`,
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

/** Words no phone follows, though pairs of digits do: a version, a list of sizes, a draw, a serial number. */
const PAIRS_OF_A_THING = new RegExp(
  String.raw`(?<!\p{L})(?:version|build|release|section|chapitre|chapter|classement|tirage|loto|lotto|mesures?|tailles?|` +
    String.raw`pointures?|horaires?|semaines?|cfc|pdl|cip|compteur|lot|batch|sku|ean|gtin|upc|s\/?n|serial|s[eé]rie|` +
    String.raw`p\/?n|part)${TO_THE_CODE}`,
  'iu',
);

/** A word that says a day, just before one: "Réunion du 06 12 24 14 30". */
const DAY_BEFORE =
  /(?<!\p{L})(?:le|du|date|rdv|rendez-vous|r[eé]union|intervention|visite|s[eé]ance|livraison|livr[eé]e?|pr[eé]vue?|depuis|on|am|vom|since|meeting|termin|cita|scheduled|due)(?!\p{L})[\s.:,-]*$/iu;

/** A word that says someone is called: "Appeler le 06 12 24 14 30" is no day. */
const CALLED =
  /appel|joindre|joignable|contact|compos|num[eé]ro|(?<!\p{L})(?:t[eé]l|call|phone|dial|ring|ruf|llam|sms|whatsapp|fax|mobile|portable)/iu;

/** The widest step of a list of pairs, "05 10 15 20 25": "01 23 45 67 89" is a phone. */
const LIST_STEP = 5;

/** The words of a tax or of a register, just before a company's number: "TVA", "KBO nr". */
const REGISTER_BEFORE = new RegExp(
  String.raw`(?<!\p{L})(?:vat|tva|btw|mwst|ust|partita iva|p\. ?iva|iva|tax|bce|kbo|kvk|abn|acn|rsin|siren|siret|cif|nif|nipc|` +
    String.raw`cnpj|cuit|rut|ruc|nit|nip|regon|krs|org\.? ?nr|orgnr|cvr|uen|crn|company (?:id|registration))(?!\p{L})` +
    String.raw`[\s.:#-]*(?:${NUMBER_WORD}(?!\p{L}))?[\s.:#-]*(?:be)?[\s.:#-]*$`,
  'iu',
);

/** The same of the United States, an article in German but for its capitals: "Ein 06 12 34 56 78". */
const EIN_BEFORE = /(?<!\p{L})EIN(?!\p{L})[\s.:#-]*(?:[Nn]umber|[Nn]o|[Nn]r)?[\s.:#-]*$/u;

/** The groups of a phone no register writes its numbers in: France's pairs, and North America's. */
const NO_REGISTER = /^(?:0[1-9](?:[ .-]\d{2}){4}|(?:1[ .-])?[2-9]\d{2}[ .-][2-9]\d{2}[ .-]\d{4})$/;

/** The groups of a company's number in Belgium, and the words before it that are no register's. */
const BELGIAN_COMPANY = /^0\d{3}[ .]\d{3}[ .]\d{3}$/;
const BELGIAN_COMPANY_BEFORE = new RegExp(
  String.raw`(?<!\p{L})(?:be|entreprise|onderneming(?:snummer|snr)?|(?:enterprise|company) (?:no|${NUMBER_WORD}))` +
    String.raw`(?!\p{L})[\s.:#-]*$`,
  'iu',
);

/** The letters a code starts with, run into its digits: "INV-4500-123456", "#4500-123456". */
const LETTERS_OF_A_CODE = /(?:(?<![\p{L}\p{N}])\p{Lu}{3,8}[-_/]|#)$/u;

/** The groups of a phone of nine digits, which capitals of a name stand before: "KESSLER/612 345 678". */
const BY_THREE = /^[5-9]\d{2}([ .-])\d{3}\1\d{3}$/;

/**
 * Whether a long text says that a number in groups is no phone: a code's,
 * after its word or its letters, "Order 4500-123456", or a company's. One that starts with a
 * zero or a bracket, or that is in the groups of a national layout, is read as
 * a phone all the same, a mobile after the code of its country, "Ref 33 6 12 34
 * 56 78", among them, and so is one that ends with such a phone, "Order 45
 * 0612345678", "#12 612 345 678".
 *
 * @param before - What stands just before it, its last {@link CODE_REACH} characters at least.
 */
export function isSaidNoPhone(written: string, before: string): boolean {
  if (/^[+(]/.test(written)) return false;
  if (NO_REGISTER.test(written)) return false;
  if (isCompanyNumber(written, before)) return true;
  if (!namesACode(before) && (!LETTERS_OF_A_CODE.test(before) || BY_THREE.test(written))) {
    return false;
  }
  for (let at = 0; at >= 0; at = nextGroup(written, at)) {
    const rest = written.slice(at);
    const digits = rest.replace(/\D/g, '');
    if (digits.length < 8) return true;
    if (rest.startsWith('0') || nationalPhonesIn(rest).length > 0) return false;
    // "Order 33 6 12 34 56 78": in groups, a mobile after its country's code.
    if (rest !== digits && isAMobileOfACountry(digits)) return false;
    if (at > 0 && /^(?:\d{9,}|[5-9]\d{2} \d{3} \d{3}$)/.test(rest)) return false;
  }
  return true;
}

/** Where the group past the next space of a number starts; -1 past the last. */
function nextGroup(written: string, at: number): number {
  const space = written.indexOf(' ', at);
  return space === -1 ? -1 : space + 1;
}

/**
 * Whether a number in the groups of a phone is a company's: after a word that
 * says so, or, with the dots Belgium writes there, where its last two digits
 * check the others. A mobile's do once in a hundred.
 */
function isCompanyNumber(written: string, before: string): boolean {
  if (REGISTER_BEFORE.test(before) || EIN_BEFORE.test(before)) return true;
  if (!BELGIAN_COMPANY.test(written)) return false;
  if (BELGIAN_COMPANY_BEFORE.test(before)) return true;
  const digits = written.replace(/\D/g, '');
  return (
    written.includes('.') && 97 - (Number(digits.slice(0, 8)) % 97) === Number(digits.slice(8))
  );
}

/** The words that say phone, and nothing else. */
const PHONE_WORDS =
  't[eé]ls?|tlfn?|telf|tfno|ph|t[eé]l[eé]phones?|phones?|telefon|telefonnummer|telefoon|telefoonnummer|tel[eé]fonos?|telefones?|telefoni|' +
  'rufnummer|festnetz|festnetznummer|mobil|mobilnummer|mobiltelefon|mobilfunk|handynummer|m[oó]vil(?:es)?|telem[oó]vel|' +
  'celular(?:es)?|cellulare|gsm|fax|telefax|t[eé]l[eé]copie|whatsapp|telefonu|kom[oó]rka|телефон|тел|моб|' +
  '(?:携帯)?電話(?:番号)?|携帯(?:番号)?|ファックス|手机(?:号码?)?|电话(?:号码?)?|(?:휴대)?전화(?:번호)?|휴대폰';

/** Those that say a thing sold as well, or something else: a mobile, a "portable", a cell. */
const SOLD_WORDS = 'mobiles?|mob|cell|cel|portables?|handy';

/** What may stand between such a word and its number: "Tel. portable :", "Phone number is". */
const BETWEEN = String.raw`(?:[\s.:\uff1a(-]*(?:${NUMBER_WORD}|${PHONE_WORDS}|${SOLD_WORDS}|fixe|pro|perso|home|work|office|is)(?!\p{L}))`;

/** An extension run into its number, "212-555-0147ext33". */
const GLUED_EXTENSION = String.raw`(?:x|ext\.?|extension|poste) ?\d{1,6}(?![\p{L}\p{N}])`;

/** A number such an extension says to be a phone's, in any groups; "x" alone, a quantity's as often, after ten digits or a `+`. */
const WITH_ITS_EXTENSION = new RegExp(
  String.raw`(?<![\p{L}\p{N}+_#])(?:\+ ?)?\(?\d(?:[ ./()-]{0,2}\d){7,12}(?=${GLUED_EXTENSION})`,
  'giu',
);
const SAYS_AN_EXTENSION = /^(?:ext|poste)/i;

/** Letters written with no space between two words. */
const RUN_ON = String.raw`\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}ー`;

/** A word that says phone and what stands between it and its number: signs, quotation marks and the marks of a page among them. */
const PHONE_WORD = new RegExp(
  String.raw`(?<![\p{L}\p{N}_](?![${RUN_ON}]))(?:${PHONE_WORDS}|${SOLD_WORDS})(?!(?![${RUN_ON}])[\p{L}_])${BETWEEN}{0,2}` +
    String.raw`(?:は|[\s|.:\uff1a=#*>"'[\u2013-])*`,
  'giu',
);

/** A label, "Mobile: ": of a thing sold, none. */
const A_LABEL = /[:\uff1a=][^\p{L}\p{N}]*$/u;
/** A mobile's digits after one, where fewer say one: Australia and Poland, Denmark, Norway and Singapore. */
const MOBILE_AFTER_A_LABEL = /^(?:[4-9]\d{8}|[2-9]\d{7})$/;

/** Whether a word among them is a thing's too, and which one only a zero follows. */
const SOLD = new RegExp(String.raw`(?<!\p{L})(?:${SOLD_WORDS})(?!\p{L})`, 'iu');
const AFTER_A_ZERO = /(?<!\p{L})(?:portables?|handy)(?!\p{L})/iu;

/** The first digits of a mobile in the countries that write a zero before it, or of a country code after 00. */
const MOBILE_AFTER_ZERO = /^0(?:0|1[5-7]|[4-7])/;

/** A mobile's digits where no zero stands before it: North America, Spain and India, Brazil. */
const MOBILE_WITHOUT_ZERO = /^(?:[2-9]\d{2}[2-9]\d{6}|[6-9]\d{8,9}|[1-9]\d9\d{8})$/;

/** A number just after such a word: its digits in a row, or in groups split by a sign or two. */
const RUN_TOGETHER = new RegExp(
  String.raw`\d{8,15}(?=${GLUED_EXTENSION}|(?!(?![${RUN_ON}])[\p{L}\p{N}_]|[.-]\d|,\d(?!\d{7})))`,
  'iuy',
);
const IN_GROUPS = new RegExp(
  String.raw`\(?\d{1,5}\)?(?: ?[/\u2013-] ?|[ .]{1,2})\d{2,8}(?:[ ./\u2013-]{1,2}\d{2,8}){0,5}` +
    String.raw`(?=${GLUED_EXTENSION}|(?!(?![${RUN_ON}])[\p{L}\p{N}_]|[ ./,\u2013-]\d))`,
  'iuy',
);

/** What is no phone's even there: a date, a reference that starts with its year, a social security number. */
const NO_PHONE =
  /^(?:\d{1,2}[ ./-]\d{1,2}[ ./-](?:19|20)\d{2}|(?:19|20)\d{2}[./-].*|(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|\d{3}-\d{2}-\d{4})$/;

/** A day and its time there, "12 05 24 0930": in five pairs, "06 12 24 14 30", a word that says phone has it one. */
const DAY_THEN_TIME = new RegExp(
  String.raw`^(?:0?[1-9]|[12]\d|3[01])[ ./-](?:0?[1-9]|1[0-2])[ ./-]` +
    String.raw`(?:(?:19|20)\d{2}[ -]{1,2}(?:[01]?\d|2[0-3])[ .]?|(?:1[5-9]|[23]\d)[ -]{1,2}(?:[01]\d|2[0-3]))[0-5]\d$`,
);

/** A quantity there: "25 000 000", "25000000", or a number before what it counts, "12345678 units". */
const ROUND = /^(?:[1-9]\d?(?:[ .]\d{3})*[ .]000|[1-9]\d+0{5})$/;
const COUNTED =
  /^\s*(?:units?|unit[eé]s?|unidades|unit[aà]|st(?:ü|ue)ck|stk|pcs|pieces|pi[eè]ces|piezas|pe[cç]as|pezzi|stuks|ex)(?!\p{L})/iu;

/** What parts two numbers one word says: "Tel 0612345678 / 0123456789". */
const NEXT_NUMBER = /\s*(?:[/,;&-]|(?:ou|or|et|and|und|oder|y|o|e|en|of)(?!\p{L}))?\s*/iuy;

/** A year standing alone just before a run of pairs, which are a date's and a time's then. */
const YEAR_BEFORE = /(?:^|[^\d/.-])(?:19|20)\d{2} $/;

/** Whether pairs are a month, a day, an hour, minutes and seconds: "2024 05 06 12 34 56". */
function isDateAndTime([month, day, hour, minute, second]: readonly number[]): boolean {
  return month <= 12 && day <= 31 && hour < 24 && minute < 60 && second < 60;
}

/** Whether five pairs are a day, a month, a year of now, an hour and minutes: "06 12 24 14 30". */
function isDayAndTime([day, month, year, hour, minute]: readonly number[]): boolean {
  return (
    day >= 1 &&
    day <= 31 &&
    month >= 1 &&
    month <= 12 &&
    year >= 15 &&
    year < 40 &&
    hour < 24 &&
    minute < 60
  );
}

/** Whether pairs go up by the same step, a small one: "01 02 03 04 05", "05 10 15 20 25". */
function isList(pairs: readonly number[]): boolean {
  const step = (pairs[1] ?? 0) - (pairs[0] ?? 0);
  return (
    step >= 1 &&
    step <= LIST_STEP &&
    pairs.every((pair, at) => at === 0 || pair === (pairs[at - 1] ?? 0) + step)
  );
}

/** The French numbers of a run of pairs: five of them, or numbers side by side. */
function frenchPhones(
  text: string,
  run: RegExpMatchArray,
  lastEnd: number,
  saidBefore: (at: number) => string,
): NationalPhone[] {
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
  if (isList(pairs)) return [];
  if (YEAR_BEFORE.test(before) && isDateAndTime(pairs)) return [];
  const said = saidBefore(start);
  if (PAIRS_OF_A_THING.test(said)) return [];
  if (pairs.length === FRENCH_PAIRS && isDayAndTime(pairs)) {
    if (DAY_BEFORE.test(said) && !CALLED.test(said)) return [];
  }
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
    // "By fax 31.12.2026 14:30": what comes first there is a day.
    if (dateAt(text, at, { isFirst: true, isAfterADay: false }) !== undefined) return undefined;
    if (DAY_THEN_TIME.test(written) || ROUND.test(written)) return undefined;
    const after = text.slice(end, end + 16);
    if (COUNTED.test(after) || besideItsCurrency('', after)) return undefined;
    if (SOLD.test(word)) {
      const mobile =
        (digits.length > 8 && MOBILE_AFTER_ZERO.test(digits)) ||
        (!AFTER_A_ZERO.test(word) &&
          (MOBILE_WITHOUT_ZERO.test(digits) ||
            (A_LABEL.test(word) && MOBILE_AFTER_A_LABEL.test(digits))));
      if (!mobile) return undefined;
    }
    return { start: at, end, digits };
  }
  return undefined;
}

/** The numbers a word that says phone is written before. */
function phonesAfterWords(text: string): NationalPhone[] {
  const numbers: NationalPhone[] = [];
  if (!/\d{2}/.test(text)) return numbers;
  for (const word of matchesIn(text, PHONE_WORD)) {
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

/** A number with the extension after it. */
function withItsExtension(text: string, number: NationalPhone): NationalPhone {
  const extension = EXTENSION_TAKEN.exec(text.slice(number.end, number.end + 20))?.[0] ?? '';
  return { ...number, end: number.end + extension.length };
}

/** The five pairs of a French number right after the letters that say a phone, "T06.12.34.56.78". */
const PAIRS_AFTER_LETTERS =
  /(?<=(?<![\p{L}\p{N}])\p{L}{1,4})0[1-9]([ .-])\d{2}(?:\1\d{2}){3}(?![\p{L}\p{N}]|[ .-]\d)/gu;

/** The label a text stands after: "caller id: ". */
const A_LABEL_ENDS = /[^\n:]{1,60}: $/;

/** The digits in a row a label is written before, where it says who is called: "caller id: 2125550147". */
function phoneUnder(said: string, from: number): NationalPhone | undefined {
  const digits = /^\d{8,15}(?![\p{L}\p{N}_]|[ .,-]\d)/u.exec(said.slice(from))?.[0];
  if (digits === undefined || !isAPhoneUnder(said.slice(0, from), digits)) return undefined;
  return { start: from, end: from + digits.length, digits };
}

/**
 * The phone numbers a text says to be such, by the word before them, in a
 * sentence, as a label or in the name of a key, or by the extension run into
 * them: whatever their layout, in a long text as in one of one line.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 * @param before - What stands before it: the label, or the cell, that names a
 *   number it starts with.
 */
export function phonesSaidIn(text: string, before: () => string = () => ''): NationalPhone[] {
  if (!/\d(?:[^\n\d]{0,3}\d){7}/.test(text)) return [];
  const ahead = before();
  const numbers = phonesAfterWords(ahead + text)
    .filter(({ start }) => start >= ahead.length)
    .map(({ start, end, digits }) => ({
      start: start - ahead.length,
      end: end - ahead.length,
      digits,
    }));
  const label = A_LABEL_ENDS.exec(ahead)?.[0] ?? '';
  const first = phoneUnder(label + text, label.length);
  if (first) numbers.push({ ...first, start: 0, end: first.digits.length });
  for (const { said, from, at } of labelledIn(text)) {
    const number =
      phonesAfterWords(said).find(({ start }) => start === from) ?? phoneUnder(said, from);
    if (number) numbers.push({ ...number, start: at, end: at + number.end - from });
  }
  for (const { key, keyAt, start, end } of bareValuesIn(text)) {
    const digits = text.slice(start, end);
    const isOne = isAPhoneUnder(
      key,
      digits,
      text.slice(Math.max(0, keyAt - BEFORE_ITS_KEY), keyAt),
    );
    if (isOne) numbers.push({ start, end, digits });
  }
  for (const { 0: written, index } of matchesIn(text, PAIRS_AFTER_LETTERS)) {
    if (isList(written.split(/\D/).map(Number))) continue;
    const digits = written.replace(/\D/g, '');
    numbers.push({ start: index, end: index + written.length, digits });
  }
  for (const { 0: written, index } of matchesIn(text, WITH_ITS_EXTENSION)) {
    const digits = written.replace(/\D/g, '');
    const end = index + written.length;
    const isSaid = SAYS_AN_EXTENSION.test(text.slice(end, end + 5));
    if (!isSaid && digits.length < 10 && !written.startsWith('+')) continue;
    if (NO_PHONE.test(written) || ROUND.test(written)) continue;
    if (namesACode(text.slice(Math.max(0, index - CODE_REACH), index))) continue;
    numbers.push({ start: index, end, digits });
  }
  return numbers.map((number) => withItsExtension(text, number));
}

/**
 * The phone numbers a text writes without their country code (see the module's
 * comment), in the order they stand, none over another.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 * @param field - The API name of its field, read as the word before a number
 *   no other word stands before: `Serial_Number__c`.
 */
export function nationalPhonesIn(text: string, field?: string): NationalPhone[] {
  const saidBefore = (at: number): string =>
    field !== undefined && !/\p{L}/u.test(text.slice(0, at))
      ? apiNameWords(field).join(' ')
      : text.slice(Math.max(0, at - CODE_REACH), at);
  const numbers: NationalPhone[] = phonesSaidIn(text);
  let lastEnd = -1;
  for (const run of matchesIn(text, PAIRS)) {
    const french = frenchPhones(text, run, lastEnd, saidBefore);
    lastEnd = french.at(-1)?.end ?? lastEnd;
    numbers.push(...french);
  }
  for (const pattern of LAYOUT_PATTERNS) {
    for (const { 0: written, index } of matchesIn(text, pattern)) {
      if (FOUR_PARTS.test(written)) continue;
      const said = saidBefore(index);
      if (namesACode(said) || isCompanyNumber(written, said)) continue;
      const end = index + written.length;
      const isAmount = besideItsCurrency(text.slice(0, index), text.slice(end, end + 16));
      if (isAmount && written.includes(' ')) continue;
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
    apart.push(withItsExtension(text, number));
  }
  return apart;
}
