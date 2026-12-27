/**
 * Redact, on a short text: a field of one line that a copy in the mode
 * `everything` reads for the personal data it holds, though no rule names it
 * (`shortTextsOf`).
 *
 * A short text holds codes more often than sentences: an order number of ten
 * digits, a product's reference, a barcode, a SIRET, an invoice or a build
 * number, alone or after a word that names it — "Commande 0123456789", "EAN
 * 3017620422003", "SIRET 732 829 320 00074". Read by the shapes a long text is
 * read by (`redactText`), each became a phone number, a social security
 * number or a card number. In a short text, a thing is replaced only where it
 * proves what it is, alone in the field or among other words:
 * - an email address;
 * - an IBAN whose check digits hold, run together or in groups of four;
 * - a French social security number of fifteen characters whose key holds, a
 *   US one as it is written;
 * - a card number of fifteen to nineteen digits that passes Luhn, written as
 *   a card is, what stands beside it read apart (`cardNumbersIn`);
 * - a number written after its country code, of eight digits or more, or as
 *   a phone number is dialled at home: in the groups of a country, "06 12 34
 *   56 78", "(212) 555-0123", or after a word that says phone, "Tel
 *   0612345678" (`nationalPhonesIn`);
 * - a value the run writes over on the record — a name, an email, a phone —,
 *   a phone in any layout by its last eight digits;
 * - the web address of a field the run empties, its website or a profile,
 *   whatever its protocol, `www.` and its final slash (`addressesIn`). Any
 *   other link stays whole, what it holds with it;
 * - the name of a company the record is tied to, without its legal form where
 *   the rest says no other thing (`shortNameOf`).
 * A no-break, a narrow or a thin space is read as a space, a no-break hyphen
 * as a hyphen: a card pasted from a page stayed in clear. An identifier takes
 * the token of what proved it — a card `[CARD NUMBER]`, never `[SSN]` for a
 * test Amex a long text's shapes read again as a social security number
 * without its key —; an address, a phone and a value of the record take what
 * a long text takes there (`redactText`). Anything else
 * stays as it was read: a number of any other length and layout, two numbers
 * side by side whose digits together would pass Luhn, and the name of someone
 * neither the record nor the run holds (`RunNames`). An IMEI carries a Luhn check digit by
 * construction: run together, it is replaced as a card. A number of twenty
 * digits by four whose first or last four read as an expiry or a year is
 * written as a card and its date are: where the other sixteen pass Luhn, they
 * are replaced as a card.
 *
 * Any other value the run empties is not looked for, nor one of fewer than three
 * characters: found as a word, a state or a country code — "IT", "DE", "IN" —
 * took "Head of IT" and "Directeur de la communication" for the record's. Nor
 * is a placeholder a record holds for a name — "Unknown", "N/A", "TBD",
 * "None", "Inconnu", "Non renseigné", "Non communiqué", "NC", "N/C",
 * "[not provided]" —, whatever the case, the accents and the signs around it.
 * A first or a middle name, where the value says the field it came from, is
 * looked for beside another of the record's names — "Dean Martinez",
 * "MARTINEZ, Dean", "dean.martinez", "dean.j.martinez", "Martinez (Dean)",
 * "Dean and Jane Martinez" —, where it is the whole text, a nickname, and
 * alone in a sentence with its capital where it says no other thing, "Marie
 * called" (`namesThemAlone`): a common word, "Dean" took "Dean of Students"
 * for the record's. The last name is looked for alone, whatever its case.
 */

import { cardNumbersIn } from './cardNumbersInText.js';
import { shortNamesIn } from './companyShortNames.js';
import { namesThemAlone } from './firstNameAlone.js';
import { nationalPhonesIn } from './nationalPhones.js';
import { wordsOfAFirstName } from './runNames.js';
import {
  AROUND,
  EMAIL_IN_TEXT,
  REDACTION_TOKENS,
  heldPhonesIn,
  ibansOf,
  isContactPointValue,
  isLookedForAsWritten,
  isPlaceholder,
  numbersApartFrom,
  ownDigitsOf,
  phonesOf,
  replacementOf,
  startPast,
  redactText,
  withPlainSeparators,
  withinLength,
  type KnownValue,
  type NamesAround,
  type RedactionOptions,
} from './textRedaction.js';
import { addressesIn } from './webAddresses.js';

