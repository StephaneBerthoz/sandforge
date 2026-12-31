/**
 * The bank accounts a text holds, however they are typed: an IBAN in lower
 * case, with dashes, or in other groups than four; a French RIB, its bank, its
 * branch, its account and its key; and the same with a figure wrong or left
 * out, right after the word that names them.
 *
 * Read by the shape of an IBAN on paper alone, capitals in groups of four,
 * another was left in clear, or read as a phone up to its first letter: "IBAN
 * FR14 +33639981288 0500013M026 06". Each is read whole here, from its first
 * character to its last, or not at all.
 *
 * What proves one is what it carries: as many characters as its country gives
 * an IBAN, and check digits that hold (`paymentIdentifiers`); the key of a RIB.
 * A product's code of the same shape stays.
 *
 * Pure: a text in, where its accounts stand out. What replaces them and what
 * looks for those left read them here.
 */

import { IBAN_LENGTHS, ibanLengthAt } from '../../core/precheck/paymentIdentifiers.js';
import { uuidsIn } from './machineIdsInText.js';
import { matchesIn } from './textReading.js';

/** An account of a text, and what it is written as. */
export interface BankAccount {
  start: number;
  end: number;
  kind: 'iban' | 'account';
}

/** What may stand between two characters of an account, one at most. */
const SEPARATOR = /[ ./\u2013-]/;
const LETTER_OR_DIGIT = /[a-z\d]/i;

/** The characters of an account typed from `at`, as many as `length`, and where they end; undefined where they are fewer. */
function charactersFrom(
  text: string,
  at: number,
  length: number,
): { compact: string; end: number } | undefined {
  let compact = '';
  let end = at;
  while (compact.length < length) {
    if (compact !== '' && SEPARATOR.test(text.charAt(end))) end++;
    const char = text.charAt(end);
    if (!LETTER_OR_DIGIT.test(char)) return undefined;
    compact += char;
    end++;
  }
  return { compact: compact.toUpperCase(), end };
}

/** Whether what ends there is no part of a longer word or number. */
const endsAt = (text: string, end: number): boolean => !/[\p{L}\p{N}]/u.test(text.charAt(end));

/**
 * Where an IBAN may start: two letters and two digits, after no letter nor
 * digit but those of its own word, "IBANFR14", or of a line's end as JSON
 * writes one, "\\nFR14".
 */
const IBAN_START =
  /(?<=(?<![\p{L}\p{N}])iban|\\[nrt]|(?<![\p{L}\p{N}]))[a-z]{2}\d{2}(?=[ ./\u2013-]?[a-z\d])/giu;

/** The fewest digits past its first four characters: "at20 hours a day for each" has none. */
const LEAST_DIGITS = 8;
/** A bank's letters, once: a group of them alone. */
const A_GROUP_OF_LETTERS = /(?:^|[ ./\u2013-])[a-z]+(?=[ ./\u2013-]|$)/gi;

/** The groups of a UUID before one of four that starts as an IBAN does, "550e8400-e29b-ad12-…". */
const WITHIN_A_UUID = /(?<![\p{L}\p{N}])[\da-f]{8}-(?:[\da-f]{4}-){0,2}$/iu;
const UUID_REACH = 24;

/** Where the IBAN that starts at `at` ends, its check digits holding; undefined where none does. */
function endOfAnIban(text: string, at: number): number | undefined {
  // As a bank writes it on paper: a word may be typed right after it.
  const onPaper = ibanLengthAt(text.slice(at, at + LONGEST * 2));
  if (onPaper !== undefined) return at + onPaper;
  if (WITHIN_A_UUID.test(text.slice(Math.max(0, at - UUID_REACH), at))) return undefined;
  const length = IBAN_LENGTHS[text.slice(at, at + 2).toUpperCase()];
  if (length === undefined) return undefined;
  const read = charactersFrom(text, at, length);
  if (!read || !endsAt(text, read.end) || ibanLengthAt(read.compact) === undefined) {
    return undefined;
  }
  const written = text.slice(at + 4, read.end);
  if (written.replace(/\D/g, '').length < LEAST_DIGITS) return undefined;
  return (written.match(A_GROUP_OF_LETTERS) ?? []).length <= 1 ? read.end : undefined;
}

/** The most characters an IBAN has, and the fewest one typed short is read with after its word. */
const LONGEST = 34;
const FEWEST = 12;

