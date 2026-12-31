/**
 * Where the card numbers of a text stand, for what takes them out of it: a
 * long text (`redactText`) and a field of one line (`redactShortText`).
 *
 * A card proves itself by its digits, fifteen to nineteen of them that pass
 * Luhn, and by the way it is written: run together, or in a card's groups,
 * four by four or an Amex's four, six and five. Read with what stands beside
 * it as one number — a date, another card, a phone —, those digits prove
 * nothing, and the card was left whole in the text.
 *
 * One number in ten passes Luhn. Its first digits must also be those a card
 * is given somewhere ({@link mayBeIssued}), unless the text says a card just
 * before it: an order number, a parcel's or an IMEI, which carries a Luhn
 * digit by construction, starts so less than half of the time. Where a card is
 * written as cards are not usually — its groups split by a slash, a tab or two
 * spaces, run into the word before it or into letters after it,
 * "4111111111111111EUR" — or stands beside anything else than its date and its
 * cryptogram, they must be those of an issuer known in most countries
 * ({@link hasAnIssuer}): a row of years, "2021 / 2022 / 2023 / 2024", is no
 * card.
 *
 * A number the text names an IMEI is none, and neither are two numbers side by
 * side, "5500 0012 / 3400 0000", a sign that sets things apart between groups
 * a space splits. A bare number of sixteen digits that passes Luhn and starts
 * as an issuer's is taken for a card, a reference one time in ten: nothing in
 * the text tells the two apart, and left, it would leave a card readable.
 */

import { passesLuhn } from '../../core/precheck/paymentIdentifiers.js';
import { TO_THE_CODE } from './codeWords.js';
import { matchesIn } from './textReading.js';

/**
 * A number as a text writes one: digits with a space, a dot or a dash between
 * them, a leading `+`, an area code in brackets. It ends at a letter, so the
 * digits of a record id are not one.
 */
export const NUMBER_IN_TEXT =
  /(?<![\p{L}\p{N}+])(?:\+ ?)?(?:\(\d{1,4}\) ?)?\d(?:[ .-]?\d|[ .-]?\(\d{1,4}\)[ .-]?\d)*(?![\p{L}\p{N}])/gu;

/**
 * A US social security number among other numbers, a space or a bracket
 * apart: joined to more digits by a sign, it is a part of theirs.
 */
export const US_SSN_AMONG = /(?<![\d.-])\d{3}-\d{2}-\d{4}(?![.-]?\d)/g;

/** Digits with up to three signs between each two of them: "4111 / 1111 / 1111 / 1111". */
const DIGITS_AND_SIGNS = /(?<![\p{N}+])\d(?:[ \t./()\-\u2013]{0,3}\d)*/gu;

/** The one sign that stands between two groups of a card as cards are written. */
const USUAL_SIGN = /^[ .-]$/;

/**
 * The words a card number is run into, "Nº4111 1111 1111 1111", "CB4111…":
 * after any other letters, digits are a code's.
 */
const CARD_WORD_BEFORE =
  /(?<!\p{L})(?:(?:credit|kredit)?(?:card|karte)|carte|carta|cart[aã]o|tarjeta|cb|cc|visa|mastercard|maestro|amex|n[°ºo]|nr|num(?:[eé]ro)?)$/iu;

/** How far before a number those words are looked for. */
const WORD_LOOKBACK = 16;

/** The words a card number runs into: its expiry's, its cryptogram's. */
const CARD_WORD_AFTER = /^(?:exp|cv[vc])/i;

/**
 * Letters alone up to a space or a sign, a currency's among them, "EUR":
 * where digits come after them, "A7B2", the whole is a code.
 */
const LETTERS_ALONE = /^\p{L}+(?![\p{L}\p{N}])/u;

/** How far after a number those letters are read. */
const LETTERS_LOOKAHEAD = 24;

/** The most and the fewest digits a card number has, as this module proves one. */
const CARD_MOST_DIGITS = 19;
const CARD_FEWEST_DIGITS = 15;

