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
 *   US one as it is written, and any the word before it names, whatever signs
 *   part it (`namedNumbers.ts`);
 * - a card number of fifteen to nineteen digits that passes Luhn, starts as
 *   one is given somewhere and is written as a card is, what stands beside it
 *   read apart (`cardNumbersIn`);
 * - a number written after its country code, of eight digits or more, or as
 *   a phone number is dialled at home: in the groups of a country, "06 12 34
 *   56 78", "(212) 555-0123", or after a word that says phone, "Tel
 *   0612345678" (`nationalPhonesIn`);
 * - a value the run writes over on the record — a name, an email, a phone —,
 *   a phone in any layout by its last eight digits;
 * - the web address of a field the run empties, its website or a profile,
 *   whatever its protocol, `www.` and its final slash (`addressesIn`). Any
 *   other link stays, but for an email address it holds, "?email=…", and the
 *   first and the last name of someone side by side (`namesInLinks.ts`);
 * - the name of a company the record is tied to, without its legal form where
 *   the rest says no other thing (`shortNameOf`).
 * A no-break, a narrow or a thin space is read as a space, a no-break hyphen
 * as a hyphen: a card pasted from a page stayed in clear. What it writes in
 * another form than its letters, the encoded words of an email's subject, is
 * read as a long text's is (`encodedText.ts`). An identifier takes
 * the token of what proved it — a card `[CARD NUMBER]`, never `[SSN]` for a
 * test Amex a long text's shapes read again as a social security number
 * without its key —; an address, a phone and a value of the record take what
 * a long text takes there (`redactText`). Anything else
 * stays as it was read: a number of any other length and layout, two numbers
 * side by side whose digits together would pass Luhn, and the name of someone
 * neither the record nor the run holds (`RunNames`). An IMEI carries a Luhn check digit by
 * construction, and stays: no card starts as one does. A number of twenty
 * digits by four whose first or last four read as an expiry or a year is
 * written as a card and its date are: where the other sixteen pass Luhn and
 * start as a card, they are replaced as one.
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
 * alone in a sentence where it names its person, "Marie called" or "Dean
 * called" (`namesThemAlone`): read as a word, "Dean" took "Dean of Students"
 * for the record's. The last name is looked for alone, whatever its case.
 */

import { phoneDigits } from '@sandforge/shared';

import { withoutExtension, writtenAs } from '../../core/common/numberLayout.js';
import { bankAccountsIn } from './bankAccounts.js';
import { cardNumbersIn, isNamedAnIban } from './cardNumbersInText.js';
import { shortNamesIn } from './companyShortNames.js';
import { encodedRead, inALink } from './encodedText.js';
import { folded } from './firstNameAlone.js';
import { NAMES_THEM, NAMES_THEM_AGAIN } from './firstNameNoCapital.js';
import { isFirstNameField, isLastNameField, isMiddleNameField } from './firstNameFields.js';
import { asBareNumbers } from './dataInText.js';
import { disguisedAddressesIn } from './disguisedAddresses.js';
import { emailsIn, ownPartOf } from './emailsInText.js';
import { namedNumbersIn } from './namedNumbers.js';
import { withTheNameCut } from './namesCutShort.js';
import { isFullName, underscoredIn, wordsJoinedIn } from './namesInLinks.js';
import { loginsIn, ownLogin, ownTogether, ownTogetherIn } from './namesRunTogether.js';
import { phonesInLinks } from './phonesInLinks.js';
import { nationalPhonesIn } from './nationalPhones.js';
import { nirsWithTheirKey } from './provenNumbers.js';
import { wordsOfAFirstName } from './runNames.js';
import {
  AROUND,
  REDACTION_TOKENS,
  addressWritten,
  asLookedUp,
  heldPhonesIn,
  isContactPointValue,
  isHeldAsWritten,
  isMadeOfNames,
  isPlaceholder,
  isSomeoneOf,
  numbersApartFrom,
  outgrows,
  ownDigitsOf,
  phonesInALineOf,
  phonesHeldBy,
  phoneWrittenInALink,
  replacementOf,
  saysAWordOf,
  startPast,
  redactText,
  withElementsNamed,
  withItsEnd,
  withLineEnds,
  withNamesApart,
  withTagsLeftOut,
  withinLength,
  wordsAsRead,
  wordsOf,
  type KnownOverTags,
  type KnownValue,
  type NamesAround,
  type RedactionOptions,
} from './textRedaction.js';
import { apartFrom, changed, countUpTo, type Change } from './textReading.js';
import { onceOfEach } from './readOnce.js';
import { addressesIn, linksOf } from './webAddresses.js';
import { withoutAccents, type WordsAsWritten } from './wordsAsWritten.js';
import { joinedRead, withWordsCut } from './wordsCut.js';
import type { PhonesIn } from './wordsParted.js';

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
  /** For a phone of the record's and for an address: where else it may start (`HeldPhone`, `EmailFound`). */
  starts?: readonly number[];
  /**
   * For a phone without its country code: its digits, which a long text is
   * given in its place. It reads no phone in "06/12/34/56/78" nor "12345678",
   * and gives the same number to every layout of those it reads.
   */
  digits?: string;
  /** For an address, or several of one host: each as it is typed, "zq@acme.example" of "zq (at) acme.example". */
  addresses?: readonly string[];
  /** Whether it was found by how it is written, and may be anyone's (`RedactionOptions.isTheirs`). */
  isAnyones?: boolean;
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
 * Whether a value of the record is a first or a middle name, by the field it says it
 * came from, and of one word — "Jean-Pierre" is one. A value of several words
 * is looked for alone whatever its field's name says, as before 1.91.0: no
 * list of the words of a name is whole, and a field named with one it lacks,
 * `Prenom_Patronyme__c`, `FirstName_LN__c`, left the whole name to the rule
 * of a first name, which kept it in the text.
 */
