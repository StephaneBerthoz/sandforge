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
 *   a card is: run together, or in a card's groups split by a space, a dot or
 *   a dash, a date, an expiry or a cryptogram written beside it read apart;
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
 * A first name, where the value says the field it came from, is looked for
 * only beside the record's other name — "Dean Martinez", "MARTINEZ, Dean",
 * "dean.martinez", "dean.j.martinez", "Martinez (Dean)" — or where it is
 * the whole text, a nickname: alone in a sentence, a common word, "Dean"
 * took "Dean of Students" for the record's.
 * A first name alone in a sentence stays as written, a rare one too; the
 * last name is looked for alone.
 */

import {
  IBAN_PATTERN_SOURCE,
  ibanLengthAt,
  passesLuhn,
} from '../../core/precheck/paymentIdentifiers.js';
import {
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

/** An email address within a text, as redact finds one. */
const ADDRESS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;

/** Where an IBAN may start: its country, its check digits, the rest run together or in groups. */
const IBAN = new RegExp(`\\b${IBAN_PATTERN_SOURCE}\\b`, 'g');

/**
 * A French social security number of fifteen characters, its key included,
 * with or without spaces: sex, year, month, department — Corsica's 2A and 2B
 * among them —, town, order, key.
 */
const NIR_WITH_KEY =
  /(?<![\p{L}\p{N}])[1-478] ?\d{2} ?(?:0[1-9]|1[0-2]|[2-9]\d) ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3} ?\d{2}(?![\p{L}\p{N}])/gu;

/**
 * A number as a text writes one, as redact reads one: digits with a space, a
 * dot or a dash between them, a leading `+`, an area code in brackets.
 */
const NUMBER =
  /(?<![\p{L}\p{N}+])(?:\+ ?)?(?:\(\d{1,4}\) ?)?\d(?:[ .-]?\d|[ .-]?\(\d{1,4}\)[ .-]?\d)*(?![\p{L}\p{N}])/gu;

/** A link: what it holds is its own. */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

/** A US social security number as it is written. */
const US_SSN = /^\d{3}-\d{2}-\d{4}$/;

/** A card number run together. */
const CARD_RUN = /^\d{15,19}$/;

/**
 * A card number in its groups, split by a space, a dot or a dash, one kind or
 * several: four by four, the last group of one to four; or an Amex's four,
 * six and five. Typed "4111-1111 1111.1111", a card was left whole in the
 * text. Two numbers side by side are no card: "Lot 20241105 0001234509" made
 * eighteen digits that pass Luhn, as one run in ten does.
 */
const CARD_GROUPS = /^(?:\d{4}[ .-](?:\d{4}[ .-]){2,3}\d{1,4}|\d{4}[ .-]\d{6}[ .-]\d{5})$/;

/** The most digits a card number has. */
const CARD_MOST_DIGITS = 19;

/** The fewest digits a card number has, as this module proves one. */
const CARD_FEWEST_DIGITS = 15;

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
 * What proves a number someone's, if anything: written after its country
 * code or the record's phone by its last eight digits, a phone; a US social
 * security number; a card number that passes Luhn, written as a card is
 * ({@link CARD_RUN}, {@link CARD_GROUPS}).
 */
function numberProof(
  number: string,
  phones: ReadonlyMap<string, string>,
): 'phone' | 'ssn' | 'card' | undefined {
  const digits = number.replace(/\D/g, '');
  if (number.startsWith('+')) return digits.length >= 8 ? 'phone' : undefined;
  if (US_SSN.test(number)) return 'ssn';
  if (digits.length >= 8 && phones.has(digits.slice(-8))) return 'phone';
  return isCard(number) ? 'card' : undefined;
}

/** Whether a number proves a card: written as a card is, fifteen to nineteen digits, Luhn passed. */
function isCard(written: string): boolean {
  const digits = written.replace(/\D/g, '');
  return (
    (CARD_RUN.test(written) || CARD_GROUPS.test(written)) &&
    digits.length >= CARD_FEWEST_DIGITS &&
    digits.length <= CARD_MOST_DIGITS &&
    passesLuhn(digits)
  );
}

/**
 * The cards a number holds among its groups, where the number as a whole
 * proves nothing: a date written after a card, "4111 1111 1111 1111 12/27",
 * or before it, is read with the card as one number of seventeen digits or
 * more that fail Luhn, and the card was left whole in the text.
 * Each card is a run of the number's groups written as a card is
 * ({@link isCard}), the longest from each group it can start at, and runs
 * that overlap are taken as one: a year before a card, "2028 4111 1111 1111
 * 1111", passed Luhn with the card's first groups, and the card's last group
 * was left. The groups around them stay as read, and two numbers side by
 * side — "Lot 20241105 0001234509" — hold no card's groups.
 *
 * A card is looked for only where what stands beside it in the number is
 * written as a date, an expiry and a cryptogram are, or is another card
 * ({@link besideADate}): sixteen digits
 * of a longer number by four pass Luhn one time in ten, and a reference of
 * twenty-four digits became "[CARD NUMBER] 7108 5706". A number of twenty
 * digits by four whose first or last four read as an expiry or a year is
 * written as a card and its date are: sixteen of them that pass Luhn are
 * taken for a card.
 *
 * @returns Where each card starts and ends within the number, in order.
 */