/**
 * The first digits, and the count of them, of the cards issuers give: Visa,
 * Mastercard, American Express, then Discover, UnionPay, JCB, Maestro, RuPay
 * and Mir.
 */
const ISSUERS: readonly RegExp[] = [
  /^4(?:\d{15}|\d{18})$/,
  /^(?:5[1-5]\d{2}|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)\d{12}$/,
  /^3[47]\d{13}$/,
  /^(?:6011|60|62|64[4-9]|65|352[89]|35[3-8]\d|50(?:18|20|38)|5[68]|6304|6759|676[1-3]|220[0-4])\d+$/,
];

/** Whether digits start, and count, as a card an issuer gives. */
function hasAnIssuer(digits: string): boolean {
  if (digits.length === 15) return ISSUERS[2].test(digits);
  return ISSUERS.some((issuer) => issuer.test(digits));
}

/**
 * The first digits of the other cards of fifteen digits: the airlines' (UATP),
 * and those JCB and enRoute gave.
 */
const FIFTEEN_DIGITS = /^(?:1|2014|2131|2149)/;

/**
 * The first digits of every other card of sixteen to nineteen: the rest of
 * what banks give, 5 but the 51 to 55 of sixteen digits and all of 6, Diners
 * and JCB, a fuel card's 7, a country's own from 9 — Troy, Humo, Mada, BC
 * Card —, and those a country gives under another digit: BORICA, Carnet,
 * Tarjeta Shopping, Hipercard, RuPay, UzCard, GPN.
 */
const OTHER_CARDS =
  /^(?:1946|220[0-5]|2799|2869|30[0-5]|3095|3[689]|3841|5[06-9]|6|7|8[12]|8600|9)/;

/** A Diners card of fourteen digits, four, six and four: run together, they are a SIRET's as often. */
const DINERS = /^3(?:0[0-5]|095|[689])\d+$/;

/**
 * Whether digits start as a card given anywhere: asked of a number written as
 * cards usually are, which nothing else says to be one.
 */
function mayBeIssued(digits: string): boolean {
  if (hasAnIssuer(digits)) return true;
  return (digits.length === CARD_FEWEST_DIGITS ? FIFTEEN_DIGITS : OTHER_CARDS).test(digits);
}

/**
 * A word that says a card, up to a few words before the number: "Card on
 * file: 4111…", "carte bancaire n° 4111…". Not that of a phone or a camera.
 */
const SAYS_A_CARD =
  /(?<!\p{L})(?:(?:credit|debit|bank|kredit|giro|scheck)?(?:cards?|karten?(?:nummer|nr)?)|cartes?|carta|cart[aã]o|tarjeta|cb|cc|visa|mastercard|maestro|amex|american express|diners)(?!\p{L})(?![\s-]*(?:sim|sd)(?!\p{L}))[^\d\n]{0,30}$/iu;

/** The word that names a device's number, just before it: "IMEI: 35…", "IMEI 2: 35…". */
const NAMES_AN_IMEI = new RegExp(String.raw`(?<!\p{L})imei(?:\/meid)?\s?[12]?${TO_THE_CODE}`, 'iu');

/** The word that names a company's place of business, just before its number of fourteen digits. */
const NAMES_A_SIRET = new RegExp(String.raw`(?<!\p{L})siret${TO_THE_CODE}`, 'iu');

/** How far before a number the words that name it are looked for. */
const NAME_LOOKBACK = 56;

/**
 * Whether the text names a number a device's or a company's just before it,
 * and the number is one: fifteen digits an American Express does not start
 * with, or the fourteen of a SIRET. An American Express typed after "IMEI" is
 * still one.
 *
 * @param before - The text that ends where the number starts.
 */
export function isNamedNoCard(before: string, digits: string): boolean {
  if (digits.length === CARD_FEWEST_DIGITS) return !AMEX.test(digits) && NAMES_AN_IMEI.test(before);
  return digits.length === 14 && NAMES_A_SIRET.test(before);
}