/**
 * A French social security number of fifteen characters, its key included,
 * with or without spaces: sex, year, month, department — Corsica's 2A and 2B
 * among them —, town, order, key.
 */
const NIR_WITH_KEY =
  /(?<![\p{L}\p{N}])[1-478] ?\d{2} ?(?:0[1-9]|1[0-2]|[2-9]\d) ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3} ?\d{2}(?![\p{L}\p{N}])/gu;

/** A link: what it holds is its own. */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

/** A US social security number as it is written. */
const US_SSN = /^\d{3}-\d{2}-\d{4}$/;

/** A stretch of the text that proves to be personal data. */
interface Span {
  start: number;
  end: number;
  /**
   * The token of what proved it, for an identifier, or what the run writes
   * for the person it names: written as it is, never read again by a long
   * text's shapes. Absent for an address, a phone or a value of the record,
   * which take what a long text takes there.
   */
  token?: string;
  /** For a phone of the record's: where else it may start (`HeldPhone`). */
  starts?: readonly number[];
  /**
   * For a phone without its country code: its digits, which a long text is
   * given in its place. It reads no phone in "06/12/34/56/78" nor "12345678",
   * and gives the same number to every layout of those it reads.
   */
  digits?: string;
}

/** Whether a French social security number's key is the one its first thirteen characters give. */
function nirKeyHolds(written: string): boolean {
  const nir = written.replace(/ /g, '');
  // Corsica's departments count as 19 and 18 for the key.
  const body = nir.slice(0, 13).replace('2A', '19').replace('2B', '18');
  return 97 - Number(BigInt(body) % 97n) === Number(nir.slice(13));
}

/**
 * What proves a number someone's, if anything, but for a card's
 * (`cardNumbersIn`): written after its country code or the record's phone by
 * its last eight digits, a phone; a US social security number.
 */
function numberProof(
  number: string,
  phones: ReadonlyMap<string, string>,
): 'phone' | 'ssn' | undefined {
  const digits = number.replace(/\D/g, '');
  if (number.startsWith('+')) return digits.length >= 8 ? 'phone' : undefined;
  if (US_SSN.test(number)) return 'ssn';
  return digits.length >= 8 && phones.has(digits.slice(-8)) ? 'phone' : undefined;
}

/**
 * What is read of a value, read once: a record's values are looked for in
 * each of its texts, the same ones.
 */
function once<T extends boolean | string | RegExp>(
  read: (value: KnownValue) => T,
): (value: KnownValue) => T {
  const kept = new WeakMap<KnownValue, T>();
  return (value) => {
    const held = kept.get(value) ?? read(value);
    kept.set(value, held);
    return held;
  };
}

/**
 * A value found as whole words whatever their case, any spacing between them,
 * written as the text is read ({@link withPlainSeparators}).
 */
function wordsPattern(original: string): RegExp {
  const words = withPlainSeparators(original)
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, 'giu');
}

/**
 * The words of a field's API name that say it holds a first name, as the
 * personal data detector reads a person's name: a first name, a given name, a
 * "prénom", a "Vorname", a "voornaam" — `FirstName`, `First_Name__c`, `CustomerFirstName__c`.
 * Their plural's letter is taken with them only where it ends the word
 * ({@link pluralOf}): "Vornamen" took the N of `VornameName__c`, and the
 * field was read as a first name; what follows is read for a name.
 */
const FIRST_NAME_WORDS =
  /(first[\s_]?name|given[\s_]?name|pr[eé]nom|vorname|voorna(?:am|men))([sn]?)/giu;

/** The words of a field's API name that say it holds a middle name: `MiddleName`, `Middle_Name__c`. */
const MIDDLE_NAME_WORDS = /(middle[\s_]?name)(s?)/giu;

/**
 * Whether the letter after a word of a first name is its plural's — an S
 * after a first name, a given name or a prénom, an N after a Vorname —:
 * written in the word's case and ending it — `Prenoms`, `FirstNames`,
 * `Vornamen`, `PRENOMS` —, never the first letter of another word —
 * `VornameName__c`, `PrenomN__c` — nor a letter alone.
 *
 * @param word - The word of a first name, as written.
 * @param letter - The letter after it, if any.
 * @param after - What follows the letter.
 */