/** The word that names an account, and what stands between it and the account. */
const NAMES_ONE =
  /(?<![\p{L}\p{N}])(iban|rib|bban|relev[eé] d['\u2019]identit[eé] bancaire)(?![\p{L}])(?:[\s|"'.:=#(*_>\u2013-]|(?:n[°ºo]|nr|no|number|num[eé]ro|n[uú]mero|nummer|bic|is|est|ist|es|é|è|le|der|die)(?![\p{L}])){0,10}/giu;

/** A date after that word, "IBAN 12/03/2026 1030", is no account. */
const A_DATE =
  /^(?:(?:19|20)\d{2}[ ./-]\d{1,2}|\d{1,2}[ ./-]\d{1,2})[ ./-](?:(?:19|20)?\d{2})(?!\d)/;
const DATE_REACH = 12;

/** A group of an account: letters and digits, a digit among them, or a bank's four letters. */
const GROUP = /(?:(?=[a-z\d]*\d)[a-z\d]+|[A-Z]{4}(?=[ .-][\dA-Z]*\d))/iy;

/**
 * Where an account typed with a figure wrong, or cut short, ends after the
 * word that names it: at the length its country gives it, or with its last
 * group of digits.
 */
function endOfANamed(text: string, at: number): number | undefined {
  const length = IBAN_LENGTHS[text.slice(at, at + 2).toUpperCase()];
  if (length !== undefined && /^\d{2}/.test(text.slice(at + 2))) {
    const read = charactersFrom(text, at, length);
    if (read && endsAt(text, read.end) && read.compact.replace(/\D/g, '').length > LEAST_DIGITS) {
      return read.end;
    }
  }
  if (A_DATE.test(text.slice(at, at + DATE_REACH))) return undefined;
  let end = at;
  let next = at;
  let characters = 0;
  for (;;) {
    GROUP.lastIndex = next;
    const group = GROUP.exec(text)?.[0].length ?? 0;
    if (group === 0 || characters + group > LONGEST || !endsAt(text, next + group)) break;
    characters += group;
    end = next + group;
    if (!SEPARATOR.test(text.charAt(end))) break;
    next = end + 1;
  }
  return characters >= FEWEST ? end : undefined;
}

/** The characters of a RIB: a bank and a branch of five digits, an account of eleven letters and digits, a key of two. */
const RIB_LENGTH = 23;
const RIB = /^\d{10}[A-Z\d]{11}\d{2}$/;
const RIB_START = /(?<![\p{L}\p{N}]|\d[ ./-])\d{5}[ ./-]?\d{5}[ ./-]?(?=[a-z\d])/giu;

/** What each letter of an account counts for in the key of its RIB: A and J 1, B, K and S 2, up to I, R and Z 9. */
const ribDigit = (letter: string): string => {
  const place = letter.charCodeAt(0) - 65;
  return String(((place + (place > 17 ? 1 : 0)) % 9) + 1);
};

/** Whether the key of a RIB is the one its first characters give. */
function ribKeyHolds(compact: string): boolean {
  const [bank, branch, account, key] = [
    compact.slice(0, 5),
    compact.slice(5, 10),
    compact.slice(10, 21).replace(/[A-Z]/g, ribDigit),
    compact.slice(21),
  ].map(Number);
  return 97 - ((89 * bank! + 15 * branch! + 3 * account!) % 97) === key;
}

/** Where the RIB that starts at `at` ends; undefined where none does. */
function endOfARib(text: string, at: number, isNamed: boolean): number | undefined {
  const read = charactersFrom(text, at, RIB_LENGTH);
  if (!read || !RIB.test(read.compact) || !endsAt(text, read.end)) return undefined;
  return isNamed || ribKeyHolds(read.compact) ? read.end : undefined;
}

/**
 * The bank accounts of a text (see the module's comment), in the order they
 * stand, none over another.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 * @param before - What stands before it, which may name an account it starts with.
 */
export function bankAccountsIn(text: string, before: () => string = () => ''): BankAccount[] {
  if (!/\d{4}/.test(text) && !/\d{2}[ ./-]\d{2}/.test(text)) return [];
  const found: BankAccount[] = [];
  let past = 0;
  for (const { index } of matchesIn(text, IBAN_START)) {
    if (index < past) continue;
    const end = endOfAnIban(text, index);
    if (end === undefined) continue;
    found.push({ start: index, end, kind: 'iban' });
    past = end;
  }
  past = 0;
  for (const { index } of matchesIn(text, RIB_START)) {
    if (index < past) continue;
    const end = endOfARib(text, index, false);
    if (end === undefined) continue;
    found.push({ start: index, end, kind: 'account' });
    past = end;
  }
  // A UUID may start as one, "ee203c05-77de-403a-9716-…", its check digits right by chance.
  const ids = found.length > 0 ? uuidsIn(text) : [];
  if (ids.length > 0) {
    const isInOne = ({ start }: BankAccount): boolean =>
      ids.some(([from, to]) => start >= from && start < to);
    found.splice(0, found.length, ...found.filter((account) => !isInOne(account)));
  }
  const ahead = before();
  const read = ahead + text;
  for (const { 0: said, 1: word, index } of matchesIn(read, NAMES_ONE)) {
    const at = index + said.length;
    if (at < ahead.length) continue;
    const isARib = word!.toLowerCase() !== 'iban';
    const end = (isARib ? endOfARib(read, at, true) : undefined) ?? endOfANamed(read, at);
    if (end === undefined) continue;
    const kind = isARib && !/^[a-z]{2}\d{2}/i.test(read.slice(at)) ? 'account' : 'iban';
    found.push({ start: at - ahead.length, end: end - ahead.length, kind });
  }
  // The surest where two start at one place: they were read first.
  found.sort((a, b) => a.start - b.start);
  let at = 0;
  return found.filter(({ start, end }) => {
    if (start < at) return false;
    at = end;
    return true;
  });
}
