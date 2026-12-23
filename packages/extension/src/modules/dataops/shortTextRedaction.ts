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
 * - a number written after its country code, of eight digits or more;
 * - a value the run writes over on the record — a name, an email, a phone —,
 *   a phone in any layout by its last eight digits.
 * A no-break, a narrow or a thin space is read as a space, a no-break hyphen
 * as a hyphen: a card pasted from a page stayed in clear. An identifier takes
 * the token of what proved it — a card `[CARD NUMBER]`, never `[SSN]` for a
 * test Amex a long text's shapes read again as a social security number
 * without its key —; an address, a phone and a value of the record take what
 * a long text takes there (`redactText`). Anything else
 * stays as it was read: a number of any other length and layout, two numbers
 * side by side whose digits together would pass Luhn, and the name of someone
 * the record does not hold. An IMEI carries a Luhn check digit by
 * construction: run together, it is replaced as a card. A number of twenty
 * digits by four whose first or last four read as an expiry or a year is
 * written as a card and its date are: where the other sixteen pass Luhn, they
 * are replaced as a card.
 *
 * A value the run empties is not looked for, nor one of fewer than three
 * characters: found as a word, a state or a country code — "IT", "DE", "IN" —
 * took "Head of IT" and "Directeur de la communication" for the record's. Nor
 * is a placeholder a record holds for a name — "Unknown", "N/A", "TBD",
 * "None", "Inconnu", "Non renseigné", "Non communiqué", "NC", "N/C",
 * "[not provided]" —, whatever the case, the accents and the signs around it.
 * A first or a middle name, where the value says the field it came from, is
 * looked for only beside another of the record's names — "Dean Martinez",
 * "MARTINEZ, Dean", "dean.martinez", "dean.j.martinez", "Martinez (Dean)",
 * "Dean and Jane Martinez" — or where it is the whole text, a nickname: alone
 * in a sentence, a common word, "Dean" took "Dean of Students" for the
 * record's. Alone in a sentence it stays as written, a rare one too; the last
 * name is looked for alone.
 */

import { IBAN_PATTERN_SOURCE, ibanLengthAt } from '../../core/precheck/paymentIdentifiers.js';
import { NUMBER_IN_TEXT, cardNumbersIn } from './cardNumbersInText.js';
import {
  EMAIL_IN_TEXT,
  REDACTION_TOKENS,
  besideHeldPhones,
  heldPhonesIn,
  isContactPointValue,
  phoneParts,
  startPast,
  redactText,
  withPlainSeparators,
  withinLength,
  type KnownValue,
  type RedactionOptions,
} from './textRedaction.js';

/** Where an IBAN may start: its country, its check digits, the rest run together or in groups. */
const IBAN = new RegExp(`\\b${IBAN_PATTERN_SOURCE}\\b`, 'g');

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
   * The token of what proved it, for an identifier: written as it is, never
   * read again by a long text's shapes. Absent for an address, a phone or a
   * value of the record, which take what a long text takes there.
   */
  token?: string;
  /** For a phone of the record's: where else it may start (`HeldPhone`). */
  starts?: readonly number[];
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
 * What a record holds for a name it does not know, never looked for, in lower
 * case and without accents. The same placeholder is typed in its other
 * fields: a contact whose last name was "Unknown" had "Unknown" in its
 * department rewritten to the name the run drew for it, and "N/A" in every
 * field that held it; one named "Inconnu" had "Client inconnu" become "Client
 * Birchridge". French writes "Inconnu" or "Inconnue", "Non renseigné", "Non
 * communiqué", "NC" or "N/C"; a web form or a marketing tool, for a name or a
 * company left blank, "[not provided]" or "[[Unknown]]".
 */
const PLACEHOLDERS: ReadonlySet<string> = new Set([
  'unknown',
  'n/a',
  'tbd',
  'none',
  'inconnu',
  'inconnue',
  'non renseigne',
  'non communique',
  'nc',
  'n/c',
  'not provided',
]);

/** The signs and spaces around a value: "Unknown." and "(unknown)" are the placeholder too. */
const AROUND = /^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu;