function pluralOf(word: string, letter: string, after: string): boolean {
  if (letter === '') return false;
  const expected = /^vorname$/i.test(word) ? 'n' : 's';
  if (letter.toLowerCase() !== expected) return false;
  const last = word.charAt(word.length - 1);
  const inItsCase =
    letter === letter.toLowerCase() ? last === last.toLowerCase() : word === word.toUpperCase();
  return inItsCase && !/^\p{Ll}/u.test(after);
}

/**
 * The words a field's API name may say beside those of a first name and
 * still hold one, in lower case: a role, an ordinal —
 * `Customer_First_Name__c`, `Kunde_Vorname__c`, `First_Applicant_First_Name__c`.
 * A letter alone is none: N says a nom or a Nachname, S a surname, and
 * `Prenom_N__c` kept a last name in the text. Any other word may say a name: a list of the words that do
 * is never whole, and "Patronyme", "LN" or "Alias" beside a prénom left a
 * last name of one word to the rule of a first name, which kept it in the
 * text. A number, a namespace and the suffix of a custom field say nothing.
 */
const NO_NAME_WORDS: ReadonlySet<string> = new Set([
  'customer',
  'client',
  'kunde',
  'klant',
  'conjoint',
  'contact',
  'applicant',
  'primary',
  'secondary',
  // An ordinal: what "first" said in "first name" is taken out with it.
  'first',
  'second',
]);

/**
 * The words that say which first name of the same person a field holds, in
 * lower case: `Preferred_First_Name__c`, `Prenom_d_usage__c`,
 * `Legal_First_Name__c`, `FirstNameLocal`. The person may be named by any of them.
 */
const WHICH_FIRST_NAME: ReadonlySet<string> = new Set([
  'preferred',
  'legal',
  'usual',
  'usuel',
  'usuels',
  'usage',
  'd',
  'given',
  'local',
  'informal',
]);

/**
 * Whether a field holds a first name, by its API name: one of the words of a
 * first name ({@link FIRST_NAME_WORDS}), and, those taken out with the
 * field's namespace and suffix, only words known to say no name
 * ({@link NO_NAME_WORDS}, {@link WHICH_FIRST_NAME}). In doubt, no: a value of such a field is looked
 * for alone in a short text, as in 1.90.0, and a first name of it that is a
 * common word takes "Dean of Students" for the record's again. Sync draws a
 * first name for a person's name in a field that is one, a last name for any
 * other (`syncTreatmentOf`), and reads more words so.
 *
 * @param apiName - The field's API name.
 * @param alsoNoName - Words that say no name either, in lower case. None is
 *   given to read a text: a first name of its field standing alone would stay
 *   in it.
 */
export function isFirstNameField(apiName: string, alsoNoName?: ReadonlySet<string>): boolean {
  return holdsOnly(apiName, FIRST_NAME_WORDS, alsoNoName);
}

/**
 * Whether a field's API name says a first name at all, whatever stands beside
 * — whose it is, which one —: what a made-up value is drawn as. Never what a
 * text is read by ({@link isFirstNameField}), which any other word may turn
 * into a whole name.
 *
 * @param apiName - The field's API name.
 */
export function saysFirstName(apiName: string): boolean {
  return apiName.search(FIRST_NAME_WORDS) >= 0;
}

/** Whether a first name field holds another first name of its person than their plain one ({@link WHICH_FIRST_NAME}). */
export function isOtherFirstNameField(apiName: string): boolean {
  return (
    isFirstNameField(apiName) &&
    wordsBeside(apiName, FIRST_NAME_WORDS)?.some((word) => WHICH_FIRST_NAME.has(word)) === true
  );
}

/** Whether a field's API name says, by one of `words`, what it holds, and no other name beside ({@link NO_NAME_WORDS}). */
function holdsOnly(apiName: string, words: RegExp, alsoNoName?: ReadonlySet<string>): boolean {
  return (
    wordsBeside(apiName, words)?.every(
      (word) =>
        NO_NAME_WORDS.has(word) || WHICH_FIRST_NAME.has(word) || alsoNoName?.has(word) === true,
    ) === true
  );
}