/**
 * A number the text names an IBAN, its country and its check digits before it
 * or not: "IBAN FR76 3000…". Where the digits after it are taken for a card,
 * they are written as what the text says they are.
 */
const NAMES_AN_IBAN = new RegExp(
  String.raw`(?<!\p{L})iban${TO_THE_CODE.replace(/\$$/, '')}(?:\p{L}{2}\d{2}\s?(?:\p{L}{4}\s?)?)?$`,
  'iu',
);

/** Whether the text that ends where a number starts names it an IBAN. */
export function isNamedAnIban(text: string, start: number): boolean {
  return NAMES_AN_IBAN.test(text.slice(Math.max(0, start - NAME_LOOKBACK), start));
}

/**
 * The most digits a date and a cryptogram written beside a card hold: "12 27
 * 123", "12 2027", "12-2027 123".
 */
const BESIDE_A_CARD_DIGITS = 9;

/** Four digits as a date writes them beside a card: an expiry run together, "1227", or a year, "2027". */
const DATE_OF_FOUR = /^(?:(?:0[1-9]|1[0-2])\d{2}|(?:19|20)\d{2})$/;

/** Four years in a row, "2023 2024 2025 2026", which pass Luhn as often as any digits. */
const YEARS = /^(?:(?:19|20)\d{2}){4}$/;

/** An Amex's number: fifteen digits from 34 or 37. Its cryptogram has four digits. */
const AMEX = /^3[47]\d{13}$/;

/** A group of digits: where it starts and ends in the text. */
type Group = readonly [number, number];

/** Groups written as a card that pass Luhn, by the first and the last of them. */
interface Run {
  first: number;
  last: number;
  digits: string;
  /** Whether its first digits and their count are an issuer's. */
  issued: boolean;
}

/** A sign that sets two things apart, where a space splits their digits: "5500 0012 / 3400 0000". */
const SETS_APART = /[\t/\u2013]|\s-\s/;

/**
 * Whether a number read alone, by its shape, is a card: fifteen digits to
 * nineteen that pass Luhn, in a card's groups, that start as one given
 * somewhere or that the text says one. In other groups, "378282 246310005", it
 * is one by an Amex's digits, or by a card's after the word that says one:
 * such a number leaves the text in any case, and would leave a made-up phone.
 *
 * @param before - The text that ends where the number starts.
 */
export function readsAsACard(number: string, before: string): boolean {
  const groups = number.match(/\d+/g) ?? [];
  const digits = groups.join('');
  if (digits.length < CARD_FEWEST_DIGITS || digits.length > CARD_MOST_DIGITS) return false;
  if (!passesLuhn(digits)) return false;
  if (writtenAsACard(groups.map((group) => group.length))) {
    return mayBeIssued(digits) || SAYS_A_CARD.test(before);
  }
  return AMEX.test(digits) || (mayBeIssued(digits) && SAYS_A_CARD.test(before));
}

/** Whether groups of these lengths are a card's: run together, four by four, or an Amex's four, six and five, a Diners' four. */
function writtenAsACard(lengths: readonly number[]): boolean {
  if (lengths.length === 1) return true;
  if (lengths.length === 3) {
    return lengths[0] === 4 && lengths[1] === 6 && (lengths[2] === 5 || lengths[2] === 4);
  }
  return (
    (lengths.length === 4 || lengths.length === 5) &&
    lengths.slice(0, -1).every((length) => length === 4) &&
    lengths[lengths.length - 1] <= 4
  );
}

/**
 * Every run of groups written as a card that passes Luhn, whatever stands
 * beside it: two numbers side by side, "Lot 20241105 0001234509", make none.
 *
 * @param glued - Whether the first group is run into a word that says a card.
 * @param lettered - Whether the last one runs into letters: a card that ends
 *   there is one an issuer gives.
 * @param others - The groups of other numbers ({@link groupsOfOthers}).
 */