const isGivenName = onceOfEach(
  (value: KnownValue) =>
    value.field !== undefined &&
    (isFirstNameField(value.field) || isMiddleNameField(value.field)) &&
    !/\s/.test(value.original.trim()),
);

/** Whether a value is a whole address or a phone number ({@link isContactPointValue}). */
const isAContactPoint = onceOfEach(({ original }: KnownValue) => isContactPointValue(original));

/** Whether a value is a placeholder, "Unknown" ({@link isPlaceholder}). */
const holdsPlaceholder = onceOfEach(({ original }: KnownValue) => isPlaceholder(original));

/** A value as its words are looked for. */
const wordsIn = onceOfEach(({ original, asWritten }: KnownValue) =>
  wordsOf(original, asWritten, true),
);

/** Whether a value is of several words, "Marie Dupont": what a link that holds it is about. */
const isOfSeveralWords = onceOfEach(({ original }: KnownValue) => /\S\s+\S/.test(original.trim()));

/** The first and the last name of the record, by the fields they come from, looked for run together. */
function ownNamesOf(known: readonly KnownValue[]): ReturnType<typeof ownTogether> {
  const ofA = (isIts: (field: string) => boolean): KnownValue[] =>
    known.filter(({ field }) => field !== undefined && isIts(field));
  return ownTogether(ofA(isFirstNameField), ofA(isLastNameField));
}

/** Whether a value is an email address. */
const isAnAddress = ({ original }: KnownValue): boolean =>
  original.includes('@') && /^\s*[^\s@]+@[^\s@]+\s*$/.test(original);

/** Whether a value holds the digits of a phone, eight or more. */
const holdsANumber = onceOfEach(({ original }: KnownValue) => phoneDigits(original).length >= 8);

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

/** Whether a first name stands beside one of some names of the record: those in reach of it alone are read. */
function besideOneOf(
  text: string,
  names: ReadonlyArray<readonly [start: number, end: number, ...unknown[]]>,
): (start: number, end: number) => boolean {
  if (names.length === 0) return () => false;
  const inOrder = [...names].sort((a, b) => a[0] - b[0]);
  const reach = inOrder.reduce((most, [from, to]) => Math.max(most, to - from), BESIDE_REACH) * 2;
  return (start, end) => {
    let [at, past] = [0, inOrder.length];
    while (at < past) {
      const middle = (at + past) >> 1;
      if (inOrder[middle][0] < start - reach) at = middle + 1;
      else past = middle;
    }
    for (; at < inOrder.length && inOrder[at][0] <= end + BESIDE_REACH; at++) {
      if (besideName(text, start, end, inOrder[at][0], inOrder[at][1])) return true;
    }
    return false;
  };
}