/**
 * Whether a value is a placeholder, whatever its case, its accents — French
 * drops them in capitals, "NON RENSEIGNE" —, the signs around it and the dots
 * of an abbreviation, "N.C.".
 */
function isPlaceholder(original: string): boolean {
  const bare = original
    .replace(AROUND, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  return PLACEHOLDERS.has(bare) || PLACEHOLDERS.has(bare.replace(/\./g, ''));
}

/**
 * The words of a field's API name that say it holds a first name, as the
 * personal data detector reads a person's name: a first name, a given name, a
 * "prénom", a "Vorname" — `FirstName`, `First_Name__c`, `CustomerFirstName__c`.
 * Their plural's letter is taken with them only where it ends the word
 * ({@link pluralOf}): "Vornamen" took the N of `VornameName__c`, and the
 * field was read as a first name; what follows is read for a name.
 */
const FIRST_NAME_WORDS = /(first[\s_]?name|given[\s_]?name|pr[eé]nom|vorname)([sn]?)/giu;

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
 * Whether a field holds a first name, by its API name: one of the words of a
 * first name ({@link FIRST_NAME_WORDS}), and, those taken out with the
 * field's namespace and suffix, only words known to say no name
 * ({@link NO_NAME_WORDS}). In doubt, no: a value of such a field is looked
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

/** Whether a field's API name says, by one of `words`, what it holds, and no other name beside ({@link NO_NAME_WORDS}). */
function holdsOnly(apiName: string, words: RegExp, alsoNoName?: ReadonlySet<string>): boolean {
  const bare = apiName.replace(/__(?:c|pc)$/i, '').replace(/^[A-Za-z0-9]+__/, '');
  const rest = bare.replace(words, (all: string, word: string, letter: string, at: number) =>
    pluralOf(word, letter, bare.slice(at + all.length)) ? ' ' : ` ${letter}`,
  );
  if (rest === bare) return false;
  return rest
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}]+/u)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase())
    .every((word) => NO_NAME_WORDS.has(word) || alsoNoName?.has(word) === true);
}

/**
 * Whether a value of the record is a first or a middle name, by the field it says it
 * came from, and of one word — "Jean-Pierre" is one. A value of several words
 * is looked for alone whatever its field's name says, as before 1.91.0: no
 * list of the words of a name is whole, and a field named with one it lacks,
 * `Prenom_Patronyme__c`, `FirstName_LN__c`, left the whole name to the rule
 * of a first name, which kept it in the text.
 */
function isGivenName(value: KnownValue): boolean {
  return (
    value.field !== undefined &&
    (isFirstNameField(value.field) || holdsOnly(value.field, MIDDLE_NAME_WORDS)) &&
    !/\s/.test(value.original.trim())
  );
}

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

/**
 * The record's names a first name is looked for beside: each value of the
 * record that is no first name, no email, no phone and no placeholder, as
 * read — one too short to be looked for itself among them, a last name "Li",
 * which names the person beside the first name all the same —, and each word
 * of three letters or more of a name of several.
 */
function namesBeside(values: readonly KnownValue[]): string[] {
  return values
    .filter((value) => !isGivenName(value) && !isContactPointValue(value.original))
    .map((value) => value.original.trim())
    .filter((name) => name !== '' && !isPlaceholder(name))
    .flatMap((name) => {
      // Each word of a name of several, "Martinez Garcia": "Dean Martinez" names the person.
      const words = name.split(/[\s-]+/).filter((word) => word.length >= 3);
      return words.length > 1 ? [name, ...words] : [name];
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
      !isPlaceholder(original)
    );
  });
}

/**
 * The stretches of a text that prove to be personal data, the first to start
 * winning, the longest of those.
 *
 * @param names - The record's names a first name is looked for beside ({@link namesBeside}).
 */