/** What a field's API name says beside one of `words`, word by word in lower case; undefined where it says none of them. */
function wordsBeside(apiName: string, words: RegExp): string[] | undefined {
  const bare = apiName.replace(/__(?:c|pc)$/i, '').replace(/^[A-Za-z0-9]+__/, '');
  const rest = bare.replace(words, (all: string, word: string, letter: string, at: number) =>
    pluralOf(word, letter, bare.slice(at + all.length)) ? ' ' : ` ${letter}`,
  );
  if (rest === bare) return undefined;
  return rest
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}]+/u)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
}

/**
 * Whether a value of the record is a first or a middle name, by the field it says it
 * came from, and of one word — "Jean-Pierre" is one. A value of several words
 * is looked for alone whatever its field's name says, as before 1.91.0: no
 * list of the words of a name is whole, and a field named with one it lacks,
 * `Prenom_Patronyme__c`, `FirstName_LN__c`, left the whole name to the rule
 * of a first name, which kept it in the text.
 */
const isGivenName = once(
  (value) =>
    value.field !== undefined &&
    (isFirstNameField(value.field) || holdsOnly(value.field, MIDDLE_NAME_WORDS)) &&
    !/\s/.test(value.original.trim()),
);

/** Whether a value is a placeholder, "Unknown" ({@link isPlaceholder}). */
const holdsPlaceholder = once(({ original }) => isPlaceholder(original));

/** The first word of a value, in lower case: a text that lacks it lacks the value. */
const firstWordOf = once(
  ({ original }) => withPlainSeparators(original).trim().split(/\s/)[0]?.toLowerCase() ?? '',
);

/** The pattern a value is looked for with as words. */
const patternOf = once(({ original }) => wordsPattern(original.trim()));

/** Whether a value holds the digits of a phone, eight or more. */
const holdsANumber = once(({ original }) => original.replace(/\D/g, '').length >= 8);

/** The particles of a name, in lower case: "Dean de Martinez", "Anna van der Berg". */
const PARTICLES = 'de|del|della|des|di|du|da|das|dos|van|von|der|den|ter|ten|zu';

/**
 * What stands between a first name and another of the record's names for the two
 * to name one person: spaces, a no-break space among them, or one sign — a
 * comma, a dot, a dash, an underscore, a slash, a bracket —, then two words
 * at most, each a middle name, an initial of either case or a particle —
 * "Dean Martinez", "MARTINEZ, Dean", "dean.martinez", "Dean J. Martinez",
 * "dean.j.martinez", "Martinez (Dean)", "Dean de Martinez". Spaces alone
 * kept "Martinez, Dean" in a sorted name and "dean" in an alias, beside the
 * last name the run drew; one word between them kept "dean" in
 * "dean.j.martinez", and a sign asked after a lower-case initial, "dean j
 * martinez".
 */
const BESIDE = new RegExp(
  String.raw`^(?:\s+|\s*[,._\-/(]\s*)` +
    String.raw`(?:(?:\p{Lu}[\p{L}'’-]*\.?|${PARTICLES})\s+|\p{L}(?:\s+|\.\s*|\s*[._\-]\s*)){0,2}$`,
  'u',
);

/** What joins the first names of a couple: "Dean and Jane Martinez", "Dean et Jane", "Dean & Jane". */
const JOIN = String.raw`(?:and|et|und|en|och|og|y|e|i|&|\+)`;

/** Between a first name and the last name of a couple, the other's: "Dean and Jane Martinez". */
const COUPLE = new RegExp(String.raw`^\s+${JOIN}\s+\p{Lu}[\p{L}'’-]*\.?\s+$`, 'u');

/**
 * A word in lower case after a first name: "Martinez, Dean of Students" names
 * a title, "Martinez, Dean and Jane" two people.
 */
const TITLE_AFTER = new RegExp(String.raw`^\s+(?!${JOIN}\s+\p{Lu})\p{Ll}`, 'u');

/** The most characters between two names that name one person: past it, nothing is read. */
const BESIDE_REACH = 160;

/**
 * Whether a first name, from `start` to `end`, stands beside one of the
 * record's names, from `from` to `to` ({@link BESIDE}). After a sign, the
 * first name followed by a word in lower case is a title, "Martinez, Dean of
 * Students", and is not one.
 */
function besideName(text: string, start: number, end: number, from: number, to: number): boolean {
  if (from >= end) {
    if (from - end > BESIDE_REACH) return false;
    const between = text.slice(end, from);
    return BESIDE.test(between) || COUPLE.test(between);
  }
  if (to > start || start - to > BESIDE_REACH) return false;
  const between = text.slice(to, start);
  return (
    BESIDE.test(between) &&
    !(/\S/.test(between) && TITLE_AFTER.test(text.slice(end, end + BESIDE_REACH)))
  );
}