/** Where a name stands, start and end, and whether with the accents of its field, or with none and a capital. */
type Stretch = [start: number, end: number, isWritten: boolean];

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
    .filter((value) => !isAContactPoint(value) && !holdsPlaceholder(value))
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
 * @param labelled - The text as it is read for the numbers a word names (`withElementsNamed`).
 * @param isTheirs - Whose an address or a number is, where the run looks for some people alone.
 */
function provenSpans(
  text: string,
  known: readonly KnownValue[],
  names: readonly NameBeside[],
  field: string | undefined,
  run: NamesAround | undefined,
  addresses: readonly KnownValue[],
  labelled: string,
  isTheirs: RedactionOptions['isTheirs'],
): Span[] {
  const spans: Span[] = [];
  const links = linksOf(text);
  const plain = withoutAccents(text, true);
  const isInNoLink = apartFrom(links);
  const inLink = (at: number): boolean => !isInNoLink(at, at + 1);
  const add = (start: number, length: number, token?: string): void => {
    if (!inLink(start)) spans.push({ start, end: start + length, ...(token ? { token } : {}) });
  };
  /** Add a number found by how it is written, which may be anyone's. */
  const addNumber = (start: number, end: number, token?: string): void => {
    if (!inLink(start)) spans.push({ start, end, isAnyones: true, ...(token ? { token } : {}) });
  };
  const ownAddresses = new Map(
    known.filter(isAnAddress).map(({ original }) => [original.trim().toLowerCase(), true]),
  );
  const isSomeone = (local: string): boolean =>
    ownLogin(local, ownNamesOf(known)) !== undefined || isSomeoneOf(run, local);
  for (const { start, starts, end, addresses } of emailsIn(text, {
    links,
    held: ownAddresses,
    isSomeone,
  })) {
    if (isPartOfAHost(text, links, start, end)) continue;
    spans.push({ start, starts, end, addresses, isAnyones: true });
  }
  for (const { start, end, address } of disguisedAddressesIn(
    text,
    ownAddresses,
    plain,
    isSomeone,
  )) {
    spans.push({ start, end, addresses: [address], isAnyones: true });
  }
  for (const value of addresses) {
    for (const [start, end] of addressesIn(text, value.original)) {
      spans.push({ start, end, token: replacementOf(value) });
    }
  }
  // A last name alone, and the first name beside it, after what the record
  // itself holds there: its middle name, the company of that name.
  const alone: Span[] = [];
  const joined = namesJoinedIn(text, plain, links, known, field, run);
  if (run) {
    const apart = [
      ...spans.map(({ start, starts, end }) =>
        starts === undefined ? ([start, end] as const) : ownPartOf({ starts, end }),
      ),
      ...links,
    ];
    // Nor where an underscore joins two of them: read on, the second would
    // begin another, "astrid_lindqvist, astrid".
    apart.push(...joined.map(({ start, end }) => [start, end] as const));
    for (const { start, end, replacement, last, beside } of run.foundIn(text, apart)) {
      (last === undefined && !beside ? spans : alone).push({ start, end, token: replacement });
    }
  }
  spans.push(...joined);
  const nirs = nirsWithTheirKey(text);
  for (const [start, end] of nirs) addNumber(start, end, REDACTION_TOKENS.ssn);
  const named = [...bankAccountsIn(labelled), ...namedNumbersIn(labelled)];
  for (const { start, end, kind } of named) addNumber(start, end, REDACTION_TOKENS[kind]);
  /** What no other number is read in. */
  const apart = named.map(({ start, end }): [number, number] => [start, end]);
  const phones = new Map<string, string>();
  const words: KnownValue[] = [];
  const givenNames: KnownValue[] = [];
  for (const value of known) {
    for (const { key, prefix } of phonesHeldBy(value)) phones.set(key, prefix);
    if (!isHeldAsWritten(value)) continue;
    (isGivenName(value) ? givenNames : words).push(value);
  }
  for (const { start, end, digits } of phonesInLinks(text, links)) {
    const theirs = known.flatMap((value) =>
      phonesHeldBy(value).map(
        ({ key, prefix }) => [key, { prefix, replacement: replacementOf(value) }] as const,
      ),
    );
    const token = phoneWrittenInALink(digits, new Map(theirs), true);
    if (token !== undefined) spans.push({ start, end, token });
  }
  const held = heldPhonesIn(text, phones);
  const cards = cardNumbersIn(text, [...apart, ...nirs, ...held.map(ownDigitsOf)]);
  for (const { start, end, digits } of nationalPhonesIn(labelled, field)) {
    if (!inLink(start)) spans.push({ start, end, digits, isAnyones: true });
  }
  for (const { start, end } of numbersApartFrom(text, { held, ibans: apart, cards })) {
    const proof = numberProof(text.slice(start, end), phones);
    if (proof === undefined) continue;
    addNumber(start, end, proof === 'phone' ? undefined : REDACTION_TOKENS[proof]);
  }
  for (const [start, end] of cards) {
    const token = isNamedAnIban(text, start) ? REDACTION_TOKENS.iban : REDACTION_TOKENS.card;
    addNumber(start, end, token);
  }
  // The record's phone whatever signs split its digits: a slash, an en dash, two spaces.
  for (const { start, starts, end } of held) spans.push({ start, end, starts });
  // A name with other accents than its field's, "rene cote" of René Côté, is
  // another word of the language alone, and the name beside another of them.
  const stretchesOf = (name: WordsAsWritten): Stretch[] =>
    name.mayStandIn(plain)
      ? [...name.anyIn(text)].map(({ index, found, isWritten }) => [
          index,
          index + found.length,
          isWritten,
        ])
      : [];
  const isBesideAGivenName = besideOneOf(
    text,
    givenNames.flatMap((value) => stretchesOf(wordsIn(value))),
  );
  for (const value of words) {
    const saysAWord = saysAWordOf(value);
    for (const [start, end, isWritten] of stretchesOf(wordsIn(value))) {
      const isTheirs = isWritten
        ? !saysAWord?.(text, start, end)
        : saysAWord !== undefined && isBesideAGivenName(start, end);
      if (isTheirs) add(start, end - start, isWritten ? undefined : replacementOf(value));
    }
  }
  // A first or a middle name beside another of the record's names, each the
  // other's among them, or where it names the person alone: a common word —
  // "Dean" — took "Dean of Students" for the record's.
  const others = (givenNames.some((value) => wordsIn(value).mayStandIn(plain)) ? names : []).map(
    (other) => ({
      ...other,
      found: stretchesOf(wordsOf(other.name, false, true)),
    }),
  );
  const isBare = (stretch: string): boolean => stretch.replace(AROUND, '') === '';
  for (const value of givenNames) {
    const name = value.original.trim();
    const own = name.toLowerCase();
    const stretches = stretchesOf(wordsIn(value));
    if (stretches.length === 0) continue;
    const readAlone = wordsOfAFirstName(name) !== undefined;
    // Where the first letter of the text stands: a name after it is not alone in its field.
    const firstLetter = text.search(/[^\p{P}\p{S}\s]/u);
    const isBesideAnother = besideOneOf(
      text,
      others.flatMap((other) =>
        other.given && other.name.toLowerCase() === own ? [] : other.found,
      ),
    );
    const theirs = stretches.filter(
      ([start, end, isWritten]) =>
        // A field that holds the name alone, a nickname or a name in use: the
        // person's, whatever the word.
        (start <= firstLetter && isBare(text.slice(end))) ||
        isBesideAnother(start, end) ||
        (isWritten && readAlone && NAMES_THEM(text, start, end)),
    );
    // Named once, they are named again in lower case: "Rémi: the rémi file".
    const again = theirs.length > 0 && readAlone ? stretches : [];
    for (const [start, end, isWritten] of again) {
      if (isWritten && NAMES_THEM_AGAIN(text, start, end)) add(start, end - start);
    }
    for (const [start, end, isWritten] of theirs) {
      add(start, end - start, isWritten ? undefined : replacementOf(value));
    }
  }
  for (const company of known) {
    for (const [start, end] of company.short ? shortNamesIn(text, company.short, true) : []) {
      add(start, end - start, replacementOf(company));
    }
  }
  spans.push(...alone);
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Span[] = [];
  let at = 0;
  for (const span of spans) {
    const start = startPast(span, at);
    if (start === undefined) continue;
    at = span.end;
    const { isAnyones = false, addresses: written } = span;
    // Someone else's stays whole: no name is looked for in it.
    if (isAnyones && isTheirs?.(written?.join(', ') ?? text.slice(start, at)) === false) continue;
    kept.push({ ...span, start });
  }
  return kept;
}