function provenSpans(text: string, known: readonly KnownValue[], names: readonly string[]): Span[] {
  const spans: Span[] = [];
  const links = [...text.matchAll(LINK)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);
  const inLink = (at: number): boolean => links.some(([start, end]) => at >= start && at < end);
  const add = (start: number, length: number, token?: string): void => {
    if (!inLink(start)) spans.push({ start, end: start + length, ...(token ? { token } : {}) });
  };
  for (const match of text.matchAll(EMAIL_IN_TEXT)) add(match.index, match[0].length);
  const iban = new RegExp(IBAN.source, 'g');
  for (let found = iban.exec(text); found !== null; found = iban.exec(text)) {
    const length = ibanLengthAt(found[0]);
    if (length === undefined) {
      iban.lastIndex = found.index + 1;
      continue;
    }
    add(found.index, length, REDACTION_TOKENS.iban);
    iban.lastIndex = found.index + length;
  }
  for (const match of text.matchAll(NIR_WITH_KEY)) {
    if (nirKeyHolds(match[0])) add(match.index, match[0].length, REDACTION_TOKENS.ssn);
  }
  const phones = new Map<string, string>();
  const words: KnownValue[] = [];
  const givenNames: KnownValue[] = [];
  for (const value of known) {
    if (isContactPointValue(value.original)) {
      if (!value.original.includes('@')) {
        const { key, prefix } = phoneParts(value.original);
        phones.set(key, prefix);
      }
    } else if (isGivenName(value)) givenNames.push(value);
    else words.push(value);
  }
  const held = heldPhonesIn(text, phones);
  for (const match of text.matchAll(NUMBER_IN_TEXT)) {
    const whole: [number, number] = [match.index, match.index + match[0].length];
    for (const [index, end] of besideHeldPhones(text, whole, held)) {
      const proof = numberProof(text.slice(index, end), phones);
      if (proof === undefined) continue;
      add(index, end - index, proof === 'phone' ? undefined : REDACTION_TOKENS[proof]);
    }
  }
  for (const [start, end] of cardNumbersIn(text)) add(start, end - start, REDACTION_TOKENS.card);
  // The record's phone whatever signs split its digits: a slash, an en dash, two spaces.
  for (const { start, starts, end } of held) spans.push({ start, end, starts });
  for (const value of words) {
    for (const match of text.matchAll(wordsPattern(value.original.trim()))) {
      add(match.index, match[0].length);
    }
  }
  // A first or a middle name beside another of the record's names alone, each
  // the other's among them: looked for alone, a common word — "Dean" — took
  // "Dean of Students" for the record's.
  const foundOf = (name: string): Array<[number, number]> =>
    [...text.matchAll(wordsPattern(name))].map((match) => [
      match.index,
      match.index + match[0].length,
    ]);
  const others = (givenNames.length > 0 ? names : []).flatMap(foundOf);
  const given = givenNames.map((value) => {
    const name = value.original.trim();
    return { name: name.toLowerCase(), found: foundOf(name) };
  });
  for (const { name, found } of given) {
    // A field that holds the name alone, a nickname or a name in use: the
    // person's, whatever the word.
    const alone = text.replace(AROUND, '').toLowerCase() === name;
    const beside = [
      ...others,
      ...given.flatMap((other) => (other.name === name ? [] : other.found)),
    ];
    for (const [start, end] of found) {
      if (alone || beside.some(([from, to]) => besideName(text, start, end, from, to))) {
        add(start, end - start);
      }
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

/**
 * A short text with the personal data it proves to hold replaced, and the
 * rest as it was read (see the module's comment). Given its field's length,
 * the redacted text is held to it.
 *
 * @returns The text itself when nothing in it is replaced.
 */
export function redactShortText(text: string, options: RedactionOptions): string {
  if (text.trim() === '') return text;
  const known = lookedFor(options.known ?? []);
  // Read with its spaces and hyphens written as such, one character for one:
  // a card or an IBAN pasted with no-break spaces stayed in clear.
  const spans = provenSpans(withPlainSeparators(text), known, namesBeside(options.known ?? []));
  if (spans.length === 0) return text;
  let redacted = '';
  let at = 0;
  for (const { start, end, token } of spans) {
    // The token of what proved it; or what a long text takes there: an
    // address or a number of the run's own, or what the run wrote over the
    // record's value.
    redacted +=
      text.slice(at, start) +
      (token ?? redactText(text.slice(start, end), { known, digest: options.digest }));
    at = end;
  }
  redacted += text.slice(at);
  const held = withinLength(redacted, options.length);
  return held === text ? text : held;
}