function runsOf(
  text: string,
  groups: readonly Group[],
  glued: boolean,
  lettered: boolean,
  others: ReadonlyMap<number, boolean>,
): Run[] {
  const runs: Run[] = [];
  for (let first = 0; first < groups.length; first++) {
    const [start, startEnd] = groups[first];
    if (others.get(start)) continue;
    // A card starts with a group of four, or is one group run together.
    const run = startEnd - start;
    if (run !== 4 && (run < CARD_FEWEST_DIGITS || run > CARD_MOST_DIGITS)) continue;
    let digits = '';
    const lengths: number[] = [];
    const signs: string[] = [];
    let usual = !(glued && first === 0);
    let says: string | undefined;
    const before = (): string => (says ??= text.slice(Math.max(0, start - NAME_LOOKBACK), start));
    for (let last = first; last < groups.length; last++) {
      const [from, to] = groups[last];
      digits += text.slice(from, to);
      if (digits.length > CARD_MOST_DIGITS) break;
      lengths.push(to - from);
      if (last > first) {
        const sign = text.slice(groups[last - 1][1], from);
        signs.push(sign);
        usual &&= USUAL_SIGN.test(sign);
      }
      if (digits.length < CARD_FEWEST_DIGITS && !(lengths.length === 3 && DINERS.test(digits))) {
        continue;
      }
      if (last + 1 < groups.length && others.get(groups[last + 1][0])) continue;
      if (!writtenAsACard(lengths) || !passesLuhn(digits)) continue;
      const issued = hasAnIssuer(digits);
      const apart = signs.filter((sign) => SETS_APART.test(sign)).length;
      if (apart > 0 && apart < signs.length && !SAYS_A_CARD.test(before())) continue;
      if (!issued) {
        const plain = usual && !(lettered && last === groups.length - 1) && !YEARS.test(digits);
        if (!plain || isNamedNoCard(before(), digits)) continue;
        // Split by one sign alone, as a card's groups are: two are two numbers'.
        const oneSign = signs.every((sign) => sign === signs[0]);
        if (!(mayBeIssued(digits) && oneSign) && !SAYS_A_CARD.test(before())) continue;
      }
      runs.push({ first, last, digits, issued });
    }
  }
  return runs;
}

/**
 * Whether the groups beside a card, up to another card, are written as a
 * date, an expiry and a cryptogram are: nine digits at most, in groups of two
 * at most but for one of four that reads as an expiry or a year
 * ({@link DATE_OF_FOUR}) and one of three, a cryptogram — four beside an
 * Amex, whatever they read as: "12/27", "12 2027", "1227 123", "12-2027
 * 123", "2027", "3782 822463 10005 5678".
 */
function besideItsDate(text: string, neighbours: readonly Group[], amex: boolean): boolean {
  let digits = 0;
  let dates = 0;
  let cryptograms = 0;
  for (const [from, to] of neighbours) {
    const length = to - from;
    digits += length;
    if (length > 4 || digits > BESIDE_A_CARD_DIGITS) return false;
    if (length === 3) {
      if (++cryptograms > 1) return false;
    } else if (length === 4) {
      if (dates === 0 && DATE_OF_FOUR.test(text.slice(from, to))) dates++;
      else if (amex && cryptograms === 0) cryptograms++;
      else return false;
    }
  }
  return true;
}

/**
 * Whether the groups of four that run on from a card, before it and after it,
 * leave it one: none, or a single one that reads as a date, an Amex's
 * cryptogram, or a group of four and no more after sixteen digits, "4111 1111
 * 1111 1111 6855", which one reference of twenty digits in forty begins with
 * and a card left whole costs more than. A longer reference by four of which
 * sixteen digits pass Luhn, as one run in ten does, "7656 5018 0921 7168 7108
 * 5706", and a French account number by four, are longer numbers, not a card
 * beside another. Those before
 * the card that another group starts are that number's, "123-45-6789 4111
 * 1111 1111 1111"; so is the last one after it, before a group of another
 * length, "4111 1111 1111 1111 0171 7654309", unless the text's number ends
 * there with a shorter group, as an account number by four does.
 *
 * @param before - The groups before the card, the nearest first.
 * @param digits - The card's.
 */