/**
 * The names of someone written in one word or joined by a sign: run together,
 * "ZelmirandeQuorvath"; with an initial in a login; and side by side in a link
 * or on both sides of an underscore (`namesRunTogether.ts`, `namesInLinks.ts`).
 */
function namesJoinedIn(
  text: string,
  plain: string,
  links: ReadonlyArray<readonly [number, number]>,
  known: readonly KnownValue[],
  field: string | undefined,
  run: NamesAround | undefined,
): Span[] {
  const isOf = (isIts: (name: string) => boolean) => (value: KnownValue) =>
    value.field !== undefined && isIts(value.field);
  const lasts = known
    .filter(isOf(isLastNameField))
    .filter((last) => wordsIn(last).mayStandIn(plain));
  const firsts = lasts.length === 0 ? [] : known.filter(isOf(isFirstNameField));
  const own = ownTogether(firsts, lasts);
  const spans: Span[] = ownTogetherIn(text, plain, own).map(({ start, end, replacement }) => ({
    start,
    end,
    token: replacement,
  }));
  for (const { start, end, login, isAPage } of loginsIn(text, links, field)) {
    const token =
      (isAPage ? undefined : ownLogin(login, own)) ?? run?.loginOf?.(login, !isAPage)?.replacement;
    if (token !== undefined) spans.push({ start, end, token });
  }
  const isInNoLink = apartFrom(links);
  const underscored = underscoredIn(text).filter(([start]) => isInNoLink(start, start + 1));
  if (links.length === 0 && underscored.length === 0) return spans;
  const several = known.filter(isOfSeveralWords).map((value) => ({
    words: wordsIn(value),
    replacement: replacementOf(value),
  }));
  for (const first of firsts) {
    for (const last of lasts) {
      for (const [one, other] of [
        [first, last],
        [last, first],
      ]) {
        several.push({
          words: wordsOf(`${one.original.trim()} ${other.original.trim()}`, false, true),
          replacement: `${replacementOf(one)} ${replacementOf(other)}`,
        });
      }
    }
  }
  const foundIn = (said: string): Array<{ start: number; end: number; replacement: string }> => [
    ...several.flatMap(({ words, replacement }) =>
      Array.from(words.in(said), ({ index, found }) => ({
        start: index,
        end: index + found.length,
        replacement,
      })),
    ),
    ...(run?.foundIn(said, []).filter(isFullName) ?? []),
  ];
  for (const { start, end, replacement } of wordsJoinedIn(text, links, foundIn)) {
    spans.push({ start, end, token: inALink(replacement) });
  }
  for (const { start, end, replacement } of wordsJoinedIn(text, underscored, foundIn)) {
    spans.push({ start, end, token: replacement });
  }
  return spans;
}