function cardsWithin(number: string): Array<[number, number]> {
  const groups = [...number.matchAll(/\d+/g)].map((group): [number, number] => [
    group.index,
    group.index + group[0].length,
  ]);
  // Every run of groups written as a card that passes Luhn, by its first and
  // last group, whatever stands beside it.
  const runs: Array<[number, number]> = [];
  for (let first = 0; first < groups.length; first++) {
    const [start, startEnd] = groups[first];
    // A card starts with a group of four, or is one group run together.
    const run = startEnd - start;
    if (run !== 4 && (run < CARD_FEWEST_DIGITS || run > CARD_MOST_DIGITS)) continue;
    let digits = 0;
    for (let at = first; at < groups.length; at++) {
      const [from, to] = groups[at];
      digits += to - from;
      if (digits > CARD_MOST_DIGITS) break;
      if (digits >= CARD_FEWEST_DIGITS && isCard(number.slice(start, to))) runs.push([first, at]);
    }
  }
  // A group another card holds is no neighbour of a run it does not
  // overlap: two cards one after the other. Per group, the latest start and
  // the earliest end of the runs that hold it.
  const latestStart = groups.map(() => -1);
  const earliestEnd = groups.map(() => groups.length);
  for (const [first, last] of runs) {
    for (let at = first; at <= last; at++) {
      latestStart[at] = Math.max(latestStart[at], first);
      earliestEnd[at] = Math.min(earliestEnd[at], last);
    }
  }
  const cards: Array<[number, number]> = [];
  for (const [first, last] of runs) {
    const ofAnotherCard = (at: number): boolean =>
      at > last ? latestStart[at] > last : earliestEnd[at] < first;
    const [start] = groups[first];
    const [, end] = groups[last];
    const amex = AMEX.test(number.slice(start, end).replace(/\D/g, ''));
    if (!besideADate(number, groups, [first, last], ofAnotherCard, amex)) continue;
    const previous = cards[cards.length - 1];
    if (previous !== undefined && start < previous[1]) previous[1] = Math.max(previous[1], end);
    else cards.push([start, end]);
  }
  return cards;
}

/**
 * The most digits a date and a cryptogram written beside a card hold: "12 27
 * 123", "12 2027", "12-2027 123".
 */
const BESIDE_A_CARD_DIGITS = 9;

/** Four digits as a date writes them beside a card: an expiry run together, "1227", or a year, "2027". */
const DATE_OF_FOUR = /^(?:(?:0[1-9]|1[0-2])\d{2}|(?:19|20)\d{2})$/;

/** An Amex's number: fifteen digits from 34 or 37. Its cryptogram has four digits. */
const AMEX = /^3[47]\d{13}$/;

/**
 * Whether the groups of a number around a run of them are written as a date,
 * an expiry and a cryptogram beside a card are: nine digits at most, in
 * groups of two at most but for one of four that reads as an expiry or a year
 * ({@link DATE_OF_FOUR}) and one of three, a cryptogram — four beside an
 * Amex, whatever they read as: "12/27", "12 2027", "1227 123", "12-2027
 * 123", "2027", "3782 822463 10005 5678". The groups of another card are no
 * neighbours: two cards one after the other. A reference holds other groups:
 * one of twenty-four digits by four became "[CARD NUMBER] 7108 5706", and a
 * French account number by four, "3000 6000 0112 3456 7890 189", ends with
 * "7890 189", four digits that read as no date.
 *
 * @param run - The run's first and last group.
 * @param ofAnotherCard - Whether a group outside the run belongs to another card.
 * @param amex - Whether the run is an Amex's number.
 */