function endsTheFours(
  text: string,
  before: readonly Group[],
  after: readonly Group[],
  digits: string,
): boolean {
  const amex = AMEX.test(digits);
  const firstSixteen = digits.length === 16 && before.length === 0 && after.length === 1;
  const lengthOf = ([from, to]: Group): number => to - from;
  const foursOf = (side: readonly Group[]): string[] => {
    const other = side.findIndex((group) => lengthOf(group) !== 4);
    return side
      .slice(0, other === -1 ? side.length : other)
      .map(([from, to]) => text.slice(from, to));
  };
  const ahead = foursOf(before);
  const behind = foursOf(after);
  const next = after.at(behind.length);
  if (next !== undefined && (lengthOf(next) > 4 || behind.length + 1 < after.length)) behind.pop();
  const fours = [...(ahead.length < before.length ? [] : ahead), ...behind];
  return (
    fours.length === 0 ||
    (fours.length === 1 && (amex || firstSixteen || DATE_OF_FOUR.test(fours[0])))
  );
}

/** How many groups beside a card are read: past them, they are no date's. */
const NEIGHBOURS_READ = BESIDE_A_CARD_DIGITS + 1;

/**
 * The cards among the groups of one number, or of numbers joined by signs:
 * each run of them written as a card ({@link runsOf}) that stands beside its
 * date and its cryptogram, beside another card, or, its first digits an
 * issuer's, beside anything but more groups of four ({@link endsTheFours}).
 *
 * Runs that overlap are taken as one, but for one no issuer gives that
 * overlaps one an issuer does: a year before a card, "2028 4111 1111 1111
 * 1111", passes Luhn with the card's first groups one time in ten, and is
 * the text's.
 *
 * @returns Where each card starts and ends in the text, in order.
 */
function cardsAmong(
  text: string,
  groups: readonly Group[],
  glued: boolean,
  lettered: boolean,
  others: ReadonlyMap<number, boolean>,
): Group[] {
  const runs = runsOf(text, groups, glued, lettered, others);
  if (runs.length === 0) return [];
  // A group another card holds is no neighbour of a run it does not overlap:
  // two cards one after the other. Per group, the latest start and the
  // earliest end of the runs that hold it.
  const latestStart = groups.map(() => -1);
  const earliestEnd = groups.map(() => groups.length);
  for (const { first, last } of runs) {
    for (let at = first; at <= last; at++) {
      latestStart[at] = Math.max(latestStart[at], first);
      earliestEnd[at] = Math.min(earliestEnd[at], last);
    }
  }
  const kept = runs.filter(({ first, last, digits, issued }) => {
    let before: Group[] = [];
    for (let at = first - 1; at >= 0 && before.length < NEIGHBOURS_READ; at--) {
      if (others.has(groups[at][0])) break;
      if (earliestEnd[at] < first) {
        // Between two cards, the date and the cryptogram are the first one's.
        if (besideItsDate(text, before, true)) before = [];
        break;
      }
      before.push(groups[at]);
    }
    const after: Group[] = [];
    for (let at = last + 1; at < groups.length && after.length < NEIGHBOURS_READ; at++) {
      if (latestStart[at] > last || others.has(groups[at][0])) break;
      after.push(groups[at]);
    }
    return (
      besideItsDate(text, [...before, ...after], AMEX.test(digits)) ||
      (issued && endsTheFours(text, before, after, digits))
    );
  });
  const issued = kept.filter((run) => run.issued);
  const cards: Array<[number, number]> = [];
  let next = 0;
  for (const run of kept) {
    if (!run.issued) {
      while (next < issued.length && issued[next].last < run.first) next++;
      if (next < issued.length && issued[next].first <= run.last) continue;
    }
    const [start] = groups[run.first];
    const [, end] = groups[run.last];
    const previous = cards[cards.length - 1];
    if (previous !== undefined && start < previous[1]) previous[1] = Math.max(previous[1], end);
    else cards.push([start, end]);
  }
  return cards;
}