/** Whether an address found in a link is its host with whom it is asked as, "https://build@git.example/app". */
const isPartOfAHost = (
  text: string,
  links: ReadonlyArray<readonly [number, number]>,
  at: number,
  to: number,
): boolean => {
  const link = links[countUpTo(links, ([, end]) => end <= at)];
  if (link === undefined || at < link[0] || to > link[1]) return false;
  return /^https?:\/\/[^/?#]*$/i.test(text.slice(link[0], at));
};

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
  const reading = encodedRead(text);
  const decoded = reading?.text ?? text;
  const known = lookedFor([...(options.known ?? []), ...(names?.companies ?? [])]);
  const beside = namesBeside(options.known ?? []);
  const { digest, addressOf, numberOf } = options;
  /** What the run writes over the record's addresses, in lower case, and over any other. */
  const own = {
    emails: new Map(
      known
        .filter(isAnAddress)
        .map((value) => [value.original.trim().toLowerCase(), replacementOf(value)]),
    ),
    addressOf: addressOf ?? ((_address: string, drawn: string) => drawn),
  };
  /** The characters a made-up number may take past the one it replaces: none once the text outgrew its field. */
  let room = Infinity;
  let numbers: KnownValue[] | undefined;
  const changesIn = (said: string): Change[] => {
    // Read with its spaces and hyphens written as such, one character for one:
    // a card or an IBAN pasted with no-break spaces stayed in clear.
    const plain = asLookedUp(said);
    const lines = withLineEnds(plain);
    const changes = provenSpans(
      lines,
      known,
      beside,
      options.field,
      names,
      options.addresses ?? [],
      withElementsNamed(plain, lines),
      options.isTheirs,
    ).map(({ start, end, token, digits, addresses }): Change => {
      if (addresses) {
        const written = addresses.map((address) => addressWritten(address, own, digest));
        return { start, end, replacement: written.join(', ') };
      }
      const found = said.slice(start, end);
      const read = digits === undefined ? found : `+${digits}`;
      // The token of what proved it; or what a long text takes there: an
      // address or a number of the run's own, or what the run wrote over the
      // record's value. A number is given the values that hold one alone: every
      // name of the record was looked for in the digits of each phone.
      const values = digits === undefined ? known : (numbers ??= known.filter(holdsANumber));
      if (token !== undefined) return { start, end, replacement: token };
      const replacement = redactText(read, {
        known: values,
        digest,
        addressOf,
        numberOf: numberOf && (() => numberOf(withoutExtension(found))),
      });
      // In the layout of the text, which those digits no longer have.
      return {
        start,
        end,
        replacement: numberOf ? writtenAs(found, replacement, room) : replacement,
      };
    });
    return asBareNumbers(lines, changes);
  };
  const changesOf = (said: string): readonly Change[] => {
    const changes = changesIn(said);
    // What it holds once the words it cuts in two are read whole.
    const joined = joinedRead(said);
    return joined ? withWordsCut(said, changes, joined, changesIn(joined.text)) : changes;
  };
  let words: Set<string> | undefined;
  let ownNames: ReturnType<typeof ownNamesOf> | undefined;
  /** Whether a word is a login made of the names of the record, or of someone the run copies. */
  const isALoginOf = (word: string): boolean =>
    ownLogin(word, (ownNames ??= ownNamesOf(known))) !== undefined ||
    names?.loginOf?.(word) !== undefined;
  /** Whether a word is one of the record's own values, or of the name of someone the run copies. */
  const isOfAName = (written: string): boolean => {
    const word = folded(wordsAsRead(written));
    words ??= new Set(
      known.flatMap(({ original }) => folded(original).match(/[\p{L}\p{N}]+/gu) ?? []),
    );
    return (
      words.has(word) ||
      (names !== undefined && (names.isOfAName?.(word) ?? true)) ||
      isALoginOf(word)
    );
  };
  let phonesInALine: PhonesIn | undefined;
  const overTags: KnownOverTags = {
    isOfAName,
    phonesIn: (line) => {
      const phones = (): Map<string, string> =>
        new Map(
          known.flatMap((value) =>
            phonesHeldBy(value).map(({ key, prefix }) => [key, prefix] as const),
          ),
        );
      return (phonesInALine ??= phonesInALineOf(phones()))(line);
    },
    howKnown: (address) => {
      if (own.emails.has(address.toLowerCase())) return 'held';
      const local = address.slice(0, address.indexOf('@'));
      if (names?.isOfAName !== undefined && isMadeOfNames(local, isOfAName)) return 'named';
      return isSomeoneOf(names, local) ? 'theirs' : undefined;
    },
  };
  const written = (): string => {
    const changes = withTagsLeftOut(decoded, changesOf(decoded), changesOf, overTags);
    const all = withNamesApart(decoded, changes, names);
    const inTheText = withItsEnd(text, reading?.back(all) ?? all, own, options);
    return changed(
      text,
      withTheNameCut(text, inTheText, names, options.readWithin ?? options.length),
    );
  };
  let redacted = written();
  if (numberOf && outgrows(redacted, options.length)) {
    room = 0;
    redacted = written();
  }
  const held = withinLength(redacted, options.length, {
    everyForm: true,
    lostItsEnd: options.lostItsEnd,
  });
  return held === text ? text : held;
}