/** A name of the record a first or a middle name is looked for beside. */
interface NameBeside {
  name: string;
  /** Whether it is a first or a middle name itself, which is not beside itself. */
  given: boolean;
}

/**
 * The record's names a first or a middle name is looked for beside: each
 * value of the record that is no email, no phone and no placeholder, as read
 * — one too short to be looked for itself among them, a last name "Li", a
 * middle initial "J", which name the person beside the first name all the
 * same —, and each word of three letters or more of a last name of several.
 */
function namesBeside(values: readonly KnownValue[]): NameBeside[] {
  return values
    .filter((value) => !isContactPointValue(value.original) && !holdsPlaceholder(value))
    .flatMap((value): NameBeside[] => {
      const name = value.original.trim();
      if (name === '') return [];
      if (isGivenName(value)) return [{ name, given: true }];
      // Each word of a name of several, "Martinez Garcia": "Dean Martinez" names the person.
      const words = name.split(/[\s-]+/).filter((word) => word.length >= 3);
      return [name, ...(words.length > 1 ? words : [])].map((each) => ({
        name: each,
        given: false,
      }));
    });
}

/**
 * The values of the record a short text is read for: those the run writes
 * over with a value of its own, of three characters or more, none of them a
 * placeholder ({@link isPlaceholder}).
 */
function lookedFor(values: readonly KnownValue[]): KnownValue[] {
  return values.filter((value) => {
    const original = value.original.trim();
    return (
      typeof value.masked === 'string' &&
      value.masked !== '' &&
      original.length >= 3 &&
      original !== value.masked &&
      !holdsPlaceholder(value)
    );
  });
}

/**
 * The stretches of a text that prove to be personal data, the first to start
 * winning, the longest of those.
 *
 * @param names - The record's names a first name is looked for beside ({@link namesBeside}).
 * @param field - The API name of the text's field, where the caller gives it.
 * @param run - The names of the run's other records, each written as found.
 * @param addresses - What the record holds in the fields the run empties, its web addresses among it.
 */