/** The groups of digits of a stretch of the text. */
function groupsOf(start: number, written: string): Group[] {
  return [...written.matchAll(/\d+/g)].map((group): Group => [
    start + group.index,
    start + group.index + group[0].length,
  ]);
}

/** A card with the brackets that open and close within it: "(4111) 1111 1111 1111". */
function withItsBrackets(text: string, [start, end]: Group): Group {
  const written = text.slice(start, end);
  const opened = written.lastIndexOf('(');
  const closed = written.indexOf(')');
  return [
    closed !== -1 && !written.slice(0, closed).includes('(') && text.charAt(start - 1) === '('
      ? start - 1
      : start,
    opened !== -1 && !written.slice(opened).includes(')') && text.charAt(end) === ')'
      ? end + 1
      : end,
  ];
}

/**
 * The groups of digits of numbers proved to be no card's, by where each
 * starts, and whether it goes on with the number of the one before it. A card
 * neither starts at one that does nor ends just before one: read with the
 * first three digits of a social security number, nineteen digits pass Luhn
 * one time in ten, and the rest of that number was left in the text. None
 * is a card's neighbour: after an IBAN written by four, a card was read as
 * more of its groups, and left.
 */
function groupsOfOthers(text: string, numbers: readonly Group[]): Map<number, boolean> {
  const groups = new Map<number, boolean>();
  for (const [start, end] of numbers) {
    groupsOf(start, text.slice(start, end)).forEach(([group], at) => {
      groups.set(group, at > 0 || groups.get(group) === true);
    });
  }
  return groups;
}

/**
 * Where the card numbers of a text stand, start and end, in order and never
 * overlapping (see the module's comment).
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 * @param proven - The numbers the caller proved to be something else, start
 *   and end: an IBAN, the record's phone. A card holds one whole or none of
 *   it, as it does a US social security number.
 */
export function cardNumbersIn(text: string, proven: readonly Group[] = []): Group[] {
  const others = groupsOfOthers(text, [
    ...proven,
    ...[...matchesIn(text, US_SSN_AMONG)].map((ssn): Group => [
      ssn.index,
      ssn.index + ssn[0].length,
    ]),
  ]);
  const found: Group[] = [];
  // As a number is usually written, then with any signs between its groups:
  // read by the second alone, a card before a bracket or a dash with more
  // digits behind, "4111 1111 1111 1111 (5678 1234)", would be left.
  for (const match of matchesIn(text, NUMBER_IN_TEXT)) {
    if (match[0].startsWith('+')) continue;
    found.push(...cardsAmong(text, groupsOf(match.index, match[0]), false, false, others));
  }
  for (const match of matchesIn(text, DIGITS_AND_SIGNS)) {
    const groups = groupsOf(match.index, match[0]);
    // Run into a letter, the first group and the last are a code's, but for a
    // card's own words, and for letters alone after a card an issuer gives.
    const [start] = groups[0];
    const glued = /\p{L}/u.test(text.charAt(start - 1));
    const named =
      glued && CARD_WORD_BEFORE.test(text.slice(Math.max(0, start - WORD_LOOKBACK), start));
    if (glued && !named) groups.shift();
    const end = match.index + match[0].length;
    const after = text.slice(end, end + LETTERS_LOOKAHEAD);
    const lettered = /^[\p{L}\p{N}]/u.test(after) && !CARD_WORD_AFTER.test(after);
    if (lettered && !LETTERS_ALONE.test(after)) groups.pop();
    found.push(...cardsAmong(text, groups, named, lettered, others));
  }
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const cards: Array<[number, number]> = [];
  for (const [start, end] of found) {
    const previous = cards[cards.length - 1];
    if (previous !== undefined && start < previous[1]) previous[1] = Math.max(previous[1], end);
    else cards.push([start, end]);
  }
  return cards.map((card) => withItsBrackets(text, card));
}