function besideADate(
  number: string,
  groups: ReadonlyArray<readonly [number, number]>,
  [first, last]: readonly [number, number],
  ofAnotherCard: (at: number) => boolean,
  amex: boolean,
): boolean {
  let digits = 0;
  let dates = 0;
  let cryptograms = 0;
  for (let at = 0; at < groups.length; at++) {
    if ((at >= first && at <= last) || ofAnotherCard(at)) continue;
    const [from, to] = groups[at];
    const length = to - from;
    digits += length;
    if (length > 4 || digits > BESIDE_A_CARD_DIGITS) return false;
    if (length === 3) {
      if (++cryptograms > 1) return false;
    } else if (length === 4) {
      if (dates === 0 && DATE_OF_FOUR.test(number.slice(from, to))) dates++;
      else if (amex && cryptograms === 0) cryptograms++;
      else return false;
    }
  }
  return true;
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
  const bare = apiName.replace(/__(?:c|pc)$/i, '').replace(/^[A-Za-z0-9]+__/, '');
  const rest = bare.replace(
    FIRST_NAME_WORDS,
    (all: string, word: string, letter: string, at: number) =>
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
 * Whether a value of the record is a first name, by the field it says it
 * came from, and of one word — "Jean-Pierre" is one. A value of several words
 * is looked for alone whatever its field's name says, as before 1.91.0: no
 * list of the words of a name is whole, and a field named with one it lacks,
 * `Prenom_Patronyme__c`, `FirstName_LN__c`, left the whole name to the rule
 * of a first name, which kept it in the text.
 */
function isFirstName(value: KnownValue): boolean {
  return (
    value.field !== undefined && isFirstNameField(value.field) && !/\s/.test(value.original.trim())
  );
}

/** The particles of a name, in lower case: "Dean de Martinez", "Anna van der Berg". */
const PARTICLES = 'de|del|della|des|di|du|da|das|dos|van|von|der|den|ter|ten|zu';

/**
 * What stands between a first name and the record's other name for the two
 * to name one person: spaces, a no-break space among them, or one sign — a
 * comma, a dot, a dash, an underscore, a slash, a bracket —, then two words
 * at most, each a middle name, an initial of either case or a particle —
 * "Dean Martinez", "MARTINEZ, Dean", "dean.martinez", "Dean J. Martinez",
 * "dean.j.martinez", "Martinez (Dean)", "Dean de Martinez". Spaces alone
 * kept "Martinez, Dean" in a sorted name and "dean" in an alias, beside the
 * last name the run drew; one word between them kept "dean" in
 * "dean.j.martinez".
 */
const BESIDE = new RegExp(
  String.raw`^(?:\s+|\s*[,._\-/(]\s*)` +
    String.raw`(?:(?:\p{Lu}[\p{L}'’-]*\.?|${PARTICLES})\s+|\p{L}(?:\.\s*|\s*[._\-]\s*)){0,2}$`,
  'u',
);

/** A word in lower case after a first name: "Martinez, Dean of Students" names a title. */
const TITLE_AFTER = /^\s+\p{Ll}/u;

/**
 * Whether a first name, from `start` to `end`, stands beside one of the
 * record's names, from `from` to `to` ({@link BESIDE}). After a sign, the
 * first name followed by a word in lower case is a title, "Martinez, Dean of
 * Students", and is not one.
 */
function besideName(text: string, start: number, end: number, from: number, to: number): boolean {
  if (from >= end) return BESIDE.test(text.slice(end, from));
  if (to > start) return false;
  const between = text.slice(to, start);
  return BESIDE.test(between) && !(/\S/.test(between) && TITLE_AFTER.test(text.slice(end)));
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
    .filter((value) => !isFirstName(value) && !isContactPointValue(value.original))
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
  for (const match of text.matchAll(ADDRESS)) add(match.index, match[0].length);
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
  const firstNames: KnownValue[] = [];
  for (const value of known) {
    if (isContactPointValue(value.original)) {
      if (!value.original.includes('@')) {
        const { key, prefix } = phoneParts(value.original);
        phones.set(key, prefix);
      }
    } else if (isFirstName(value)) firstNames.push(value);
    else words.push(value);
  }
  const held = heldPhonesIn(text, phones);
  for (const match of text.matchAll(NUMBER)) {
    for (const [index, end] of besideHeldPhones(
      text,
      match.index,
      match.index + match[0].length,
      held,
    )) {
      const number = text.slice(index, end);
      const proof = numberProof(number, phones);
      if (proof === undefined) {
        for (const [start, stop] of cardsWithin(number)) {
          add(index + start, stop - start, REDACTION_TOKENS.card);
        }
        continue;
      }
      add(index, number.length, proof === 'phone' ? undefined : REDACTION_TOKENS[proof]);
    }
  }
  // The record's phone whatever signs split its digits: a slash, an en dash, two spaces.
  for (const { start, starts, end } of held) spans.push({ start, end, starts });
  for (const value of words) {
    for (const match of text.matchAll(wordsPattern(value.original.trim()))) {
      add(match.index, match[0].length);
    }
  }
  // A first name beside the record's other name alone: looked for alone, a
  // common word — "Dean" — took "Dean of Students" for the record's.
  const others = (firstNames.length > 0 ? names : []).flatMap((name) =>
    [...text.matchAll(wordsPattern(name))].map((match): [number, number] => [
      match.index,
      match.index + match[0].length,
    ]),
  );
  for (const value of firstNames) {
    const name = value.original.trim();
    // A field that holds the first name alone, a nickname or a name in use:
    // the person's, whatever the word.
    const alone = text.replace(AROUND, '').toLowerCase() === name.toLowerCase();
    for (const match of text.matchAll(wordsPattern(name))) {
      const start = match.index;
      const end = start + match[0].length;
      const named = alone || others.some(([from, to]) => besideName(text, start, end, from, to));
      if (named) add(start, match[0].length);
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