function provenSpans(
  text: string,
  known: readonly KnownValue[],
  names: readonly NameBeside[],
  field: string | undefined,
  run: NamesAround | undefined,
  addresses: readonly KnownValue[],
): Span[] {
  const spans: Span[] = [];
  const links = [...text.matchAll(LINK)].map((match): [number, number] => [
    match.index,
    match.index + match[0].length,
  ]);
  const inLink = (at: number): boolean => links.some(([start, end]) => at >= start && at < end);
  const add = (start: number, length: number, token?: string): void => {
    if (!inLink(start)) spans.push({ start, end: start + length, ...(token ? { token } : {}) });
  };
  for (const match of text.matchAll(EMAIL_IN_TEXT)) add(match.index, match[0].length);
  for (const value of addresses) {
    for (const [start, end] of addressesIn(text, value.original)) {
      spans.push({ start, end, token: replacementOf(value) });
    }
  }
  if (run) {
    const apart = [...spans.map(({ start, end }) => [start, end] as const), ...links];
    for (const { start, end, replacement } of run.foundIn(text, apart)) {
      spans.push({ start, end, token: replacement });
    }
  }
  const ibans = ibansOf(text);
  for (const [start, end] of ibans) add(start, end - start, REDACTION_TOKENS.iban);
  const nirs = [...text.matchAll(NIR_WITH_KEY)]
    .filter((match) => nirKeyHolds(match[0]))
    .map((match): [number, number] => [match.index, match.index + match[0].length]);
  for (const [start, end] of nirs) add(start, end - start, REDACTION_TOKENS.ssn);
  const phones = new Map<string, string>();
  const words: KnownValue[] = [];
  const givenNames: KnownValue[] = [];
  for (const value of known) {
    for (const { key, prefix } of phonesOf(value.original)) phones.set(key, prefix);
    if (!isLookedForAsWritten(value.original)) continue;
    (isGivenName(value) ? givenNames : words).push(value);
  }
  const held = heldPhonesIn(text, phones);
  const cards = cardNumbersIn(text, [...ibans, ...nirs, ...held.map(ownDigitsOf)]);
  for (const { start, end, digits } of nationalPhonesIn(text, field)) {
    if (!inLink(start)) spans.push({ start, end, digits });
  }
  for (const { start, end } of numbersApartFrom(text, { held, ibans, cards })) {
    const proof = numberProof(text.slice(start, end), phones);
    if (proof === undefined) continue;
    add(start, end - start, proof === 'phone' ? undefined : REDACTION_TOKENS[proof]);
  }
  for (const [start, end] of cards) add(start, end - start, REDACTION_TOKENS.card);
  // The record's phone whatever signs split its digits: a slash, an en dash, two spaces.
  for (const { start, starts, end } of held) spans.push({ start, end, starts });
  const lower = text.toLowerCase();
  for (const value of words) {
    if (!lower.includes(firstWordOf(value))) continue;
    for (const match of text.matchAll(patternOf(value))) add(match.index, match[0].length);
  }
  // A first or a middle name beside another of the record's names, each the
  // other's among them, or where it names the person alone: a common word —
  // "Dean" — took "Dean of Students" for the record's.
  const foundOf = (name: string): Array<[number, number]> =>
    [...text.matchAll(wordsPattern(name))].map((match) => [
      match.index,
      match.index + match[0].length,
    ]);
  const others = (givenNames.length > 0 ? names : []).map((other) => ({
    ...other,
    found: foundOf(other.name),
  }));
  for (const value of givenNames) {
    const name = value.original.trim();
    const own = name.toLowerCase();
    // A field that holds the name alone, a nickname or a name in use: the
    // person's, whatever the word.
    const whole = text.replace(AROUND, '').toLowerCase() === own;
    const readAlone = wordsOfAFirstName(name) !== undefined;
    const beside = others.flatMap((other) =>
      other.given && other.name.toLowerCase() === own ? [] : other.found,
    );
    for (const [start, end] of foundOf(name)) {
      if (
        whole ||
        beside.some(([from, to]) => besideName(text, start, end, from, to)) ||
        (readAlone && namesThemAlone(text, start, end))
      ) {
        add(start, end - start);
      }
    }
  }
  for (const company of known) {
    for (const [start, end] of company.short ? shortNamesIn(text, company.short) : []) {
      add(start, end - start, replacementOf(company));
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Span[] = [];
  let at = 0;
  for (const span of spans) {
    const start = startPast(span, at);
    if (start === undefined) continue;
    kept.push({ ...span, start });
    at = span.end;
  }
  return kept;
}

/** What a short text is redacted with: a long one's options, and the API name of its field. */
export interface ShortTextOptions extends RedactionOptions {
  /** Says a code where the text says nothing: `Serial_Number__c` (`nationalPhonesIn`). */
  field?: string;
}

/**
 * A short text with the personal data it proves to hold replaced, and the
 * rest as it was read (see the module's comment). Given its field's length,
 * the redacted text is held to it.
 *
 * @returns The text itself when nothing in it is replaced.
 */
export function redactShortText(text: string, options: ShortTextOptions): string {
  if (text.trim() === '') return text;
  const { names } = options;
  const known = lookedFor([...(options.known ?? []), ...(names?.companies ?? [])]);
  // Read with its spaces and hyphens written as such, one character for one:
  // a card or an IBAN pasted with no-break spaces stayed in clear.
  const spans = provenSpans(
    withPlainSeparators(text),
    known,
    namesBeside(options.known ?? []),
    options.field,
    names,
    options.addresses ?? [],
  );
  if (spans.length === 0) return text;
  const { digest } = options;
  let numbers: KnownValue[] | undefined;
  let redacted = '';
  let at = 0;
  for (const { start, end, token, digits } of spans) {
    const read = digits === undefined ? text.slice(start, end) : `+${digits}`;
    // The token of what proved it; or what a long text takes there: an
    // address or a number of the run's own, or what the run wrote over the
    // record's value. A number is given the values that hold one alone: every
    // name of the record was looked for in the digits of each phone.
    const values = digits === undefined ? known : (numbers ??= known.filter(holdsANumber));
    redacted += text.slice(at, start) + (token ?? redactText(read, { known: values, digest }));
    at = end;
  }
  redacted += text.slice(at);
  const held = withinLength(redacted, options.length);
  return held === text ? text : held;
}
