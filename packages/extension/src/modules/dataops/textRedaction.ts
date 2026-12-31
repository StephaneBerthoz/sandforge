/**
 * Redact: the personal data a free text holds, replaced where it stands, and
 * the rest of the text left as it was.
 *
 * A description, a comment, a case's body: a field kept for its text, which
 * no template masked, while it held the email, the phone and the name that
 * the same run made up on the record's own fields. Emptied, the text took
 * with it everything a tester reads; left, it kept the person. Redact keeps
 * the text and takes the person out of it:
 * - an email address becomes one under `example.invalid`, which receives no
 *   mail;
 * - a phone number becomes one of the range kept for fiction, +33 6 39 98,
 *   the range the rest of the product writes;
 * - the address of a machine, `[203.0.113.7]` in the headers of an email,
 *   becomes one of those kept for documentation in the mode `everything`,
 *   never a phone number (`machineAddressesIn`);
 * - an IBAN, a card number, a social security number (the French NIR as well
 *   as the US one) and an account number become a fixed token that says what
 *   stood there; an IBAN whose check digits hold and a card number that
 *   passes Luhn, as the detector takes them (`paymentIdentifiers`); in the mode
 *   `everything`, a number the word before it names too, whatever signs part it
 *   (`namedNumbers.ts`), and a bank account however it is typed
 *   (`bankAccounts.ts`);
 * - a value the same run masks in another field of the record — a name, an
 *   email, a phone, an address — becomes what the run writes there, so that
 *   the text still speaks of the record's made-up person; the web address it
 *   empties, in the mode `everything`, however it is written (`addressesIn`);
 * - the full name of someone else the run copies, and the name of a company
 *   the record is tied to, with its legal form or without it, become what the
 *   run writes on their own records, where the run holds them (`RunNames`).
 *
 * It finds what the personal data detector's content patterns find
 * (`PIIDetector.getPatterns()`, {@link REDACTED_DETECTOR_PATTERNS}), read
 * otherwise: the detector tells a field's kind from a whole value, and its
 * phone pattern takes any run of eight characters among digits, spaces and
 * dashes, a date included. In a text, each occurrence is found where it
 * stands, an IBAN written in groups of four, a number given in any layout,
 * its groups split by no-break or thin spaces as by spaces, by no-break
 * hyphens as by hyphens; and a date, a year range, an amount, a case number
 * or the digits of a link are left alone.
 *
 * In the mode `everything`, what a text writes in another form than its
 * letters is read too, and replaced in that form: the encoded words of an
 * email's headers, which become a token where they cannot be read, the bodies a
 * raw message writes in base64 or in quoted-printable, an address or a name a
 * link writes escaped, and those a rich text spells with an entity
 * (`encodedText.ts`, `mimeBodies.ts`). A link is read for the full names it
 * holds as well (`namesInLinks.ts`).
 *
 * What it does not recognize stays: the name of someone neither the record
 * nor the run holds, a street written in the text. A field that is personal as a whole is
 * masked by another method.
 */

import { plainDigits, plainDigitsInPlace } from '@sandforge/shared';

import { numbersOf } from '../../core/common/contactPointLists.js';
import { withoutExtension, writtenAs } from '../../core/common/numberLayout.js';
import { isNumberOfNoOne } from '../../core/common/numbersOfNoOne.js';
import { nationalNumberOf } from '../../core/common/phoneNumbers.js';
import { apiNameWords } from '../../core/precheck/PIIDetector.js';
import {
  IBAN_PATTERN_SOURCE,
  ibanLengthAt,
  passesLuhn,
} from '../../core/precheck/paymentIdentifiers.js';
import { bankAccountsIn } from './bankAccounts.js';
import {
  NUMBER_IN_TEXT,
  US_SSN_AMONG,
  cardNumbersIn,
  isNamedAnIban,
  isNamedNoCard,
  readsAsACard,
} from './cardNumbersInText.js';
import { mayBeACivility } from './civilities.js';
import { CODE_REACH, namesACode } from './codeWords.js';
import { shortNamesIn } from './companyShortNames.js';
import { asBareNumbers, isOfADrawing } from './dataInText.js';
import {
  closingAt,
  entitiesIn,
  saysSomething,
  showsSomething,
  startOfATagOver,
} from './cutPage.js';
import { saysACompanysWord } from './companyWord.js';
import { disguisedAddressesIn, mayHoldADisguised } from './disguisedAddresses.js';
import { addressCutAtTheEnd, emailsIn, ownPartOf } from './emailsInText.js';
import { encodedRead, inALink, SPACE_IN_A_LINK } from './encodedText.js';
import { figuresIn } from './figuresInText.js';
import { BESIDE_REACH, folded, saysTheWord } from './firstNameAlone.js';
import { nameOfTheirRecord } from './senderNames.js';
import { isFirstNameField, isLastNameField } from './firstNameFields.js';
import { saysTheirWord, saysTheWordItself } from './lastNameAlone.js';
import { machineAddressesIn, madeUpMachineAddress } from './machineAddresses.js';
import { partsOfAMessage, type PartOfAMessage } from './mimeBodies.js';
import { namedNumbersIn } from './namedNumbers.js';
import { mayNameApart, withTagsAsSigns } from './labelledNames.js';
import { withTheNameCut, type NameCut } from './namesCutShort.js';
import { isFullName, joinedIn, wordsJoinedIn } from './namesInLinks.js';
import { isSaidNoPhone, phonesSaidIn } from './nationalPhones.js';
import {
  loginsIn,
  mayHoldALogin,
  ownLogin,
  ownTogether,
  ownTogetherIn,
  type OwnTogether,
} from './namesRunTogether.js';
import {
  everyMarkupIn,
  isAComment,
  isWithinALine,
  markupIn,
  nameOfAnElement,
  saidInAComment,
  tagsOf,
  type PageTag,
} from './pageTags.js';
import { phonesInLinks } from './phonesInLinks.js';
import { provenNumbersIn, type ProvenNumber } from './provenNumbers.js';
import {
  apartFrom,
  changed,
  digitsRead,
  matchesIn,
  overlapping,
  PiecesRead,
  readThrough,
  shifted,
  type Change,
  type Piece,
  type Reading,
} from './textReading.js';
import { inBothWays, onceOfEach } from './readOnce.js';
import { lookedForAlone } from './valuesOfAThing.js';
import { addressesIn, linksOf } from './webAddresses.js';
import { WordsAsWritten, withoutAccents } from './wordsAsWritten.js';
import { isWithinAWord, joinedRead, mayBeCut, withWordsCut } from './wordsCut.js';
import {
  isCutWithinItsDigits,
  linesOverTags,
  readsAs,
  readOverTags,
  runsOverATag,
  withWordsOverTags,
  without,
  type LastBeginning,
  type HowKnown,
  type LineOverTags,
} from './wordsOverTags.js';
import { isATitleBefore, PARTED, type PhonesIn } from './wordsParted.js';

/** Where every address redact writes goes: `.invalid` never resolves (RFC 6761). */
const UNDELIVERABLE_DOMAIN = 'example.invalid';

/** The French numbers kept for fiction, +33 6 39 98 XX XX, in E.164: the range the product writes. */
const FICTION_PHONE_PREFIX = '+3363998';

/** The digits every one of them holds, whatever country code or zero is before them. */
export const FICTION_PHONE_DIGITS = '63998';

/** A kind of what redact replaces in a text. */
export type RedactedKind = 'email' | 'phone' | 'iban' | 'card' | 'ssn' | 'account' | 'identity';

/**
 * The kind each content pattern of the detector stands for, by its label: a
 * pattern the detector adds without a kind here fails the test that reads
 * both, until redact replaces what it finds.
 */
export const REDACTED_DETECTOR_PATTERNS: Readonly<Record<string, RedactedKind>> = {
  email_content: 'email',
  ssn_content: 'ssn',
  credit_card_content: 'card',
  iban_content: 'iban',
  phone_content: 'phone',
};

/** The fixed token each kind of identifier becomes: it says what stood there, and nothing of it. */
export const REDACTION_TOKENS = {
  iban: '[IBAN]',
  card: '[CARD NUMBER]',
  ssn: '[SSN]',
  account: '[ACCOUNT NUMBER]',
  identity: '[ID NUMBER]',
} as const;

/** What a value of the record becomes where the run empties the field it came from. */
export const REDACTED_VALUE_TOKEN = '[REDACTED]';

/**
 * What a record id a redacted text holds becomes where a module replaces
 * them, as Frozen does: it says what stood there, and nothing of it.
 */
export const RECORD_ID_TOKEN = '[RECORD ID]';

/**
 * The tokens a redacted text holds, each left out whole by a cut: three of
 * them hold a space, where a cut at a word alone kept "[ACCOUNT".
 */
const WHOLE_TOKENS: readonly string[] = [
  ...Object.values(REDACTION_TOKENS),
  REDACTED_VALUE_TOKEN,
  RECORD_ID_TOKEN,
];

/** A value the run masks in another field of the record, and what it writes there. */
export interface KnownValue {
  original: string;
  /** What the run writes over it; empty or null where it empties the field. */
  masked: string | null;
  /**
   * The API name of the field it came from, where the caller knows it: a
   * short text looks for a first name beside the record's other names, or
   * where it names the person alone (`redactShortText`). A long text looks for every value alone,
   * and leaves one that a first or a last name's field held where it is the word it also is (`saysAWordOf`).
   */
  field?: string;
  /**
   * Of a company of the run, its name without its legal form, where a text is
   * read for it too, with its capitals (`shortNameOf`).
   */
  short?: string;
  /**
   * Of a company whose name any text says, "Express": a text is read for it as
   * it is written alone, its capitals included (`asATextNames`).
   */
  asWritten?: true;
  /** A person's name whole, where its field does not say it: the `Name` of a record that is someone. */
  whole?: true;
}

/** A name found in a text: where it stands, and what takes its place. */
export interface NameFound {
  start: number;
  end: number;
  replacement: string;
  /** Of a first name found alone, its words, without their case nor their accents. */
  alone?: string;
  /** Of a last name found alone, the words of its person's, so written. */
  last?: string;
  /** Of the first name of someone else beside a last name found alone, "Tor Lindqvist". */
  beside?: true;
  /** Of two names run together, "ZelmirandeQuorvath", the words of the two, folded. */
  together?: string;
  /** Of a full name nothing parts the two names of, as Japanese writes one, each of the two. */
  halves?: readonly string[];
}

/** Someone a text has named, by the first name it gives them: its words, folded, and what is written for it. */
export interface NamedInText {
  words: readonly string[];
  written: string | null;
  /** Whether these are the words of their last name. */
  last?: true;
}

/**
 * What the run copies besides the record a text is of (`RunNames`), read for
 * that record: the people of the run, and the companies the record is tied to.
 */
export interface NamesAround {
  /** The companies the record is tied to, looked for as its own values are. */
  readonly companies: readonly KnownValue[];
  /**
   * The names of the run's people in a text, none over another: full ones, the
   * first or the last name alone of those the record is about, and the last
   * name of anyone after a civility.
   *
   * @param apart - What no name is looked for in, start and end: an address, a link.
   * @param named - Whom the other parts of the text name, whose names alone it
   *   is read for again; those this part names are put among them.
   * @param ahead - What stands right before it on its line, of a part of a
   *   rich text: "Mme " before "<b>Lindqvist</b>".
   * @param behind - What stands right after it on its line, likewise.
   * @param everyForm - Whether two names run together are looked for,
   *   "ZelmirandeQuorvath" ({@link NameFound.together}), and a name after a
   *   quote that closes, "'Invoice 45' Marie Dupont"; they are where nothing says so.
   */
  foundIn: (
    text: string,
    apart: ReadonlyArray<readonly [number, number]>,
    named?: NamedInText[],
    ahead?: string,
    behind?: string,
    everyForm?: boolean,
  ) => NameFound[];
  /**
   * The first and the last name of someone each under its label or in its
   * cell, in a page read whole (`labelledNames.ts`); {@link foundIn} has those
   * of a text with no markup.
   *
   * @param apart - As {@link foundIn} takes it, and `named` likewise.
   */
  foundApart?: (
    text: string,
    apart: ReadonlyArray<readonly [number, number]>,
    named?: NamedInText[],
  ) => NameFound[];
  /**
   * The full names a link holds, or words an underscore joins, given with a
   * space between two; absent, those {@link foundIn} finds there with both of their names.
   */
  inALink?: (words: string) => NameFound[];
  /** Where the last word of some that a name may begin with starts, for one a tag cuts after them; absent, any may. */
  lastBeginning?: LastBeginning;
  /** Whether a word is one of a name, the first or one it goes on with, for one a tag cuts; absent, any may be. */
  isOfAName?: (word: string) => boolean;
  /**
   * What a login becomes where it is made of the names of someone the run
   * copies, "zquorvath"; undefined for any other.
   *
   * @param isSaid - Whether the text says it is one; of what it does not, the
   *   two names of someone run together alone are theirs. It does where nothing says so.
   */
  loginOf?: (login: string, isSaid?: boolean) => LoginHeld | undefined;
  /** Whether a word is the first or the last name of someone the run copies, and no word of a sentence. */
  isAName?: (word: string) => boolean;
  /** The name the end of its field cut at the end of a text, "Robert Kess" (`namesCutShort.ts`); its last words are enough. */
  cutShort?: (text: string) => NameCut | undefined;
  /** Set where the record's own names are not among those {@link foundIn} finds. */
  withoutItsOwn?: true;
}

/** A login made of the names of someone: what it becomes, and whose it is. */
export interface LoginHeld {
  replacement: string;
  /** Of the last name with an initial, "zquorvath", its words, folded. */
  last?: string;
  /** Of the two names run together, as {@link NameFound.together} gives them. */
  together?: string;
}

/** Whether what stands before the sign of an address names someone the run copies: their name, or a login made of it. */
export const isSomeoneOf = (names: NamesAround | undefined, local: string): boolean =>
  names?.isAName?.(local) === true || names?.loginOf?.(local) !== undefined;

/** What redact needs besides the text. */
export interface RedactionOptions {
  /** The values the same run masks in the record's other fields. */
  known?: readonly KnownValue[];
  /** The names the run writes on its other records, where it holds them. */
  names?: NamesAround | undefined;
  /**
   * What the record holds in the fields the run empties, where the run reads
   * its texts for the web addresses among it: each found whatever its
   * protocol, `www.` and its final slash (`addressesIn`). Any other link stays.
   */
  addresses?: readonly KnownValue[];
  /**
   * A keyed digest, in hex: the run's own, so that an address or a number not
   * held by the record gets the same replacement wherever it appears in the
   * run, and one nobody can recompute from the original without the key.
   */
  digest: (input: string) => string;
  /**
   * The made-up address the run gives one the record does not hold, so that a
   * text and the record of whoever it names give the same; absent, each takes
   * the one drawn from it.
   *
   * @param address - The address, lowercased.
   * @param drawn - The one drawn from it.
   */
  addressOf?: ((address: string, drawn: string) => string) | undefined;
  /**
   * The made-up number the run gives one the record does not hold, so that a
   * text and the phone field of whoever it rings give the same, however each
   * writes it. Given, every number is written in the layout the text writes it
   * in (`numberLayout.ts`), the record's own among them; absent, each takes
   * the one drawn from its digits, and the record's what its field holds.
   *
   * @param written - The number, as the text writes it.
   * @returns The made-up one, in any layout; none, and it is drawn from its digits.
   */
  numberOf?: ((written: string) => string | null | undefined) | undefined;
  /**
   * Whether the addresses of machines are replaced by made-up ones, as the
   * mode `everything` does. Otherwise a long one is read as a phone, and a
   * short one or one of IPv6 stays.
   */
  machines?: boolean | undefined;
  /**
   * Whether what a text writes in another form than its letters is read too:
   * the encoded words of an email's headers, the bodies of a raw message, the
   * escapes of a link, the entities of a rich text (`encodedText.ts`,
   * `mimeBodies.ts`); and the full names a link holds (`namesInLinks.ts`). By
   * default where `machines` is.
   */
  encoded?: boolean | undefined;
  /**
   * The most characters the field it is written to takes, as the describe
   * gives it: the redacted text is held to it ({@link withinLength}).
   * Undefined or zero, no bound.
   */
  length?: number | undefined;
  /**
   * The most characters the field it was read from takes, {@link length} where
   * nothing says it: a text as long may end within an address or a name, which
   * goes too where every form is read (`addressCutAtTheEnd`, `namesCutShort.ts`).
   */
  readWithin?: number | undefined;
  /** Told when the text lost its end to {@link length}: see {@link withinLength}. */
  lostItsEnd?: (() => void) | undefined;
  /**
   * Of a run that looks for some people alone, an erasure: whether an address
   * or a number is theirs, asked of each found by how it is written and of no
   * name. What is not stays as it is, whole; absent, each is replaced.
   *
   * @param written - The address or the number, as the text says it.
   */
  isTheirs?: ((written: string) => boolean) | undefined;
}

/**
 * An email address within a text: letters of any script, no quote. What
 * stands before its `@` is bounded, far past what an address holds there: a
 * text of 100,000 digits with no `@` took seconds to read.
 */
export const EMAIL_IN_TEXT =
  /[\p{L}\p{N}._%+-]{1,256}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;

/** A whole email address, as a field holds one. */
const EMAIL_VALUE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Where an IBAN may stand: a country that gives IBANs, two check digits, then
 * letters and digits run together or in groups of four. Which one is an IBAN,
 * and how far it runs, its country's length and its check digits say
 * (`ibanLengthAt`): a product's code of the same shape, as the subject of a
 * scratch org's sample case holds, stays, and a word written after an IBAN
 * is not taken with it.
 */
const IBAN_IN_TEXT = new RegExp(`\\b${IBAN_PATTERN_SOURCE}\\b`, 'g');

/** The IBANs of a text, start and end, each as long as its country writes it. */
export function ibansOf(text: string): Array<[number, number]> {
  const ibans: Array<[number, number]> = [];
  const search = new RegExp(IBAN_IN_TEXT.source, 'g');
  for (let found = search.exec(text); found !== null; found = search.exec(text)) {
    const length = ibanLengthAt(found[0]);
    if (length === undefined) {
      search.lastIndex = found.index + 1;
      continue;
    }
    ibans.push([found.index, found.index + length]);
    search.lastIndex = found.index + length;
  }
  return ibans;
}

/**
 * A French social security number (NIR): sex, year, month, department —
 * Corsica's 2A and 2B among them — town, order, and its two-digit key when
 * written, with or without spaces.
 */
const NIR_IN_TEXT =
  /(?<![\p{L}\p{N}])[1-478] ?\d{2} ?(?:0[1-9]|1[0-2]|[2-9]\d) ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3}(?: ?\d{2})?(?![\p{L}\p{N}])/gu;

/**
 * The spaces a text may write between the groups of a number besides the
 * space: a no-break, a narrow no-break or a thin space, as French typography
 * and a page copied from the web write them; and the hyphens besides the
 * hyphen-minus: a hyphen, a no-break hyphen, a figure dash.
 */
const OTHER_SPACES_AND_HYPHENS = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u2010-\u2012]/g;

/**
 * A text with each of those written as a space or a hyphen, and each digit of
 * another script as the one from 0 to 9 it writes, one character for one, so
 * that what is found in it stands at the same place in the text: read as
 * written, a phone, a card or an IBAN pasted with no-break spaces, or typed in
 * Arabic digits, stayed in clear.
 */
export function withPlainSeparators(text: string): string {
  return plainDigitsInPlace(text).replace(OTHER_SPACES_AND_HYPHENS, (sign) =>
    sign >= '\u2010' && sign <= '\u2012' ? '-' : ' ',
  );
}

/** An apostrophe that opens a quote, before a letter: "'M. Dupont' a dit". */
const OPENS_A_QUOTE = /(?<![\p{L}\p{M}\p{N}])['\u2019](?=\p{L})/gu;

/** The end of a link, as far back as one is read: a straight apostrophe there ends it, and stays the one it is. */
const ENDS_ON_A_LINK = /(?:https?:\/\/|www\.)[^\s<>"']*$/i;
const LINK_REACH = 300;

/** A link up to the quotation mark right after it, one of those no address holds. */
const LINK_IN_QUOTES =
  /(?:https?:\/\/|www\.)[^\s<>"'\u201c-\u201e\u00ab\u00bb]*[\u201c-\u201e\u00ab\u00bb]/gi;
const QUOTATION_MARK = /[\u201c-\u201e\u00ab\u00bb]/;

/**
 * A text as a run that anonymizes everything looks it up: its spaces and
 * hyphens written as such ({@link withPlainSeparators}), a quotation mark right
 * after a link as the straight one that ends it, and an apostrophe that
 * opens a quote as the sign that does. Read as the one of "d'Anne", it hid
 * the civility after it, and the name with it.
 */
export function asLookedUp(text: string): string {
  const spaced = withPlainSeparators(text);
  // A text with no link is told at once.
  const mayHoldALink = spaced.includes('://') || /www\./i.test(spaced);
  const plain =
    mayHoldALink && QUOTATION_MARK.test(spaced)
      ? spaced.replace(LINK_IN_QUOTES, (link) => `${link.slice(0, -1)}"`)
      : spaced;
  if (!/['\u2019]/.test(plain)) return plain;
  return plain.replace(OPENS_A_QUOTE, (sign, at: number) =>
    sign === "'" && ENDS_ON_A_LINK.test(plain.slice(Math.max(0, at - LINK_REACH), at))
      ? sign
      : '\u2018',
  );
}

/**
 * A space a rich text writes as an entity: `&nbsp;`, another space by its
 * name, or a character by its code, read as that character where it is a
 * space or a hyphen ({@link withPlainSeparators}) and left as written else.
 */
const SPACE_ENTITY =
  /&(?:(nbsp|ensp|emsp|thinsp|numsp|puncsp|hairsp)|#(\d{1,7})|#x([\da-f]{1,6}));/gi;

/** The character each space a rich text writes by its name stands for. */
const NAMED_SPACES: Readonly<Record<string, string>> = {
  nbsp: '\u00a0',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  numsp: '\u2007',
  puncsp: '\u2008',
  hairsp: '\u200a',
};

/** The character an entity stands for, if it is a space or a hyphen. */
function spaceOfEntity(
  name: string | undefined,
  decimal: string | undefined,
  hex: string | undefined,
): string | undefined {
  const sign =
    name !== undefined
      ? NAMED_SPACES[name.toLowerCase()]
      : String.fromCodePoint(
          Math.min(parseInt(decimal ?? hex ?? '', decimal !== undefined ? 10 : 16), 0x10ffff),
        );
  return sign !== undefined && /^[ -]$/.test(withPlainSeparators(sign)) ? sign : undefined;
}

/** A text with each space and hyphen it writes as an entity read as the one character it stands for. */
function spacesRead(written: string): Reading | undefined {
  if (!written.includes('&')) return undefined;
  const pieces: Piece[] = [];
  for (const { 0: entity, 1: name, 2: decimal, 3: hex, index } of written.matchAll(SPACE_ENTITY)) {
    const reads = spaceOfEntity(name, decimal, hex);
    if (reads !== undefined) pieces.push({ start: index, end: index + entity.length, reads });
  }
  return pieces.length === 0 ? undefined : new PiecesRead(written, pieces);
}

/** A text as redact reads it. */
interface Read {
  /** What is written in another form read as its letters, its digits 0 to 9; its spaces and hyphens as they are. */
  decoded: string;
  /** The same, each space and hyphen written as such ({@link withPlainSeparators}, {@link asLookedUp}): what a text is looked up in. */
  text: string;
  /** The changes of what it reads, in order, as changes of what is written. */
  back: (changes: readonly Change[]) => readonly Change[];
}

/**
 * A text as redact reads it. A rich text writes a no-break space as `&nbsp;`:
 * a phone or an IBAN so written stayed in clear. Each such entity is read as
 * the one character it stands for, each digit as the one from 0 to 9 it
 * writes ({@link digitsRead}), and what is found there is replaced where it is
 * written.
 *
 * @param encoded - Whether every other form is read too ({@link RedactionOptions.encoded}).
 */
function readable(written: string, encoded: boolean): Read {
  const reading = encoded ? encodedRead(written) : readThrough(written, [spacesRead, digitsRead]);
  const decoded = reading?.text ?? written;
  return {
    decoded,
    text: encoded ? asLookedUp(decoded) : withPlainSeparators(decoded),
    back: (changes) => reading?.back(changes) ?? changes,
  };
}

/**
 * Thousands split by a no-break, a narrow or a thin space: an amount as
 * French typography writes one, "12 500 000 €". Read as split by spaces, it
 * became a phone number. No amount starts with a zero: a national number
 * typed so, "030 123 456", stayed in clear.
 */
const AMOUNT_IN_THOUSANDS = /^[1-9]\d{0,2}(?:[\u00a0\u202f\u2007\u2009]\d{3})+$/;

/**
 * Thousands split by a space or a dot, "12 500 000", "12.500.000", its cents
 * after them: an amount where a currency is beside it
 * ({@link besideItsCurrency}), and else as often a phone, "612 345 678".
 */
const THOUSANDS = /^[1-9]\d{0,2}([ .])\d{3}(?:\1\d{3})*(?:\.\d{1,2})?$/;

/** A currency, by its sign, its code or its name. A code that is a common word, TRY or ALL, is left out. */
const CURRENCY_SIGN = String.raw`(?:\p{Sc}|&(?:euro|pound|yen);)`;
const CURRENCY_NAME =
  '(?:EUR|USD|GBP|CHF|CAD|AUD|NZD|JPY|CNY|RMB|INR|BRL|MXN|ZAR|SEK|NOK|DKK|ISK|PLN|CZK|HUF|RON|BGN|RUB|UAH|ILS|' +
  'AED|SAR|QAR|KWD|EGP|MAD|TND|DZD|XOF|XAF|FCFA|CFA|SGD|HKD|TWD|KRW|THB|IDR|MYR|PHP|VND|CLP|ARS|COP|' +
  '[Ee]uros?|EUROS?|[Dd]ollars?|DOLLARS?|[Pp]ounds?|[Ff]rancs?|[Yy]ens?|[Pp]esos?|[Rr]upees?|[Dd]irhams?|[Kk]r|z\u0142|K\u010d|Ft)';

/** A currency just after an amount, its cents between them: no other number's, "612 345 678 EUR 50". */
const CURRENCY_AFTER = new RegExp(
  String.raw`^(?:,\d{1,2})?\s?[kKM]?(?:${CURRENCY_SIGN}|${CURRENCY_NAME}(?![\p{L}\p{N}]))(?!\s*\d)`,
  'u',
);

/** A currency just before an amount, a minus sign between them: not that of a number before, "50 EUR 612 345 678". */
const CURRENCY_BEFORE = new RegExp(
  String.raw`(?:(?<!\d\s?)${CURRENCY_SIGN}|(?<![\p{L}\p{N}]|\d\s)${CURRENCY_NAME})\s?[-\u2212]?$`,
  'u',
);

/** How far around a number its currency is looked for. */
const CURRENCY_REACH = 16;

/** Whether a currency stands just before a number or just after it, and is no other number's. */
export function besideItsCurrency(before: string, after: string): boolean {
  return CURRENCY_AFTER.test(after) || CURRENCY_BEFORE.test(before);
}

/** The layouts of a date and of a span of years, which a number of eight digits can be. */
const DATE_SHAPES: readonly RegExp[] = [
  /^\d{4}[-./]\d{1,2}[-./]\d{1,2}$/,
  /^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}$/,
  /^\d{4} ?- ?\d{4}$/,
  /^(?:19|20)\d{2} ?[/\u2013] ?(?:19|20)\d{2}$/,
  // Three years in a row or more: "2023 2024 2025 2026".
  /^(?:(?:19|20)\d{2}[ .-]){2,}(?:19|20)\d{2}$/,
];

/** Four digits, a dash and four that are no two years: a phone of eight digits, where the record holds it. */
const NO_YEARS = /^(?!(?:19|20)\d{2} ?- ?(?:19|20))\d{4} ?- ?\d{4}$/;

/** A date or an expiry beside a card, which the text keeps: "12", before "/27", "12 27", "01-01-2032", "1227", "2027". */
const DATE_BESIDE_A_CARD =
  /^(?:\d{1,2}(?:[ .-]\d{1,2})?(?:[ .-](?:\d{2}|(?:19|20)\d{2}))?|(?:19|20)\d{2}|(?:0[1-9]|1[0-2])\d{2})$/;

/** An expiry or a date, then a cryptogram, beside a card: "1227 123", "12 2027 123", "01 2026 0822". */
const DATE_AND_CRYPTOGRAM =
  /^(?:\d{1,2}[ .-](?:\d{1,2}[ .-])?|(?:0[1-9]|1[0-2]))(?:20)?\d{2}[ .-]\d{3,4}$/;

/** A US social security number as it is written. */
const US_SSN = /^\d{3}-\d{2}-\d{4}$/;

/**
 * What says, just before a number, that it is an account's: "Account number:",
 * "acct #", "N° de compte", "Kontonummer", "RIB".
 */
const ACCOUNT_BEFORE =
  /(?<!\p{L})(?:account|acct|a\/c|compte|konto|kontonummer|cuenta|conta|rib)(?!\p{L})(?:\s*(?:number|no\.?|n[°º]\.?|nr\.?|num(?:ber|[eé]ro)?\.?|#))?\s*[:#]?\s*$/iu;

/** How far before a number the words that name an account are looked for. */
const ACCOUNT_LOOKBACK = 40;

/** An attribute's quoted value within a tag. */
const ATTRIBUTE_VALUE = /(=\s*)(?:"([^"]*)"|'([^']*)')/g;

/** The same, or one with no quotes: `<a href=mailto:jane.doe@acme.example>`. */
const ANY_ATTRIBUTE_VALUE = /(=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

/** One thing found in a text: where it stands, and what replaces it. */
interface Found {
  start: number;
  end: number;
  /** Which wins between two found at the same place: lower first. */
  rank: number;
  replacement: string;
  /** For a phone of the record's and for an address: where else it may start ({@link HeldPhone}, `EmailFound`). */
  starts?: readonly number[];
  /** An address or a number found by how it is written: what {@link RedactionOptions.isTheirs} is asked. */
  written?: string;
}

/** Whether a value says the word it also is and not the person, where it stands in a text. */
type SaysAWord = (text: string, start: number, end: number) => boolean;

/** The record's values, ready to be looked for. */
interface Known {
  /** By the address lowercased. */
  emails: Map<string, string>;
  /** By the last eight digits of the number, what stands before them with it ({@link phonesOf}). */
  phones: Map<string, { prefix: string; replacement: string }>;
  /** The other values, each found as whole words under each way they are written, but where it says a word. */
  words: Array<{ words: WordsAsWritten; replacement: string; saysAWord: SaysAWord | undefined }>;
  /** What the run gave the addresses the record does not hold ({@link RedactionOptions.addressOf}). */
  addressOf: (address: string, drawn: string) => string;
  /** What the run gave the numbers the record does not hold ({@link RedactionOptions.numberOf}). */
  numberOf: RedactionOptions['numberOf'];
  /** The characters a made-up number may take past the one it replaces: none once a text outgrew its field. */
  room: number;
  /** The names of the run's other records. */
  names?: NamesAround;
  /** Whom the text names, one part of a rich text after another. */
  named: NamedInText[];
  /** What stands on the same line right before the part read and right after it, of a rich text cut at its tags. */
  ahead: string;
  behind: string;
  /** What names a number the part read starts with: the words before it, its cell's, or its element's. */
  before: () => string;
  /** The companies among them that a text may name without their legal form. */
  shorts: Array<{ short: string; replacement: string }>;
  /** What the record holds in the fields the run empties, its web addresses among it. */
  addresses: readonly KnownValue[];
  /** Whether the addresses of machines are replaced as such ({@link RedactionOptions.machines}). */
  machines: boolean;
  /** Whether what is written in another form is read ({@link RedactionOptions.encoded}). */
  encoded: boolean;
  /** The first and the last name of the record, looked for run together. */
  together: readonly OwnTogether[];
  /** What the text read may hold, told once for all its parts. */
  forms: OtherForms;
  /** Whose the addresses and the numbers are ({@link RedactionOptions.isTheirs}). */
  isTheirs: ((written: string) => boolean) | undefined;
  /** What each part read so far becomes, by all its reading depends on ({@link readOnce}). */
  read: Map<string, readonly Change[]>;
}

/** What a text may write a name or an address by, besides its letters: what it cannot is not looked for in it. */
interface OtherForms {
  /** A word it cuts in two (`wordsCut.ts`). */
  cut: boolean;
  /** An address no machine reads (`disguisedAddresses.ts`). */
  disguised: boolean;
  /** A login (`namesRunTogether.ts`). */
  login: boolean;
}

/** Escapes and entities that may write any of them: not the ones each rich text has. */
const HIDES_A_SIGN =
  /&(?!(?:nbsp|amp|lt|gt|quot|apos|#39|[a-z](?:acute|grave|circ|uml|cedil|tilde));)[#a-z]|%[\da-f]{2}|=(?:[\da-f]{2}|\?)/i;

/** What a text may hold, by a look at it. */
function formsOf(text: string, emails: Known['emails'], encoded: boolean): OtherForms {
  if (!encoded) return { cut: false, disguised: false, login: false };
  const isHidden = /[&%=]/.test(text) && HIDES_A_SIGN.test(text);
  return {
    cut: isHidden || mayBeCut(text),
    disguised: isHidden || mayHoldADisguised(text, emails),
    login: isHidden || mayHoldALogin(text),
  };
}

/** What replaces a value of the record: what the run writes, or the token where it writes nothing. */
export function replacementOf(value: KnownValue): string {
  return typeof value.masked === 'string' && value.masked !== ''
    ? value.masked
    : REDACTED_VALUE_TOKEN;
}

/** The last eight digits of a number: a phone in any layout, with or without its country code. */
function phoneKey(digits: string): string {
  return digits.slice(-8);
}

/** An extension after a phone number: "x12", "ext. 12", "poste 12". */
const EXTENSION = String.raw`\s*(?:x|ext\.?|extension|poste)\s*\d{1,6}`;

/** That extension, after a number of a field's value. */
const EXTENSIONS = new RegExp(`${EXTENSION}(?!\\d)`, 'gi');

/** That extension, just after a number in a text. */
const EXTENSION_AFTER = new RegExp(`^${EXTENSION}(?![\\p{L}\\p{N}])`, 'iu');

/**
 * The part of it that goes with the number: none where the digits after the
 * word start another number, "poste 4111 1111 1111 1111", whose rest was left
 * in clear, or count something, "x 3 boxes".
 */
export const EXTENSION_TAKEN =
  /^\s*(?:x|(?:ext\.?|extension|poste)\s*)\d{1,6}(?![\p{L}\p{N}]|[ .-]?\d)/iu;

/** How far after a number its extension is looked for. */
const EXTENSION_REACH = 20;

/** The longest a phone field writes its number, a custom text one among them: past it, a value is a text. */
const PHONE_VALUE_LENGTH = 80;

/**
 * What parts two numbers typed in one field, "0171/1234567 / 0172/7654321",
 * "0612345678 - 0798765432", or two parts of one, "0171 / 1234567": a slash or
 * a dash between spaces, two spaces, a line's end, a space before a `+`.
 */
const BETWEEN_NUMBERS = /\s+[/\-\u2013]\s+|\s{2,}|\n|\s(?=\+)/;

/**
 * What else parts them where there are more digits than one number has: a
 * slash alone, "0612345678/0798765432", which one number has as often,
 * "06/12/34/56/78", or a space between two numbers run together.
 */
const BETWEEN_NUMBERS_RUN_ON = /\s*\/\s*|(?<=\d{8})\s(?=\d{8})/;

/** What stands between two numbers of a list, "0612345678 ou 0798765432": a sign, or a word. */
const LIST_SIGN = String.raw`(?:[,;&]|(?<=\s)(?:ou|or|oder|o|et|and|und|e|y)(?=\s))`;

/** The same, between two numbers of a field's value. */
const LISTED = new RegExp(String.raw`(?<=\d\)?)\s*${LIST_SIGN}\s*(?=[(+]{0,2}\d)`, 'i');

/**
 * The end of a second number that begins as the one before it, after a slash
 * or in a list: "01 23 45 67 89/90" is 01 23 45 67 89 and 01 23 45 67 90.
 */
const OTHER_END = new RegExp(
  String.raw`^\s*(?:\/|${LIST_SIGN})\s*(\d{1,4})(?![\p{L}\p{N}]|[ .-]?\d)`,
  'iu',
);

/** The most digits of that end. */
const OTHER_END_DIGITS = 4;

/** A coordinate, a decimal: two of them in a field are no phones. */
const DECIMAL = /^\d{1,3}\.\d{5,}$/;

/** One of the record's phones as a text is read for it ({@link heldPhonesIn}). */
export interface PhoneParts {
  /** Its last eight digits. */
  key: string;
  /** Those before them, its country and area codes as its field writes them. */
  prefix: string;
}

const digitsOf = (text: string): string => text.replace(/\D/g, '');

/**
 * Digits in groups past what one number has, "01 23 45 67 89 06 12 34 56 78",
 * cut where a number ends: at a group that leaves eight to fifteen digits
 * before it, a number's own share of the whole or near it, one that starts
 * with a zero first.
 */
function cutRunOn(part: string): string[] {
  const total = digitsOf(part).length;
  if (total <= PHONE_MOST_DIGITS) return [part];
  const share = total / Math.max(2, Math.round(total / 10));
  let best: { at: number; score: number } | undefined;
  let before = 0;
  for (const { 0: group, index } of part.matchAll(/\d+/g)) {
    if (before >= 8 && before < PHONE_MOST_DIGITS && total - before >= 8) {
      const score = Math.abs(before - share) - (group.startsWith('0') ? 2 : 0);
      if (best === undefined || score < best.score) best = { at: index, score };
    }
    before += group.length;
  }
  return best === undefined ? [part] : [part.slice(0, best.at), ...cutRunOn(part.slice(best.at))];
}

/**
 * The two numbers or more a slash writes by their ends, "01 23 45 67 89/90":
 * none where the slashes split one number, "06/12/34/56/78", "0171/1234/567".
 */
function sharingTheirStart(piece: string): string[] {
  const ends: string[] = [];
  let first = piece;
  for (;;) {
    const [, before, end] = /^(.*\d)\s*\/\s*(\d{1,4})\s*$/s.exec(first) ?? [];
    if (before === undefined || end === undefined) break;
    first = before;
    ends.unshift(end);
  }
  const digits = digitsOf(first);
  if (ends.length === 0 || digits.length < 8) return [];
  // A slash after an area code, as long as the number after it is written whole.
  if (first.includes('/') && !/\/\s*\d{5,}\s*$/.test(first)) return [];
  return [digits, ...ends.map((end) => digits.slice(0, -end.length) + end)];
}

/**
 * The phone numbers a value holds, none where it is no phone's: eight digits
 * or more, its extension left out, and nothing but a number's characters, a
 * slash and an en dash among them. "0171/1234567" and "555-010-4477 x12",
 * read as no phone, were looked for as their field writes them alone. A field
 * that holds two gives both, whatever parts them, a comma, a word or a space:
 * read as one, or as none, the first of them was not looked for, and stayed
 * in clear.
 */
export function phonesOf(value: string): PhoneParts[] {
  const trimmed = plainDigits(value).trim();
  if (trimmed.length > PHONE_VALUE_LENGTH || digitsOf(trimmed).length < 8) return [];
  const pieces = withPlainSeparators(trimmed).replace(EXTENSIONS, '').split(LISTED);
  const numbers: string[] = [];
  for (const piece of pieces) {
    if (!/^[\d\s+()./\-\u2013]+$/.test(piece)) return [];
    if (DATE_SHAPES.some((shape) => shape.test(piece))) return [];
    const digits = digitsOf(piece);
    const before = numbers.at(-1);
    if (pieces.length === 1 || (digits.length >= 8 && !DECIMAL.test(piece))) {
      numbers.push(...numbersIn(piece));
    } else if (before !== undefined && digits.length <= OTHER_END_DIGITS) {
      numbers.push(before.slice(0, -digits.length) + digits);
    } else return [];
  }
  return numbers.map((number) => ({ key: phoneKey(number), prefix: number.slice(0, -8) }));
}

/** The digits of each number of a value, or of one piece of its list. */
function numbersIn(written: string): string[] {
  const numbers: string[] = [];
  // A part of fewer than eight digits is a part of the number after it, the
  // last one a part of the number before: the end of that one, as far as a
  // phone number runs, and past it the end of another, known by its last
  // eight digits as any is.
  let digits = '';
  const parts = written
    .split(BETWEEN_NUMBERS)
    .flatMap((part) =>
      digitsOf(part).length < PHONE_MOST_DIGITS ? [part] : part.split(BETWEEN_NUMBERS_RUN_ON),
    );
  for (const part of parts) {
    const cut = cutRunOn(part);
    if (cut.length > 1)
      numbers.push(...cut.slice(0, -1).map((number) => digits + digitsOf(number)));
    // The last of them is known by all that stands before it: one number with
    // its extension run on is found whole.
    digits += digitsOf(part);
    if (digits.length < 8) continue;
    numbers.push(digits);
    digits = '';
  }
  const last = numbers.at(-1);
  if (last !== undefined && digits !== '') {
    if (last.length + digits.length <= PHONE_MOST_DIGITS) numbers.pop();
    numbers.push(last + digits);
  }
  // Besides the number the whole is, read so: which of the two it is, nothing says.
  return [...numbers, ...sharingTheirStart(written)];
}

/** A phone number in its usual signs, which its digits alone find in a text. */
const USUAL_PHONE = /^[\d\s+().-]+$/;

/**
 * Whether a value of the record is looked for as its field writes it: any but
 * an email address and one phone number in its usual signs. Two numbers, or
 * one with a slash, an en dash or an extension, are looked for both ways: by
 * their digits alone, a text that repeats the value whole kept what no phone
 * is read with.
 */
export function isLookedForAsWritten(value: string): boolean {
  const trimmed = plainDigits(value).trim();
  if (EMAIL_VALUE.test(trimmed)) return false;
  return !USUAL_PHONE.test(trimmed) || phonesOf(trimmed).length !== 1;
}

/**
 * Whether a value is a whole email address or a phone number: a field that
 * holds one names the record in a text, whatever the field's name.
 */
export function isContactPointValue(value: string): boolean {
  const trimmed = value.trim();
  return EMAIL_VALUE.test(trimmed) || phonesOf(trimmed).length > 0;
}

/** A value as its words are looked for in a text read with plain separators ({@link withPlainSeparators}). */
export function wordsOf(original: string, asWritten = false, everyLetter = false): WordsAsWritten {
  return new WordsAsWritten(asItsTextIsRead(original), asWritten, everyLetter);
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

/** The longest value read for a placeholder: past it, a value is a text. */
const PLACEHOLDER_LENGTH = 40;

/** The signs and spaces around a value: "Unknown." and "(unknown)" are the placeholder too. */
export const AROUND = /^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu;

/**
 * Whether a value is a placeholder, whatever its case, its accents — French
 * drops them in capitals, "NON RENSEIGNE" —, the signs around it and the dots
 * of an abbreviation, "N.C.".
 */
export function isPlaceholder(original: string): boolean {
  if (original.length > PLACEHOLDER_LENGTH) return false;
  const bare = original
    .replace(AROUND, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  return PLACEHOLDERS.has(bare) || PLACEHOLDERS.has(bare.replace(/\./g, ''));
}

/**
 * Whether a last name says the word it also is, in lower case as with its
 * capital.
 */
const saysItsOwnWord: SaysAWord = (text, start, end) =>
  saysTheirWord(text, start, end) || saysTheWordItself(text, start, end);

/**
 * How a value is told from the word it also is, by the field it says it came
 * from: of the record's values, a first and a last name alone are left where a
 * text says the word ({@link saysTheWord}, `saysTheirWord`). "The paris
 * office" names the city of its record.
 *
 * @param everyForm - Whether one with its capital is told so too, "Colour:
 *   White", and the name of a company any text says, "Total: 45 EUR".
 */
export function saysAWordOf(
  { field, asWritten }: KnownValue,
  everyForm: boolean,
): SaysAWord | undefined {
  if (everyForm && asWritten) return saysACompanysWord;
  if (field === undefined) return undefined;
  if (isFirstNameField(field)) return saysTheWord;
  if (!isLastNameField(field)) return undefined;
  return everyForm ? saysItsOwnWord : saysTheirWord;
}

/** What is told of a value of the record, once for all its texts: a placeholder, the phones it holds, its words. */
const isUnknown = onceOfEach(({ original }: KnownValue) => isPlaceholder(original.trim()));
export const phonesHeldBy = onceOfEach(({ original }: KnownValue) => phonesOf(original.trim()));
export const isHeldAsWritten = onceOfEach(({ original }: KnownValue) =>
  isLookedForAsWritten(original.trim()),
);
const wordsHeldBy = inBothWays((value: KnownValue, everyLetter: boolean) =>
  isHeldAsWritten(value) ? wordsOf(value.original.trim(), value.asWritten, everyLetter) : undefined,
);
const wordsOfItsName = inBothWays(({ original, asWritten }: KnownValue, everyLetter: boolean) =>
  wordsOf(original.trim(), asWritten, everyLetter),
);
/** The same, for a verification: whatever its capitals, but where a name that is a word is told from it. */
const wordsLeftOf = inBothWays((value: KnownValue, everyLetter: boolean) =>
  value.asWritten && !everyLetter && wordsHeldBy(value, everyLetter)
    ? wordsOf(value.original.trim(), false, everyLetter)
    : wordsHeldBy(value, everyLetter),
);

/** Whether a value names someone in a field of a kind, and is no placeholder. */
const isOfAField =
  (isIts: (field: string) => boolean) =>
  (value: KnownValue): boolean =>
    value.field !== undefined && isIts(value.field) && !isUnknown(value);

const NOTHING = (): string => '';

/**
 * The number of a field that holds several known by its last eight digits, as
 * the field writes it: each is one of the run's by itself, where a text that
 * said one of the two had both. None where the run writes no number there.
 */
function oneOfSeveral(key: string, value: string, replacement: string): string | null {
  if (numbersOf(replacement).length === 0) return null;
  return numbersOf(value).find((number) => phoneKey(digitsOf(number)) === key) ?? null;
}

/** The record's values sorted by how each is found in a text. */
function knownOf({
  known: held = [],
  names,
  addresses = [],
  addressOf = (_address, drawn) => drawn,
  numberOf,
  machines = false,
  encoded = machines,
  isTheirs,
}: RedactionOptions): Known {
  const own = encoded ? [...lookedForAlone(held, names !== undefined).values()] : held;
  const known: Known = {
    addressOf,
    numberOf,
    room: Infinity,
    machines,
    encoded,
    together: encoded
      ? ownTogether(
          own.filter(isOfAField(isFirstNameField)),
          own.filter(isOfAField(isLastNameField)),
        )
      : [],
    forms: formsOf('', new Map(), false),
    read: new Map(),
    emails: new Map(),
    phones: new Map(),
    words: [],
    addresses,
    named: [],
    ahead: '',
    behind: '',
    before: NOTHING,
    isTheirs,
    shorts: (names?.companies ?? []).flatMap((company) =>
      company.short === undefined
        ? []
        : [{ short: company.short, replacement: replacementOf(company) }],
    ),
    ...(names ? { names } : {}),
  };
  for (const value of names ? [...own, ...names.companies] : own) {
    const original = value.original.trim();
    if (original.length < 2 || original === value.masked || isUnknown(value)) continue;
    const replacement =
      nameOfTheirRecord(value.field, original, names, encoded) ?? replacementOf(value);
    if (EMAIL_VALUE.test(original)) {
      known.emails.set(original.toLowerCase(), replacement);
      continue;
    }
    const phones = phonesHeldBy(value);
    for (const { key, prefix } of phones) {
      const its = numberOf && phones.length > 1 ? oneOfSeveral(key, original, replacement) : null;
      known.phones.set(key, { prefix, replacement: (its && numberOf?.(its)) || replacement });
    }
    const words = wordsHeldBy(value, encoded);
    if (words) known.words.push({ words, replacement, saysAWord: saysAWordOf(value, encoded) });
  }
  return known;
}

/**
 * Whether a text names a company as redact finds one tied to its record: by
 * its whole name, or without its legal form where it has a short one. None in
 * an address or a link, which a one-line text keeps.
 *
 * @param encoded - Whether it is read as {@link RedactionOptions.encoded} says.
 */
export function namesCompany(written: string, company: KnownValue, encoded = false): boolean {
  const { original, asWritten, short } = company;
  const whole = original.trim();
  // "<b>Quorvath</b> Reliures", "Quor<wbr>vath": as redact reads it, over the tags and the cuts of its words.
  const readings = encoded
    ? linesReadIn(written, true).flatMap((lines) => [lines, joinedRead(lines)?.text ?? lines])
    : [readable(written, encoded).text];
  return [...new Set(readings)].some((text) => {
    const apart = linksAndAddressesOf(text, encoded);
    const stands = (at: number): boolean => !apart.some(([start, end]) => at >= start && at < end);
    if (whole.length >= 3 && !isPlaceholder(whole)) {
      const words = wordsOfItsName(company, encoded);
      if (words.mayStandIn(withoutAccents(text, encoded))) {
        for (const { index, found } of words.in(text)) {
          const saysTheWord =
            encoded && asWritten && saysACompanysWord(text, index, index + found.length);
          if (stands(index) && !saysTheWord) return true;
        }
      }
    }
    return short !== undefined && shortNamesIn(text, short, encoded).some(([at]) => stands(at));
  });
}

/** Every match of a global pattern in a text, with where it starts. */
function* matchesOf(pattern: RegExp, text: string): Generator<{ index: number; found: string }> {
  for (const match of matchesIn(text, pattern)) {
    yield { index: match.index, found: match[0] };
  }
}

/**
 * What a number found in a text is, and what replaces it: undefined for one
 * that is no personal data — a date, a year range, a count, an amount, a case
 * number, an order's after its word — or a short one.
 *
 * @param number - The number, its spaces and hyphens written as such ({@link withPlainSeparators}).
 * @param before - The text just before it, where the words that name an account or a code are.
 * @param after - The text just after it, where an amount's currency is.
 * @param asWritten - The number as the text writes it, a space written as an entity read as one.
 * @param ahead - The text just before it, with the label or the cell that stands before that text.
 */
function numberReplacement(
  number: string,
  before: string,
  after: string,
  known: Known,
  digest: (input: string) => string,
  asWritten: string,
  ahead: () => string,
): string | undefined {
  if (DATE_SHAPES.some((shape) => shape.test(number))) return undefined;
  if (US_SSN.test(number)) return REDACTION_TOKENS.ssn;
  const digits = number.replace(/\D/g, '');
  if (digits.length >= 5 && ACCOUNT_BEFORE.test(before)) return REDACTION_TOKENS.account;
  if (digits.length < 8) return undefined;
  const held = known.phones.get(phoneKey(digits));
  if (held !== undefined) return laidOut(asWritten, held.replacement, known);
  if (AMOUNT_IN_THOUSANDS.test(asWritten)) return undefined;
  if (THOUSANDS.test(number) && besideItsCurrency(before, after)) return undefined;
  const written = number.startsWith('+') || /[ .()-]/.test(number);
  if (!number.startsWith('+') && !number.includes('(') && digits.length >= 13) {
    // "IMEI 35…", "SIRET 732 829 320 00074": the text says what it is, no one's.
    if (isNamedNoCard(before, digits)) return undefined;
    const short = digits.length < 15 && passesLuhn(digits);
    if (short || readsAsACard(number, before)) return REDACTION_TOKENS.card;
  }
  if (digits.length > 15) return REDACTION_TOKENS.account;
  // Eight or nine digits run together are a case or an order number as often
  // as a phone: the record's own number was matched above.
  if (!written && digits.length < 10) return undefined;
  // "Commande 7004512345": a code's, but for the ten or eleven digits after
  // one zero that a phone is dialled by at home, "pour toute commande 0612345678".
  const code = known.encoded ? ahead : () => before;
  if (!written && namesACode(code()) && !/^0[1-9]\d{8,9}$/.test(digits)) return undefined;
  if (known.encoded && written && isSaidNoPhone(number, ahead())) return undefined;
  return madeUpPhone(asWritten, digits, known, digest);
}

/** The number the run gives one the record does not hold. */
function madeUpPhone(
  asWritten: string,
  digits: string,
  known: Known,
  digest: (input: string) => string,
): string {
  const given = known.numberOf?.(withoutExtension(asWritten));
  if (given) return laidOut(asWritten, given, known);
  const drawnFrom = known.numberOf ? nationalNumberOf(asWritten) : digits;
  const pick = parseInt(digest(`redact:phone:${drawnFrom}`).slice(0, 8), 16) % 10_000;
  return laidOut(asWritten, `${FICTION_PHONE_PREFIX}${String(pick).padStart(4, '0')}`, known);
}

/** A made-up number as the text writes the one it replaces, where the run says which each gets. */
const laidOut = (found: string, made: string, { numberOf, room }: Known): string =>
  numberOf ? writtenAs(found, made, room) : made;

/**
 * Where no name is looked for in a text, start and end: its links and its
 * addresses, in order, none within another.
 *
 * @param encoded - Whether it is read as {@link RedactionOptions.encoded} says.
 */
export function linksAndAddressesOf(text: string, encoded = true): Array<[number, number]> {
  const links = linksOf(text);
  const isInNoLink = apartFrom(links);
  const addresses = (
    encoded
      ? emailsIn(text, { links }).map(ownPartOf)
      : [...matchesOf(EMAIL_IN_TEXT, text)].map(({ index, found }): [number, number] => [
          index,
          index + found.length,
        ])
  ).filter(([start, end]) => isInNoLink(start, end));
  return [...links, ...addresses].sort((a, b) => a[0] - b[0]);
}

/**
 * Digits with up to three signs between each two of them — a space, a dot, a
 * slash, a dash, an en dash, a bracket —, a leading `+` and an area code in
 * brackets with them: where one of the record's phones may stand, in a layout
 * the shape of a number does not take, "0171/1234567", "0171 / 1234567",
 * "06–12–34–56–78", "06  12  34  56  78", or run into a word, "tel0612345678".
 */
const DIGITS_AND_SIGNS = /(?<![\p{N}+])(?:\+ ?)?\(?\d(?:[ \t./()\-\u2013]{0,3}\d)*/gu;

/**
 * The most digits a phone number is written with: fifteen, the longest the
 * international plan gives, and the 0 written in brackets after a country
 * code, "+49 (0)171".
 */
const PHONE_MOST_DIGITS = 16;

/** Whether the bracket a text opens with is closed within it. */
function closesItsBracket(text: string): boolean {
  let depth = 0;
  for (const char of text) {
    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return true;
  }
  return false;
}

/**
 * What the number a link says to call or to write to becomes, in digits as a
 * link writes one, where it is one of the record's; undefined for any other.
 *
 * @param phones - The record's, by {@link phonesOf}: what stands before the last eight digits, and what the run writes.
 * @param inItsLayout - Whether it is written with a country code where the link has one, and without where it has none.
 */
export function phoneWrittenInALink(
  digits: string,
  phones: ReadonlyMap<string, { prefix: string; replacement: string }>,
  inItsLayout = false,
): string | undefined {
  const held = phones.get(phoneKey(digits));
  if (!held || !isItsPrefix(digits.slice(0, -8), held.prefix, true)) return undefined;
  const written = inItsLayout ? writtenAs(digits, held.replacement) : held.replacement;
  return digitsOf(written) || inALink(written);
}

/** Where one of the record's phones stands in a text. */
interface HeldPhone {
  start: number;
  /**
   * Where each of its groups starts, up to the one that holds the first of
   * its last eight digits: a thing found before it that takes its country or
   * area code leaves it from the first of them past that thing.
   */
  starts: readonly number[];
  end: number;
  /** Its last eight digits. */
  key: string;
}

/**
 * Whether digits written before a phone's last eight are its country code,
 * its area code or its trunk prefix, and not another number's: those its
 * field holds there, or the end of them, whatever zeros a trunk prefix or a
 * `00` adds; or a country code its field leaves out, written after a `+` or a
 * `00`.
 *
 * @param written - The digits before the last eight, from a group on.
 * @param prefix - Those the record's field holds there.
 * @param plus - Whether a `+` stands before that group.
 */
export function isItsPrefix(written: string, prefix: string, plus: boolean): boolean {
  const own = prefix.replace(/0/g, '');
  const read = written.replace(/0/g, '');
  if (own.endsWith(read)) return true;
  if (own === '') return plus || written.startsWith('0');
  return read.endsWith(own) && (plus || written.startsWith('00') || read === `1${own}`);
}

/**
 * Where the record's own phones stand in a text, by their last eight digits,
 * whatever signs split them ({@link DIGITS_AND_SIGNS}): read by the shape of a
 * number alone, one written with a slash, an en dash or two spaces stayed in
 * clear though the record holds it. Each runs back from those eight digits
 * over its country code, its area code and its trunk prefix
 * ({@link isItsPrefix}), as far as a phone number runs
 * ({@link PHONE_MOST_DIGITS}), and ends where a group of digits ends, its
 * extension with it, never at one any other letter follows; one in a link, or
 * that reads as a date, is none.
 *
 * @param text - Its spaces and hyphens written as such ({@link withPlainSeparators}).
 * @param phones - The record's phones, by {@link phonesOf}: the digits before the last eight.
 */
export function heldPhonesIn(text: string, phones: ReadonlyMap<string, string>): HeldPhone[] {
  if (phones.size === 0) return [];
  // Read once a phone is found: most texts hold none.
  let links: ReturnType<typeof linksOf> | undefined;
  const inLink = (at: number): boolean => isInOneOf((links ??= linksOf(text)), at);
  const held: HeldPhone[] = [];
  for (const run of text.matchAll(DIGITS_AND_SIGNS)) {
    const groups = [...run[0].matchAll(/\d+/g)].map((group): [number, number] => [
      run.index + group.index,
      run.index + group.index + group[0].length,
    ]);
    // The first group a phone may start at: those before it are the previous one's.
    let floor = 0;
    for (let last = 0; last < groups.length; last++) {
      let end = groups[last][1];
      const after = text.slice(end, end + EXTENSION_REACH);
      if (/^[\p{L}\p{N}]/u.test(after) && !EXTENSION_AFTER.test(after)) continue;
      let first = last;
      let digits = text.slice(...groups[last]);
      while (digits.length < 8 && first > floor) digits = text.slice(...groups[--first]) + digits;
      const key = digits.slice(-8);
      const prefix = phones.get(key);
      if (key.length < 8 || prefix === undefined) continue;
      let from = first;
      while (from > floor) {
        const [start, end] = groups[from - 1];
        digits = text.slice(start, end) + digits;
        if (digits.length > PHONE_MOST_DIGITS) break;
        const plus = /\+ ?$/.test(text.slice(Math.max(0, start - 2), start));
        if (!isItsPrefix(digits.slice(0, -8), prefix, plus)) break;
        from--;
      }
      // The run's `+`, or the bracket opened before an area code, goes with it;
      // a bracket it does not close is the text's, "(06 12 34 56 78)".
      let start = from === 0 ? run.index : groups[from][0];
      if (text.charAt(start - 1) === '(') start--;
      if (text.charAt(start) === '(' && !closesItsBracket(text.slice(start, end))) start++;
      const core = groups[first][0];
      if (inLink(start) || inLink(core)) continue;
      const stretch = text.slice(start, end);
      if (DATE_SHAPES.some((shape) => shape.test(stretch)) && !NO_YEARS.test(stretch)) continue;
      const starts = groups.slice(from + 1, first + 1).map(([groupStart]) => groupStart);
      end += EXTENSION_TAKEN.exec(after)?.[0].length ?? 0;
      // With it, the end alone of another of them that begins as it does: "89/90".
      for (;;) {
        const other = OTHER_END.exec(text.slice(end, end + EXTENSION_REACH));
        if (!other) break;
        const ended = digits.slice(0, -other[1].length) + other[1];
        if (!phones.has(phoneKey(ended))) break;
        end += other[0].length;
      }
      held.push({ start, starts, end, key });
      floor = last + 1;
      while (floor < groups.length && groups[floor][0] < end) floor++;
    }
  }
  return held;
}

/** Where the record's phones, each by {@link phonesOf}, stand in a line without its tags. */
export const phonesInALineOf =
  (phones: ReadonlyMap<string, string>): PhonesIn =>
  (line) =>
    phones.size === 0 ? [] : heldPhonesIn(withPlainSeparators(line), phones);

/**
 * Where one of the record's phones stands without its country and area codes:
 * the digits it is known by, which a card beside it takes none of. Those
 * codes, read by their zeros alone, may be the card's end: "4000 0025 0000
 * 0003 5551 2345".
 */
export function ownDigitsOf({ start, starts, end }: HeldPhone): [number, number] {
  return [starts.at(-1) ?? start, end];
}

/** What proves itself in a text, found before its numbers are read. */
export interface Surer {
  /** The record's phones ({@link heldPhonesIn}). */
  held: readonly HeldPhone[];
  /** Its IBANs, start and end ({@link ibansOf}), and what else no number is read in. */
  ibans: ReadonlyArray<readonly [number, number]>;
  /** Its card numbers, start and end ({@link cardNumbersIn}). */
  cards: ReadonlyArray<readonly [number, number]>;
}

/** A number of a text, or a part of one, from a digit, its `+` or its bracket, to a digit. */
interface NumberFound {
  start: number;
  end: number;
  /** The card it was written beside as one number, by its place in {@link Surer.cards}. */
  card?: number;
}

/** Where something found starts and ends. */
const stretchOf = ({ start, end }: { start: number; end: number }): [number, number] => [
  start,
  end,
];

/** Those of stretches in order, apart from each other, that a stretch overlaps: the first of them, and the one past the last. */
function overlappedBy<T>(
  stretches: readonly T[],
  [start, end]: readonly [number, number],
  of: (stretch: T) => readonly [number, number],
): [number, number] {
  let first = 0;
  let high = stretches.length;
  while (first < high) {
    const middle = (first + high) >> 1;
    if (of(stretches[middle])[1] <= start) first = middle + 1;
    else high = middle;
  }
  let past = first;
  while (past < stretches.length && of(stretches[past])[0] < end) past++;
  return [first, past];
}

/** Whether a place stands in one of some stretches in order, apart from each other. */
function isInOneOf(stretches: ReadonlyArray<readonly [number, number]>, at: number): boolean {
  const [first, past] = overlappedBy(stretches, [at, at + 1], (stretch) => stretch);
  return first < past;
}

/** The US social security numbers among a number's digits, and what stands before and after each: one after a country code is a phone's. */
function apartFromSsns(number: string): Array<[number, number]> {
  const parts: Array<[number, number]> = [];
  let from = 0;
  const upTo = (end: number): void => {
    const rest = /[\d(](?:.*\d)?/s.exec(number.slice(from, end));
    if (rest && /\d/.test(rest[0])) {
      parts.push([from + rest.index, from + rest.index + rest[0].length]);
    }
  };
  if (!number.startsWith('+')) {
    for (const { 0: ssn, index } of number.matchAll(US_SSN_AMONG)) {
      upTo(index);
      parts.push([index, index + ssn.length]);
      from = index + ssn.length;
    }
  }
  if (from === 0) return [[0, number.length]];
  upTo(number.length);
  return parts;
}

/**
 * The numbers of a text, each read apart from what proves itself beside it.
 * Read whole, "12345678 0171" before "/1234567" was one number, and the rest
 * of the record's phone stayed in clear; so did a phone after an IBAN, whose
 * last group it was read with, and the card's expiry went with the card. A
 * number that holds one of the record's phones whole is one piece: it is
 * that phone.
 *
 * @param text - Its spaces and hyphens written as such ({@link withPlainSeparators}).
 */
export function numbersApartFrom(text: string, { held, ibans, cards }: Surer): NumberFound[] {
  const found: NumberFound[] = [];
  const asIs = (stretch: readonly [number, number]): readonly [number, number] => stretch;
  for (const match of text.matchAll(NUMBER_IN_TEXT)) {
    const whole: [number, number] = [match.index, match.index + match[0].length];
    const phones = held
      .slice(...overlappedBy(held, whole, ({ start, end }) => [start, end]))
      .filter(({ start, end }) => start < whole[0] || end > whole[1])
      .map(({ start, end }): readonly [number, number] => [start, end]);
    const [firstCard, pastCards] = overlappedBy(cards, whole, asIs);
    const within = cards.slice(firstCard, pastCards);
    const taken = [...phones, ...within, ...ibans.slice(...overlappedBy(ibans, whole, asIs))].sort(
      (a, b) => a[0] - b[0],
    );
    let from = whole[0];
    for (const [first, last] of [...taken, [whole[1], whole[1]] as const]) {
      const piece = first > from ? /[\d+(](?:.*\d)?/s.exec(text.slice(from, first)) : null;
      if (piece && /\d/.test(piece[0])) {
        const start = from + piece.index;
        // The card before it, or the first one after it.
        const before = within.filter(([, end]) => end <= start).length;
        const card = within.length > 0 ? { card: firstCard + Math.max(0, before - 1) } : {};
        for (const [first, last] of apartFromSsns(piece[0])) {
          found.push({ start: start + first, end: start + last, ...card });
        }
      }
      from = Math.max(from, last);
    }
  }
  return found;
}

/**
 * Whether a text holds one value of the record where redact would find it.
 *
 * @param text - Its spaces and hyphens written as such ({@link withPlainSeparators}).
 * @param plain - The same through {@link withoutAccents}.
 * @param encoded - Whether it is read as {@link RedactionOptions.encoded} says.
 */
function holdsValue(text: string, plain: string, value: KnownValue, encoded: boolean): boolean {
  const original = value.original.trim();
  if (original.length < 2 || original === value.masked || isUnknown(value)) return false;
  if (EMAIL_VALUE.test(original)) {
    const address = original.toLowerCase();
    return (
      [...matchesOf(EMAIL_IN_TEXT, text)].some(({ found }) => found.toLowerCase() === address) ||
      (encoded &&
        emailsIn(text, { held: new Map([[address, true]]) }).some(({ addresses }) =>
          addresses.some((each) => each.toLowerCase() === address),
        ))
    );
  }
  const phones = new Map(phonesHeldBy(value).map(({ key, prefix }) => [key, prefix]));
  if (heldPhonesIn(text, phones).length > 0) return true;
  const words = wordsLeftOf(value, encoded);
  if (!words?.mayStandIn(plain)) return false;
  const saysAWord = saysAWordOf(value, encoded);
  for (const { index, found } of words.in(text)) {
    if (!saysAWord?.(text, index, index + found.length)) return true;
  }
  return false;
}

/**
 * The values of the record a redacted text still holds, as redact finds them:
 * an email address whatever its case, a phone number in any layout but within
 * a link, any other value as whole words, one the tags of a rich text cut
 * where every form is read. What the record's values became is
 * set aside first: a name made up for one may hold a word of another,
 * "Jean-Pierre" written for "Pierre".
 *
 * @param encoded - Whether it is read as {@link RedactionOptions.encoded} says.
 * @returns The values left, as given.
 */
export function knownValuesLeftIn<V extends KnownValue>(
  text: string,
  values: readonly V[],
  encoded = false,
): V[] {
  const readings = [
    withoutPseudonyms(text, values, encoded),
    ...(encoded && text.includes('<')
      ? linesReadIn(withoutWritten(text, values, encoded), true).map(asLookedUp)
      : []),
  ].map((read) => ({ read, plain: withoutAccents(read, encoded) }));
  // The name of a contact typed for a service is looked for whole, as redact does (`ownNamesLeftIn`).
  const alone = encoded ? lookedForAlone(values) : undefined;
  return values.filter((value) => {
    const own = alone ? alone.get(value) : value;
    return (
      own !== undefined && readings.some(({ read, plain }) => holdsValue(read, plain, own, encoded))
    );
  });
}

/** Whether a number is one a run writes, its `+` left out where a JSON body holds it bare. */
function ringsNoOne(number: string): boolean {
  const digits = digitsOf(number);
  return (
    digits.includes(FICTION_PHONE_DIGITS) ||
    isNumberOfNoOne(number) ||
    isNumberOfNoOne(`+${digits}`)
  );
}

/**
 * The kinds of the numbers a redacted text still holds that prove whose they
 * are ({@link provenNumbersIn}), as redact finds them, those its tags cut
 * among them: none of the ones it writes, which are kept for fiction or which
 * no country gives.
 */
export function provenNumbersLeftIn(text: string): Array<ProvenNumber['kind']> {
  if (!/\p{Nd}/u.test(text)) return [];
  const known = knownOf({ digest: () => '', encoded: true });
  const digest = (): string => '0'.repeat(64);
  const left = partsOfAMessage(text)
    .filter(({ isAFile }) => !isAFile)
    .flatMap(({ written, reading }) => {
      const said = reading?.text ?? written;
      return [
        ...linesReadIn(said, true),
        // What an element's name says of its number, "<ssn>219456789</ssn>".
        ...(said.includes('</') ? [withElementsNamed(said, withLineEnds(said))] : []),
      ];
    })
    .flatMap((lines) => {
      const read = asLookedUp(lines);
      const proven = provenNumbersIn(read).filter(
        ({ start, end }) => !ringsNoOne(read.slice(start, end)),
      );
      if (proven.length === 0) return [];
      // What redact leaves, a code or an amount, is none.
      const changes = changesIn(read, lines, known, digest);
      return proven.filter((number) =>
        changes.some(({ start, end }) => start < number.end && number.start < end),
      );
    });
  return [...new Set(left.map(({ kind }) => kind))];
}

/** A redacted text as redact reads it, what the record's values became taken out. */
const withoutPseudonyms = (text: string, values: readonly KnownValue[], encoded: boolean): string =>
  readable(withoutWritten(text, values, encoded), encoded).text;

/** A redacted text without what the record's values became. */
function withoutWritten(text: string, values: readonly KnownValue[], encoded: boolean): string {
  let rest = encoded ? encodedRead(text).text : plainDigits(text);
  for (const { masked: became } of values) {
    if (typeof became !== 'string' || became === '') continue;
    const masked = plainDigits(became);
    rest = rest.split(masked).join(' ');
    // As a link holds it, its words joined by a sign ({@link wordsJoinedIn}).
    if (encoded && /[\s']/.test(masked)) rest = rest.replace(asALinkJoins(masked), ' ');
  }
  return rest;
}

/** A value as it stands in a text read by {@link readable}: its spaces, its hyphens and its digits plain. */
function asItsTextIsRead(value: string): string {
  return withPlainSeparators(plainDigits(value));
}

/** What finds a value the redaction wrote in a link: a sign between its words, its apostrophe read curved. */
const asALinkJoins = (value: string): RegExp =>
  new RegExp(
    value
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\s+/g, '[-._+\\u0001]')
      .replaceAll("'", "['\u2019]"),
    'g',
  );

/**
 * A redacted text as its names are read again ({@link namesReadIn}): what the
 * record's values became taken out, but in its links and its addresses, which
 * redact kept or replaced whole. Each runs as far as it did before redact
 * wrote in it something with a space, a record id's token or a made-up full
 * name: cut there, its end would read as a text of its own.
 *
 * @param values - The record's values, each with what it became; none, nothing is taken out.
 */
export function asRedactReadIt(
  text: string,
  written: readonly KnownValue[],
  values: readonly KnownValue[] = written,
  encoded = false,
): string {
  let read = readable(text, encoded).text;
  for (const each of [
    RECORD_ID_TOKEN,
    ...written.map(({ masked }) => asItsTextIsRead(masked ?? '')),
  ]) {
    if (/\s/.test(each)) read = read.split(each).join(each.replace(/\s/g, SPACE_IN_A_LINK));
  }
  const between = (part: string): string =>
    withoutPseudonyms(part.replaceAll(SPACE_IN_A_LINK, ' '), values, encoded);
  let rest = '';
  let at = 0;
  for (const [start, end] of linksAndAddressesOf(read, encoded)) {
    rest += between(read.slice(at, start)) + read.slice(start, end);
    at = end;
  }
  return rest + between(read.slice(at));
}

/**
 * Where a thing found starts once the things placed before it end at `at`:
 * where it starts, or, for a phone of the record's whose country or area code
 * one of them took, the first of its groups past them. `undefined` when it
 * is taken in them.
 */
export function startPast(
  found: { start: number; starts?: readonly number[] },
  at: number,
): number | undefined {
  if (found.start >= at) return found.start;
  return found.starts?.find((start) => start >= at);
}

/**
 * Where the record's own values stand in a text as words, but where a first
 * or a last name in lower case is the word it also is, "the rose garden", "she
 * will call", "le marchand de fleurs" ({@link saysAWordOf}). Beside another of
 * the record's values it is the name whatever it says: "rose garden", of Rose
 * Garden.
 *
 * @param isJoined - Whether a dot, an underscore or a hyphen may stand between
 *   two of them, "rose.garden", and whether each is then the name whatever its
 *   accents, "rene cote" of René Côté: a run that anonymizes everything reads
 *   them so.
 */
function ownWordsIn(
  text: string,
  plain: string,
  values: Known['words'],
  isJoined = false,
): Array<{ start: number; end: number; replacement: string }> {
  const found = values.flatMap(({ words, replacement, saysAWord }) =>
    words.mayStandIn(plain)
      ? [...words.anyIn(text)]
          .filter(({ isWritten }) => isWritten || (isJoined && saysAWord !== undefined))
          .map(({ index, found: value, isWritten }) => ({
            start: index,
            end: index + value.length,
            replacement,
            isSure: isWritten && !saysAWord?.(text, index, index + value.length),
          }))
      : [],
  );
  if (found.every(({ isSure }) => isSure)) return found;
  const beside = isJoined ? BESIDE_OR_JOINED : BESIDE;
  const isBesideAny = besideOneOf(found);
  const isBesideASure = besideOneOf(found.filter(({ isSure }) => isSure));
  return found.filter(
    ({ start, end, isSure }) =>
      isSure ||
      isBesideAny(text, start, end, beside) ||
      // "Quorvath, zelmirande"; "a rose, garden tools" is no Rose Garden.
      (isJoined && isBesideASure(text, start, end, AFTER_A_COMMA)),
  );
}

/** What stands between two names side by side, read at the start of what follows one and at the end of what comes before. */
type Between = readonly [after: RegExp, before: RegExp];
const BESIDE: Between = [/^\s+/, /\s+$/];
const BESIDE_OR_JOINED: Between = [/^(?:\s+|[._-])/, /(?:\s+|[._-])$/];
const AFTER_A_COMMA: Between = [/^,\s+/, /,\s+$/];

/** Whether one of some stretches of a text stands beside another. */
function besideOneOf(
  stretches: ReadonlyArray<{ start: number; end: number }>,
): (text: string, start: number, end: number, between: Between) => boolean {
  const starts = new Set(stretches.map(({ start }) => start));
  const ends = new Set(stretches.map(({ end }) => end));
  return (text, start, end, [after, before]) => {
    const next = after.exec(text.slice(end, end + 4))?.[0].length ?? 0;
    const last = before.exec(text.slice(Math.max(0, start - 4), start))?.[0].length ?? 0;
    return starts.has(end + next) || ends.has(start - last);
  };
}

/** What a text with no markup in it, or the value of an attribute, becomes where it is written. */
function changesInPlain(
  written: string,
  known: Known,
  digest: (input: string) => string,
): readonly Change[] {
  if (written.trim() === '') return [];
  return readOnce(written, known, () => readInPlain(written, known, digest));
}

/**
 * What a part of a text becomes, read once for the same words in the same
 * place: the tags of an email say "MsoNormal" and one style hundreds of times,
 * and a text that names someone is read again for their first name alone, which
 * changes nothing in what comes after the last one it named. All a reading
 * depends on besides is the same for the whole of a text.
 */
function readOnce(
  written: string,
  { named, ahead, behind, before, room, forms: { cut, disguised, login }, read }: Known,
  reading: () => readonly Change[],
  kind: 'part' | 'tag' = 'part',
): readonly Change[] {
  // What names a number is asked of a part that may hold one: `=?` opens a word an email encodes.
  const label = kind === 'part' && /\p{N}|=\?/u.test(written) ? before() : '';
  // Whom the text named before it: the list only grows.
  const around = [ahead.length, behind.length, label.length, room];
  const place = [kind, named.length, cut, disguised, login, ...around].join();
  const key = `${place}:${ahead}${behind}${label}${written}`;
  const held = read.get(key);
  if (held) return held;
  const changes = reading();
  read.set(key, changes);
  return changes;
}

function readInPlain(
  written: string,
  known: Known,
  digest: (input: string) => string,
): readonly Change[] {
  const { decoded, text, back } = readable(written, known.encoded);
  const tagged = holdsTagsEscaped(written, decoded, known.encoded);
  const changes = tagged
    ? // `&lt;b&gt;Robert&lt;/b&gt; &lt;i&gt;Kesselring&lt;/i&gt;` reads as the page it writes, and as the text it is.
      apartFromEachOther([
        ...changesInThePageOf(decoded, known, digest),
        ...changesIn(text, decoded, known, digest),
      ])
    : changesIn(text, decoded, known, digest);
  const joined = known.forms.cut ? joinedRead(decoded) : undefined;
  if (!joined) return back(changes);
  // What it holds once the words it cuts in two are read whole.
  const all = changesIn(asLookedUp(joined.text), joined.text, known, digest);
  return back(withWordsCut(text, changes, joined, all));
}

/** Whether a text with no tag of its own reads as one that holds some, their signs written as entities or by their codes. */
const holdsTagsEscaped = (written: string, read: string, encoded: boolean): boolean =>
  encoded && read !== written && read.includes('<') && tagsOf(read, true).length > 0;

/** What a page written within a text becomes, cut at the tags it writes. */
function changesInThePageOf(
  page: string,
  known: Known,
  digest: (input: string) => string,
): readonly Change[] {
  const { forms } = known;
  const changes = changesInRich(cutAtItsTags(page, known), known, digest);
  known.forms = forms;
  return changes;
}

/**
 * What an address becomes: what the run writes over the record's own, or the one it gives any other.
 *
 * @param emails - The addresses the record holds, in lower case, each with what the run writes over it.
 */
export function addressWritten(
  address: string,
  { emails, addressOf }: Pick<Known, 'emails' | 'addressOf'>,
  digest: (input: string) => string,
): string {
  const lower = address.toLowerCase();
  const drawn = `redacted-${digest(`redact:email:${lower}`).slice(0, 8)}@${UNDELIVERABLE_DOMAIN}`;
  return emails.get(lower) ?? addressOf(lower, drawn);
}

/**
 * What a text becomes, first to last, none over another.
 *
 * @param text - Its spaces and hyphens written as such ({@link withPlainSeparators}).
 * @param decoded - The same as it is read, the space of an amount among it.
 */
function changesIn(
  text: string,
  decoded: string,
  known: Known,
  digest: (input: string) => string,
): Change[] {
  const links = linksOf(text);
  const inLink = (index: number): boolean => isInOneOf(links, index);
  const found: Found[] = [];
  const add = (
    index: number,
    length: number,
    rank: number,
    replacement: string,
    written?: string,
    starts?: readonly number[],
  ): void => {
    // Written in a link as it is, what holds a space or a question mark would cut it.
    const isWrittenThere = known.encoded && links.length > 0 && inLink(index);
    found.push({
      start: index,
      end: index + length,
      rank,
      replacement: isWrittenThere ? inALink(replacement) : replacement,
      ...(written === undefined ? {} : { written }),
      ...(starts === undefined ? {} : { starts }),
    });
  };
  /** Add a number found by how it is written, which may be anyone's. */
  const addNumber = (start: number, end: number, rank: number, replacement: string): void =>
    add(start, end - start, rank, replacement, text.slice(start, end));

  const plain = known.encoded || known.words.length > 0 ? withoutAccents(text, known.encoded) : '';
  const isSomeone = (local: string): boolean =>
    ownLogin(local, known.together) !== undefined || isSomeoneOf(known.names, local);
  const addAddress = (index: number, length: number, address: string): void =>
    add(index, length, 0, addressWritten(address, known, digest), address);
  if (known.encoded) {
    for (const { start, end, starts, addresses } of emailsIn(text, {
      links,
      held: known.emails,
      isSomeone,
    })) {
      const written = addresses.map((address) => addressWritten(address, known, digest));
      add(start, end - start, 0, written.join(', '), addresses.join(', '), starts);
    }
  } else {
    for (const { index, found: address } of matchesOf(EMAIL_IN_TEXT, text)) {
      addAddress(index, address.length, address);
    }
  }
  if (known.forms.disguised) {
    for (const { start, end, address } of disguisedAddressesIn(
      text,
      known.emails,
      plain,
      isSomeone,
    )) {
      addAddress(start, end - start, address);
    }
  }
  for (const { start, end, replacement } of ownWordsIn(text, plain, known.words, known.encoded)) {
    add(start, end - start, 1, replacement);
  }
  for (const { short, replacement } of known.shorts) {
    for (const [start, end] of shortNamesIn(text, short, known.encoded)) {
      if (!inLink(start)) add(start, end - start, 1, replacement);
    }
  }
  for (const value of known.addresses) {
    for (const [start, end] of addressesIn(text, value.original)) {
      add(start, end - start, 1, replacementOf(value));
    }
  }
  // By itself, for the two names of someone side by side, whatever joins them there.
  const joined = known.encoded ? joinedIn(text, links) : [];
  /** Where an underscore, or the sign of a page's address, joins two names: read on, the second would begin another, "astrid_lindqvist, astrid". */
  const underscored: Array<[number, number]> = [];
  if (joined.length > 0) {
    const { names } = known;
    const inThem =
      names?.inALink ?? ((words: string) => names?.foundIn(words, []).filter(isFullName) ?? []);
    for (const { start, end, replacement } of wordsJoinedIn(text, joined, (words) => [
      ...ownWordsIn(words, withoutAccents(words, true), known.words, true),
      ...inThem(words),
    ])) {
      // The name of an object, "Case__c", once its signs read as spaces.
      if (saysTheWordItself(text, start, end)) continue;
      add(start, end - start, 1, replacement);
      if (!inLink(start)) underscored.push([start, end]);
    }
  }
  if (known.names) {
    // No name is looked for in an address or a link: each is replaced or kept whole.
    const addresses = found
      .filter(({ rank }) => rank === 0)
      .map(({ start, starts = [start], end }) => ownPartOf({ starts, end }));
    const names = known.names.foundIn(
      text,
      [...addresses, ...links, ...underscored],
      known.named,
      known.ahead,
      known.behind,
      known.encoded,
    );
    for (const { start, end, replacement } of names) add(start, end - start, 1, replacement);
  }
  if (known.encoded) {
    for (const { start, end, replacement } of ownTogetherIn(text, plain, known.together)) {
      add(start, end - start, 1, replacement);
    }
  }
  if (known.forms.login || joined.length > 0) {
    for (const { start, end, login, isAPage } of loginsIn(text, links)) {
      const written =
        (isAPage ? undefined : ownLogin(login, known.together)) ??
        known.names?.loginOf?.(login, !isAPage)?.replacement;
      if (written !== undefined) add(start, end - start, 1, written);
    }
  }
  for (const { start, end, digits } of known.encoded ? phonesInLinks(text, links) : []) {
    const written = phoneWrittenInALink(digits, known.phones, known.numberOf !== undefined);
    if (written !== undefined) found.push({ start, end, rank: 4, replacement: written });
  }
  const named = (
    known.encoded
      ? [...bankAccountsIn(text, known.before), ...namedNumbersIn(text, known.before)]
      : ibansOf(text).map(([start, end]) => ({ start, end, kind: 'iban' as const }))
  ).filter(({ start }) => !inLink(start));
  for (const { start, end, kind } of named) addNumber(start, end, 2, REDACTION_TOKENS[kind]);
  const held = heldPhonesIn(
    text,
    new Map([...known.phones].map(([key, { prefix }]) => [key, prefix])),
  );
  // An amount in thousands has the shape of one, "1.250.100.200 €", and the record's phone may.
  const machines = (known.machines ? machineAddressesIn(text) : []).filter(
    ({ start, end }) =>
      !inLink(start) &&
      !held.some((phone) => phone.start < end && phone.end > start) &&
      !besideItsCurrency(
        text.slice(Math.max(0, start - CURRENCY_REACH), start),
        text.slice(end, end + CURRENCY_REACH),
      ),
  );
  for (const { start, end, replaced } of machines) {
    if (replaced) addNumber(start, end, 4, madeUpMachineAddress(text.slice(start, end), digest));
  }
  const isNoOther = apartFrom([...held, ...machines].map(stretchOf));
  const said = known.encoded
    ? phonesSaidIn(text, known.before).filter(
        ({ start, end }) => !inLink(start) && isNoOther(start, end),
      )
    : [];
  /** What is no one's number, but where the record's phone or one the text says is written so. */
  const isNoOnes = apartFrom([...held, ...said, ...named, ...machines].map(stretchOf));
  const figures = (known.encoded ? figuresIn(text, known.before) : []).filter(([start, end]) =>
    isNoOnes(start, end),
  );
  for (const { index, found: nir } of matchesOf(NIR_IN_TEXT, text)) {
    // Fifteen digits after "IMEI" are a device's, though they have the shape.
    const before = text.slice(Math.max(0, index - ACCOUNT_LOOKBACK), index);
    if (inLink(index) || isNamedNoCard(before, nir.replace(/\s/g, ''))) continue;
    if (isInOneOf(figures, index) || said.some(({ start }) => start === index)) continue;
    addNumber(index, index + nir.length, 3, REDACTION_TOKENS.ssn);
  }
  /** What no number is read in: a bank account, a number named, a machine's address, a version, a figure. */
  const apart = [...[...named, ...machines].map(stretchOf), ...figures];
  apart.sort((a, b) => a[0] - b[0]);
  const cards = cardNumbersIn(text, [...apart, ...held.map(ownDigitsOf)]).filter(
    ([start]) => !inLink(start),
  );
  /** Each card with what it takes beside it. */
  const taken = cards.map(([start, end]): [number, number] => [start, end]);
  for (const { start, end, card } of numbersApartFrom(text, { held, ibans: apart, cards })) {
    if (inLink(start)) continue;
    const number = text.slice(start, end);
    // Beside a card, the date stays; a cryptogram goes with the card, and so
    // do digits that are nothing alone.
    if (card !== undefined && DATE_BESIDE_A_CARD.test(number)) continue;
    const replacement =
      card !== undefined && DATE_AND_CRYPTOGRAM.test(number)
        ? undefined
        : numberReplacement(
            number,
            text.slice(Math.max(0, start - ACCOUNT_LOOKBACK), start),
            text.slice(end, end + CURRENCY_REACH),
            known,
            digest,
            decoded.slice(start, end),
            () =>
              start < CODE_REACH
                ? known.before() + text.slice(0, start)
                : text.slice(start - CODE_REACH, start),
          );
    if (replacement !== undefined) addNumber(start, end, 4, replacement);
    else if (card !== undefined) {
      taken[card][0] = Math.min(taken[card][0], start);
      taken[card][1] = Math.max(taken[card][1], end);
    }
  }
  for (const [start, end] of taken) {
    const named = ACCOUNT_BEFORE.test(text.slice(Math.max(0, start - ACCOUNT_LOOKBACK), start));
    const token = isNamedAnIban(text, start) ? REDACTION_TOKENS.iban : REDACTION_TOKENS.card;
    addNumber(start, end, 4, named ? REDACTION_TOKENS.account : token);
  }
  for (const { start, end, digits } of said) {
    addNumber(start, end, 4, madeUpPhone(decoded.slice(start, end), digits, known, digest));
  }
  for (const { start, starts, end, key } of held) {
    const phone = known.phones.get(key);
    if (!phone) continue;
    const replacement = laidOut(decoded.slice(start, end), phone.replacement, known);
    found.push({ start, end, rank: 4, replacement, starts });
  }
  // The first to start wins, the longest of those, then the surest kind: an
  // address holds a name, a number in an IBAN is the IBAN's.
  const all = known.encoded ? asBareNumbers(text, found) : found;
  all.sort((a, b) => a.start - b.start || b.end - a.end || a.rank - b.rank);
  const changes: Change[] = [];
  let at = 0;
  for (const each of all) {
    const start = startPast(each, at);
    if (start === undefined) continue;
    at = each.end;
    // Someone else's stays whole: no name is looked for in it.
    if (each.written !== undefined && known.isTheirs?.(each.written) === false) continue;
    changes.push({ start, end: each.end, replacement: each.replacement });
  }
  return changes;
}

/** Where a line of a rich text ends, in one read at once. */
const LINE_ENDS = '\n||||\n';

/** Whether two parts of a line run together, a tag alone between them: "Dupont</b>06 00". */
const areRunTogether = (one: string, other: string): boolean =>
  /[\p{L}\p{N}/=]$/u.test(one.slice(-2)) && /^[\p{L}\p{N}]/u.test(other);

/** Two parts of a line in one text, each word of theirs apart from the other's. */
export const joinedOnALine = (one: string, other: string): string =>
  one + (areRunTogether(one, other) ? PARTED : '') + other;

/** The tags a rich text is cut at, but for one within a word, which is read whole. */
const tagsCutting = (text: string, encoded: boolean): PageTag[] =>
  tagsOf(text, encoded).filter(
    ({ index, found }) => !encoded || !isWithinAWord(text, index, index + found.length),
  );

/** What a tag says: a comment's words, or the values of its attributes, each on a line of its own. */
function saidInATag(
  tag: string,
  encoded: boolean,
  isOfAName?: (word: string) => boolean,
): string[] {
  if (isAComment(tag)) {
    const { said } = saidInAComment(tag);
    const isRich = encoded && said.includes('<');
    const readings = isRich ? linesReadIn(said, encoded, isOfAName) : [said];
    return readings.flatMap((reading) => [LINE_ENDS, reading]);
  }
  if (!tag.includes('=')) return [];
  const values = tag.replace(
    ATTRIBUTE_VALUE,
    (_all, equals: string, doubleQuoted: string | undefined, singleQuoted: string | undefined) =>
      `${equals}${LINE_ENDS}${doubleQuoted ?? singleQuoted ?? ''}${LINE_ENDS}`,
  );
  return [LINE_ENDS, values];
}

/** A rich text by its lines, in each way they read. */
export interface LinesRead {
  /** With nothing where a tag stands that ends none. */
  joined: string;
  /** With each two words a tag alone stands between apart. */
  parted: string;
  /**
   * As a run that anonymizes everything reads them: what a tag cuts of a name
   * joined, beside what it parts; absent where neither is.
   */
  overTags: readonly string[];
}

/**
 * A rich text as its lines read, for a verification: "Mme <b>Petit</b>", or
 * "Mme&nbsp;Petit", is Mme Petit, and "<p>the waters rose</p>" ends on "rose",
 * as redact reads them. What its tags say in their attributes, and its
 * comments, come after its lines, each on one of its own.
 *
 * @param encoded - Whether it is read as {@link RedactionOptions.encoded} says.
 * @param isOfAName - Whether a word is one of a name it is read for, where
 *   the caller knows them.
 */
export function linesAsRead(
  text: string,
  encoded = false,
  isOfAName?: (word: string) => boolean,
): LinesRead {
  if (!/[<&]/.test(text)) {
    const read = encoded ? readable(text, encoded).text : text;
    return { joined: read, parted: read, overTags: [] };
  }
  const tags = tagsCutting(text, encoded);
  const said = tags.flatMap(({ found }) => saidInATag(found, encoded, isOfAName)).join('');
  const isWithin = (tag: string): boolean => isWithinALine(tag, encoded);
  const read = (between: string): string => {
    let lines = '';
    let at = 0;
    let last = '';
    for (const { index, found: tag } of [...tags, { index: text.length, found: '' }]) {
      const part = text.slice(at, index);
      const ends = tag !== '' && !isWithin(tag) ? LINE_ENDS : '';
      lines += (areRunTogether(last, part) ? between : '') + part + ends;
      last = ends || part.slice(-2) || last;
      at = index + tag.length;
    }
    return lines;
  };
  const withSaid = (lines: string): string => readable(lines + said, encoded).text;
  const overTags =
    encoded && isOfAName
      ? readOverTags(text, tags, isWithin, (word) => isOfAName(wordsAsRead(word)), LINE_ENDS)
      : [];
  return {
    joined: withSaid(read('')),
    parted: withSaid(read(PARTED)),
    overTags: overTags.map(withSaid),
  };
}

/**
 * The same, each reading once: the text as it is, where it holds no markup;
 * one more where a tag stands within a word or between two, "Dupont</b>06 00",
 * which is one word in the first and two in the other; and those of a name a
 * tag cuts beside a word it parts.
 */
export function linesReadIn(
  text: string,
  encoded = false,
  isOfAName?: (word: string) => boolean,
): string[] {
  const { joined, parted, overTags } = linesAsRead(text, encoded, isOfAName);
  const readings = [...new Set([joined, parted, ...overTags])];
  // A page it writes with its tags escaped, one within another as often as it holds one.
  const pages = readings.filter((read) => holdsTagsEscaped(text, read, encoded));
  return pages.length === 0 || text.length <= joined.length
    ? readings
    : [
        ...new Set([
          ...readings,
          ...pages.flatMap((page) => linesReadIn(page, encoded, isOfAName)),
        ]),
      ];
}

/** How much of a part is read for its last words, each entity of it among them. */
const LINE_REACH = 4 * BESIDE_REACH;

/** The end of a line, as far as a name is read by what stands before it. */
const lineBefore = (text: string): string => text.slice(-BESIDE_REACH).replace(/^[^]*[\r\n]/, '');

/** What stands on a line beside a part of it, as it reads: a word it cuts read whole, "M<wbr>me". */
function besideRead(written: string, encoded: boolean): string {
  const { text } = readable(written, encoded);
  return (encoded ? joinedRead(text)?.text : undefined) ?? text;
}

/**
 * What stands on a line before a part of it, a word of its own where a tag
 * alone parts the two: "<b>Contact</b>Mme Petit" says a title, which
 * "ContactMme Petit" does not. But for a title a tag cuts, "M<sup>me</sup>
 * Petit", and one a tag alone parts from a name, "<b>Mme</b><i>Petit</i>".
 *
 * @param encoded - Whether it is read as {@link RedactionOptions.encoded} says.
 */
function aheadOf(ahead: string, part: string, encoded: boolean): string {
  if (!encoded || !areRunTogether(ahead, part)) return ahead;
  const [before] = /\p{L}*$/u.exec(ahead)!;
  const [after] = /^\p{L}*/u.exec(part)!;
  // "12</b>Mme Petit": a title whole after the tag is none it cuts.
  if (before !== '' && after !== '' && mayBeACivility(folded(before + after))) return ahead;
  return ahead + (isATitleBefore(before, after) ? ' ' : PARTED);
}

/** What stands right after each part of a rich text on its line, as far as a name is read by it, by the tag that ends the part. */
function behindEach(text: string, tags: readonly PageTag[], encoded: boolean): string[] {
  const behinds: string[] = [];
  let behind = '';
  for (let at = tags.length - 1; at >= 0; at--) {
    const { index, found: tag } = tags[at];
    const next = index + tag.length;
    const part = text.slice(next, Math.min(tags[at + 1]?.index ?? text.length, next + LINE_REACH));
    const line = joinedOnALine(besideRead(part, encoded), behind);
    behind = isWithinALine(tag, encoded) ? line.slice(0, BESIDE_REACH) : '';
    behinds[at] = behind;
  }
  return behinds;
}

/** How far before a part of a rich text the words that name a number are read, its tags among them. */
const LABEL_REACH = 300;

/** What is worked out where it is first asked for, and kept. */
function once(what: () => string): () => string {
  let said: string | undefined;
  return () => (said ??= what());
}

/** The name of an element or of an attribute as a label in words of its own: "tax Id: ". */
const labelOf = (name: string): string => `${apiNameWords(name.trim()).join(' ')}: `;

/**
 * What names a number right after a tag: the words before it on its line, in
 * the cell or on the line before, or the name of its element where no page
 * shows it by, "<ssn>219456789</ssn>".
 */
function beforeATag(text: string, tag: PageTag): string {
  const element = nameOfAnElement(tag.found);
  if (element !== undefined) return labelOf(element);
  const words = text
    .slice(Math.max(0, tag.index + tag.found.length - LABEL_REACH), tag.index + tag.found.length)
    // The end of the tag it starts within.
    .replace(/^[^<>]*>/, '')
    .replace(/<[^<>]*>/g, (each) => (isWithinALine(each, true) ? '' : '\n'));
  return asLookedUp(besideRead(words, true)).slice(-BESIDE_REACH);
}

/** What the values of a tag's attributes become, its names and its layout kept. */
function changesInTag(
  tag: string,
  known: Known,
  digest: (input: string) => string,
): readonly Change[] {
  if (isAComment(tag)) {
    const { said, at } = saidInAComment(tag);
    if (!known.encoded || !said.includes('<')) {
      return shifted(changesInPlain(said, known, digest), at);
    }
    // What a comment leaves out of the page is read as the page is.
    return shifted(changesInThePageOf(said, known, digest), at);
  }
  if (!tag.includes('=')) return [];
  return readOnce(tag, known, () => readInAttributes(tag, known, digest), 'tag');
}

function readInAttributes(
  tag: string,
  known: Known,
  digest: (input: string) => string,
): readonly Change[] {
  const values = known.encoded ? ANY_ATTRIBUTE_VALUE : ATTRIBUTE_VALUE;
  return [...tag.matchAll(values)].flatMap(
    ({ 1: equals, 2: doubleQuoted, 3: singleQuoted, 4: bare, index }) => {
      const start = index + equals.length;
      const [attribute] = /[\w:.-]*\s*$/.exec(tag.slice(0, index))!;
      const isDrawn =
        known.encoded && isOfADrawing(attribute.trim(), doubleQuoted ?? singleQuoted ?? bare ?? '');
      if (isDrawn) return [];
      known.before = () => labelOf(attribute);
      if (bare === undefined) {
        return shifted(
          changesInPlain(doubleQuoted ?? singleQuoted ?? '', known, digest),
          start + 1,
        );
      }
      // With no quotes, the first space would end it.
      return shifted(changesInPlain(bare, known, digest), start).map((change) => ({
        ...change,
        replacement: change.replacement.replace(/\s/g, '&#32;'),
      }));
    },
  );
}

/** A text cut at its tags, read once however many times it is redacted. */
interface CutAtItsTags {
  text: string;
  tags: readonly PageTag[];
  behinds: readonly string[];
  forms: OtherForms;
  /** What its lines read without the tags that may cut a name (`wordsOverTags.ts`). */
  lines: readonly LineOverTags[];
}

/** The end of a number right before a tag, or its start: "06 12", "+33", "(212)", the first groups of an IBAN. */
const NUMBER_BEFORE_A_TAG = /(?:\d[ ./()-]*|\+ ?|\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{1,4})*\s*)$/;

/** Some words beside a tag as they read: the entities among them, and no sign nobody sees within one. */
export function wordsAsRead(words: string): string {
  const read = words.includes('&') ? readable(words, true).text : words;
  return joinedRead(read)?.text ?? read;
}

/**
 * Where a name of the run, a value of the record, a login or a number may
 * begin in the words before a tag, and go on after it.
 */
function lastBeginningOf({
  names,
  words: values,
  emails,
  together,
  encoded,
}: Known): LastBeginning {
  const several = values.filter(({ words }) => words.several);
  const mayNameOne = names !== undefined || together.length > 0;
  // An address of theirs with the word alone, "zq at <b>acme.example</b>".
  const mailboxes = Array.from(emails.keys(), (address) => address.slice(0, address.indexOf('@')));
  return (words) => {
    // Any place will do in words that read otherwise than written: they are read whole.
    const text = wordsAsRead(words);
    const last = names ? (names.lastBeginning?.(text) ?? 0) : -1;
    if (last >= 0) return Math.min(last, words.length - 1);
    if (several.length > 0) {
      const plain = withoutAccents(text, encoded);
      if (several.some((value) => value.words.mayStandIn(plain))) return words.length - 1;
    }
    const lower = mailboxes.length > 0 ? text.toLowerCase() : '';
    const mayBegin =
      mailboxes.some((mailbox) => lower.includes(mailbox)) ||
      (mayNameOne && mayHoldALogin(text)) ||
      NUMBER_BEFORE_A_TAG.test(text) ||
      ACCOUNT_BEFORE.test(text);
    return mayBegin ? words.length - 1 : -1;
  };
}

/** The changes of each part of a rich text between two tags that stand over what a line reads. */
type InItsParts = (change: Change) => readonly Change[];

/**
 * Whether a number a line reads over its tags is one: the record's phone, one
 * the word before it says is an account's, one its tags cut between two
 * digits, "06 1<b>2 34 56 78</b>", one half of which was read as a number that
 * proves nothing, "12 06 12 34</b> 56 78", or one that proves what it is, all
 * of it or from one of its groups on ({@link provenNumbersIn}). An amount or
 * two counts beside one another in a page have the shape of a phone, "12
 * <i>500</i> 000".
 */
function isANumberOverTags(
  line: LineOverTags,
  change: Change,
  proven: readonly ProvenNumber[],
  known: Known,
  inItsParts: InItsParts,
): boolean {
  const { text, read, at, from } = line;
  const { start, end, replacement } = change;
  const number = text.slice(start, end);
  const isItsPhone = [...known.phones.values()].some(
    (phone) => laidOut(number, phone.replacement, known) === replacement,
  );
  if (isItsPhone) return true;
  if (isCutWithinItsDigits(line, change)) return true;
  if (replacement === REDACTION_TOKENS.account && ACCOUNT_BEFORE.test(text.slice(0, start))) {
    return true;
  }
  if (proven.some((number) => number.start < end && start < number.end)) return true;
  if (provesWithoutCounts(text.slice(start, end))) return true;
  const parts = inItsParts({
    start: read.startOf(start + at) + from,
    end: read.endOf(end + at) + from,
    replacement,
  });
  return parts.length === 1 && !/[@\p{L}]/u.test(parts[0]!.replacement);
}

/** How many groups of digits at either end of a number may be a count's beside it, "12 06 12 34 56 78". */
const COUNTS_BESIDE = 2;

/** The most digits of a number with the counts beside it: past it, digits are a list of counts. */
const MOST_DIGITS_BESIDE_COUNTS = 26;

/** Whether a number proves what it is once the counts beside it are left out: "12 06 12 34 56 78 12". */
function provesWithoutCounts(number: string): boolean {
  if (digitsOf(number).length > MOST_DIGITS_BESIDE_COUNTS) return false;
  const groups = Array.from(number.matchAll(/\+?\d+/g), ({ 0: group, index }) => ({
    start: index,
    end: index + group.length,
  }));
  const [firsts, lasts] = [groups.slice(0, COUNTS_BESIDE + 1), groups.slice(-COUNTS_BESIDE - 1)];
  return firsts.some(({ start }) =>
    lasts.some(({ end }) => end > start && provenNumbersIn(number.slice(start, end)).length > 0),
  );
}

/** What a line of a rich text becomes, of what it reads over its tags. */
function changesOverTags(
  line: LineOverTags,
  known: Known,
  digest: (input: string) => string,
  inItsParts: InItsParts,
): Change[] {
  const { text, ahead, behind } = line;
  known.ahead = lineBefore(besideRead(ahead, known.encoded));
  known.behind = besideRead(behind, known.encoded);
  // Told of the text with its tags, "zq (<b>at</b>) acme.example" spells none.
  known.forms = { ...formsOf(text, known.emails, known.encoded), disguised: true };
  const found = changesInPlain(text, known, digest);
  known.ahead = '';
  known.behind = '';
  const isANumber = ({ start, end }: Change): boolean => !/\p{L}/u.test(text.slice(start, end));
  if (!found.some(isANumber)) return [...found];
  const proven = provenNumbersIn(text);
  return found.filter(
    (change) => !isANumber(change) || isANumberOverTags(line, change, proven, known, inItsParts),
  );
}

/**
 * A text read by {@link withLineEnds} with the name of each element no page
 * has in its place, a label before what it holds: "<ssn>219456789</ssn>".
 * Read for the numbers a word names alone: no name is looked for in a tag.
 *
 * @param text - The text, its tags as they are.
 * @param lines - The same, through {@link withLineEnds}.
 */
export function withElementsNamed(text: string, lines: string): string {
  if (!text.includes('</')) return lines;
  let labelled = '';
  for (const { index, found } of tagsOf(text, true)) {
    const name = nameOfAnElement(found);
    if (name === undefined) continue;
    const at = index + found.indexOf(name);
    labelled += `${lines.slice(labelled.length, at)}${name}:`;
  }
  return labelled + lines.slice(labelled.length);
}

/**
 * A text of one line with an end of line for each tag that ends one, and for
 * those before its first word or after its last, one character for one: a
 * name before "<br>", or in "<b>Astrid</b>", is alone on its line. What a tag
 * says in its attributes stays, on a line of its own.
 */
export function withLineEnds(text: string): string {
  if (!text.includes('<')) return text;
  const tags = tagsOf(text, true).map(({ index, found }) => ({
    start: index,
    end: index + found.length,
    // A comment is read by itself, and what it stands between by `withTagsLeftOut`.
    ends: !isWithinALine(found, true) || isAComment(found),
  }));
  const isBlank = (from: number, to: number): boolean => text.slice(from, to).trim() === '';
  let first = 0;
  for (const { start, end } of tags) {
    if (!isBlank(first, start)) break;
    first = end;
  }
  let last = text.length;
  for (const { start, end } of [...tags].reverse()) {
    if (!isBlank(end, last)) break;
    last = start;
  }
  let lines = '';
  let at = 0;
  for (const { start, end, ends } of tags) {
    if (!ends && start >= first && end <= last) continue;
    const said = text.slice(start + 1, end - 1);
    lines += `${text.slice(at, start)}\n${said.includes('=') || said.startsWith('!--') ? said : '|'.repeat(said.length)}\n`;
    at = end;
  }
  return lines + text.slice(at);
}

/** What a run knows of the words a tag cuts, each as it is written there. */
export interface KnownOverTags {
  /** Whether a word is one of a name the text is read for. */
  isOfAName: (word: string) => boolean;
  howKnown: HowKnown;
  /** Where the phones of the record stand in a line ({@link phonesInALineOf}). */
  phonesIn: PhonesIn;
}

/**
 * The changes of a text of one line that holds tags, with those of what it
 * reads without them, "Marie <b>Dupont</b>", as {@link redactText} has them.
 *
 * @param changes - Those of the text as it is written, in order.
 * @param changesOf - What a line of it becomes.
 */
export function withTagsLeftOut(
  text: string,
  changes: readonly Change[],
  changesOf: (line: string) => readonly Change[],
  known: KnownOverTags,
): readonly Change[] {
  if (!text.includes('<')) return changes;
  const tags = tagsOf(text, true);
  // What a comment leaves out of the page is read as the page is.
  const inComments = tags
    .filter(({ found }) => isAComment(found))
    .flatMap(({ index, found }) => {
      const { said, at } = saidInAComment(found);
      return shifted(withTagsLeftOut(said, [], changesOf, known), index + at);
    });
  const all = besides(changes, inComments);
  const lines = linesOverTags(
    text,
    tags,
    (tag) => isWithinALine(tag, true),
    (words) => words.length - 1,
    known.isOfAName,
    known.phonesIn,
  );
  if (lines.length === 0) return all;
  const read = lines.map((line) => ({ line, found: changesOf(line.text) }));
  return changesWithLines(text, tags, all, read, known);
}

/** A line of a rich text without its tags, and what becomes of what it reads. */
interface LineChanged {
  line: LineOverTags;
  found: readonly Change[];
}

/** The changes of a rich text, each part of it read by itself, with those its lines read without their tags. */
function changesWithLines(
  text: string,
  tags: readonly PageTag[],
  changes: readonly Change[],
  read: readonly LineChanged[],
  { isOfAName, howKnown }: Omit<KnownOverTags, 'phonesIn'>,
): readonly Change[] {
  const found = read.flatMap(foundInTheText);
  const own = withoutThoseCut(text, tags, changes, found, isOfAName);
  const within = found.filter(({ isOverATag }) => !isOverATag);
  return withWordsOverTags(
    text,
    besides(withNamesReadWhole(own, within, text), within),
    read,
    howKnown,
  );
}

/**
 * The changes of the parts read by themselves, with each name a line reads
 * more of within one of them in place of what the part reads there:
 * "_Rose_Waters.pdf" after "Scan<b>" holds the two names of someone, and
 * "Waters" alone by itself. One that takes no more than a half of another name
 * is read from the middle of its line, and gives way.
 */
function withNamesReadWhole(
  own: readonly Change[],
  within: readonly Change[],
  text: string,
): readonly Change[] {
  const isAName = ({ start, end, replacement }: Change): boolean =>
    !replacement.includes('@') && !/\d/.test(text.slice(start, end));
  const whole = apartFromEachOther(within).filter((each) => {
    const held = isAName(each) ? overlapping(own, each) : [];
    const isPartOfIt = (one: Change): boolean =>
      isAName(one) && each.start <= one.start && one.end <= each.end;
    const [first] = held;
    if (!first || !held.every(isPartOfIt)) return false;
    return each.start < first.start || held.at(-1)!.end < each.end;
  });
  return whole.length === 0 ? own : besides(whole, own);
}

/** What a line reads, where it stands in the text. */
interface FoundInTheText extends Change {
  /** Whether it is over a tag, and not within one part, told by what is before its tag: "Mme <b>Petit</b>". */
  isOverATag: boolean;
  /** What of the text was read with it, start and end. */
  read: readonly [start: number, end: number];
}

function foundInTheText({ line, found }: LineChanged): FoundInTheText[] {
  const startOf = (place: number): number => line.read.startOf(place + line.at) + line.from;
  const endOf = (place: number): number => line.read.endOf(place + line.at) + line.from;
  const read = [startOf(0), endOf(line.text.length)] as const;
  return found.map(({ start, end, replacement }) => ({
    start: startOf(start),
    end: endOf(end),
    replacement,
    isOverATag: runsOverATag(line, start + line.at, end + line.at),
    read,
  }));
}

/** What replaces a number: a token, "[CARD NUMBER]", or another number. */
const REPLACES_A_NUMBER = /^(?:\[[^\]]*\]$|[+(]?\d)/;

/**
 * The changes of a rich text, each part of it read by itself, but for those
 * its lines read better, with what is past a tag: one that ends or starts
 * within a word the tag cuts, "Mme Waters R<span>ef 12</span>", whose "R" was
 * an initial; one that goes on past what a line reads over the tag; and half
 * of a number it reads there, "4111 1111 <b>1111 1111</b>" being no phones. The
 * end of an IBAN with the day of the date after it, "FR76 3000 6000 0112 3456
 * <i>7890 189 12/03/2026</i>", was a phone, and the rest of the IBAN stayed in
 * clear. An address keeps its place, whatever its line reads.
 */
function withoutThoseCut(
  text: string,
  tags: readonly PageTag[],
  changes: readonly Change[],
  found: readonly FoundInTheText[],
  isOfAName: (word: string) => boolean,
): readonly Change[] {
  if (found.length === 0) return changes;
  const cuts = cutsWithinAWord(text, tags);
  const all = apartFromEachOther(found.filter(({ replacement }) => !replacement.includes('@')));
  const over = apartFromEachOther(all.filter(({ isOverATag }) => isOverATag));
  const isReadBetter = (start: number, end: number): boolean => {
    if (cuts.has(start) || cuts.has(end)) {
      return overlapping(all, { start, end }).length > 0;
    }
    return over
      .slice(...overlappedBy(over, [start, end], (each) => [each.start, each.end]))
      .some((each) => {
        const isTaken =
          start < each.start || each.end < end || REPLACES_A_NUMBER.test(each.replacement);
        return isTaken && each.read[0] <= start && end <= each.read[1];
      });
  };
  /** Whether a word of a name is in none of what its lines read: they read less than its part. */
  const losesAName = (start: number, end: number): boolean =>
    without({ start, end }, overlapping(all, { start, end })).some((left) =>
      (text.slice(left.start, left.end).match(/[\p{L}\p{M}]{2,}/gu) ?? []).some(isOfAName),
    );
  /** Whether a tag says it: what its line reads is another's. */
  const isInATag = (start: number, end: number): boolean => {
    const [first, past] = overlappedBy(tags, [start, end], (tag) => [
      tag.index,
      tag.index + tag.found.length,
    ]);
    return first < past;
  };
  return runsOf(text, changes).flatMap((run) => {
    const [start, end] = [run[0].start, run.at(-1)!.end];
    const keeps =
      run.some(({ replacement }) => replacement.includes('@')) ||
      isInATag(start, end) ||
      !isReadBetter(start, end) ||
      losesAName(start, end);
    return keeps ? run : [];
  });
}

/**
 * Some changes in order, those that nothing but a space parts together: a name
 * is written by its words, "R. " then "Waters". A number is by itself.
 */
function runsOf(text: string, changes: readonly Change[]): Change[][] {
  const runs: Change[][] = [];
  let end = -1;
  let wasANumber = false;
  for (const change of changes) {
    const isANumber = /\d/.test(text.slice(change.start, change.end));
    const goesOn = end >= 0 && !isANumber && !wasANumber;
    if (goesOn && text.slice(end, change.start).trim() === '') runs.at(-1)!.push(change);
    else runs.push([change]);
    end = change.end;
    wasANumber = isANumber;
  }
  return runs;
}

/** Of some changes that may be over one another, those that start first and take the most, in order. */
function apartFromEachOther<T extends Change>(changes: readonly T[]): T[] {
  const apart: T[] = [];
  for (const change of [...changes].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if ((apart.at(-1)?.end ?? 0) <= change.start) apart.push(change);
  }
  return apart;
}

/** Where each run of tags that stands within a word or a number starts and ends, or between its sign and it. */
function cutsWithinAWord(text: string, tags: readonly PageTag[]): ReadonlySet<number> {
  const cuts = new Set<number>();
  for (let at = 0; at < tags.length;) {
    const start = tags[at].index;
    let end = start;
    let isWithin = true;
    for (; at < tags.length && tags[at].index === end; at++) {
      isWithin &&= isWithinALine(tags[at].found, true);
      end += tags[at].found.length;
    }
    if (!isWithin) continue;
    const before = text.slice(Math.max(0, start - 2), start);
    const after = text.slice(end, end + 2);
    const isAWord = /\p{L}$/u.test(before) && /^\p{L}/u.test(after);
    if (isAWord || (/[\d+]$/.test(before) && /^\d/.test(after))) cuts.add(start).add(end);
  }
  return cuts;
}

/** Some changes of a text, in order, with those of others that are over none of them. */
function besides(changes: readonly Change[], others: readonly Change[]): Change[] {
  if (others.length === 0) return [...changes];
  const all: Change[] = [];
  let next = 0;
  // A line read in two ways gives those of the second after those of the first.
  for (const other of [...others].sort((a, b) => a.start - b.start || b.end - a.end)) {
    while (next < changes.length && changes[next].end <= other.start) all.push(changes[next++]);
    const isFree = next === changes.length || other.end <= changes[next].start;
    if (isFree && (all.at(-1)?.end ?? 0) <= other.start) all.push(other);
  }
  return [...all, ...changes.slice(next)];
}

function cutAtItsTags(text: string, known: Known): CutAtItsTags {
  const tags = tagsCutting(text, known.encoded);
  return {
    text,
    tags,
    behinds: known.names ? behindEach(text, tags, known.encoded) : [],
    forms: formsOf(text, known.emails, known.encoded),
    lines: known.encoded
      ? linesOverTags(
          text,
          tags,
          (tag) => isWithinALine(tag, true),
          lastBeginningOf(known),
          (word) => isAWordOfAName(wordsAsRead(word), known),
          phonesInALineOf(new Map([...known.phones].map(([key, { prefix }]) => [key, prefix]))),
        )
      : [],
  };
}

/** Whether a word is the first or the last name of the record, or a login made of them. */
function isTheirOwn(word: string, together: readonly OwnTogether[]): boolean {
  const name = folded(word);
  return (
    together.some(({ first, last }) => first === name || last === name) ||
    ownLogin(word, together) !== undefined
  );
}

/** Whether a word a tag cuts is one of a name the text is read for, or a login made of one. */
function isAWordOfAName(word: string, { names, together }: Known): boolean {
  if (names?.isOfAName?.(word) ?? true) return true;
  return isTheirOwn(word, together) || names?.loginOf?.(word) !== undefined;
}

/**
 * The changes of a page with those of the two names of someone it writes
 * apart, "<td>Robert</td><td>Kesselring</td>", none over another.
 *
 * @param named - As {@link NamesAround.foundIn} takes it.
 */
export function withNamesApart(
  text: string,
  changes: readonly Change[],
  names: NamesAround | undefined,
  named?: NamedInText[],
): readonly Change[] {
  if (!names?.foundApart || !text.includes('<') || !mayNameApart(text)) return changes;
  const tags = tagsOf(text, true);
  const { text: page, back } = readable(withTagsAsSigns(text, tags), true);
  return besides(changes, back(names.foundApart(page, linksOf(page), named)));
}

/**
 * A page with a sign for each character of its tags, as the names it writes
 * in two cells are read; undefined for a text with no tag.
 */
export function pageByItsCells(text: string): string | undefined {
  if (!text.includes('<')) return undefined;
  const tags = tagsOf(text, true);
  return tags.length === 0 ? undefined : readable(withTagsAsSigns(text, tags), true).text;
}

/** The names {@link NamesAround.foundApart} finds in a page, for a verification that reads it by its lines. */
export function namesApartIn(text: string, names: NamesAround): NameFound[] {
  const found: NameFound[] = [];
  withNamesApart(text, [], {
    ...names,
    foundApart: (...read) => {
      found.push(...(names.foundApart?.(...read) ?? []));
      return [];
    },
  });
  return found;
}

/** What a rich text becomes, each part between two tags by itself, and what its tags say. */
function changesInRich(
  { text, tags, behinds, forms, lines }: CutAtItsTags,
  known: Known,
  digest: (input: string) => string,
): Change[] {
  const changes: Change[] = [];
  let at = 0;
  let ahead = '';
  // A quote that opens before a tag, "'<b>Dr</b> Rand'", is told by the word in it.
  const upTo = (line: string): string => lineBefore(known.encoded ? asLookedUp(line) : line);
  const before = (line: string, part: string): string =>
    known.encoded && /['\u2019]$/.test(line) && /^\p{L}/u.test(part)
      ? asLookedUp(line + part.charAt(0)).slice(0, -1)
      : line;
  known.forms = forms;
  for (const [place, { index, found: tag }] of tags.entries()) {
    const part = text.slice(at, index);
    ahead = aheadOf(ahead, part, known.encoded);
    known.ahead = before(ahead, part);
    known.behind = behinds[place] ?? '';
    known.before = place > 0 ? once(() => beforeATag(text, tags[place - 1])) : NOTHING;
    for (const change of shifted(changesInPlain(part, known, digest), at)) changes.push(change);
    const parted = known.encoded ? readsAs({ index, found: tag }, text, 0) : '';
    ahead =
      known.names && isWithinALine(tag, known.encoded)
        ? upTo(ahead + besideRead(part.slice(-LINE_REACH), known.encoded) + parted)
        : '';
    known.ahead = '';
    known.behind = '';
    for (const change of shifted(changesInTag(tag, known, digest), index)) changes.push(change);
    at = index + tag.length;
  }
  const rest = text.slice(at);
  known.ahead = before(aheadOf(ahead, rest, known.encoded), rest);
  const last = tags.at(-1);
  known.before = last ? once(() => beforeATag(text, last)) : NOTHING;
  for (const change of shifted(changesInPlain(rest, known, digest), at)) {
    changes.push(change);
  }
  known.ahead = '';
  known.before = NOTHING;
  if (lines.length === 0) return changes;
  const inItsParts: InItsParts = (change) => overlapping(changes, change);
  const read = lines.map((line) => ({
    line,
    found: changesOverTags(line, known, digest, inItsParts),
  }));
  return [
    ...changesWithLines(text, tags, changes, read, {
      isOfAName: (word) => isAWordOfAName(word, known),
      howKnown: (address) => howKnownIs(address, known),
    }),
  ];
}

/**
 * Whether what stands before the sign of an address is made of names, each
 * word of it one but for an initial and a number: "astrid.lindqvist",
 * "a.lindqvist2"; none of "Emailastrid.lindqvist", which a label begins.
 */
export function isMadeOfNames(local: string, isOfAName: (word: string) => boolean): boolean {
  const words = (local.match(/[\p{L}\p{M}]+/gu) ?? []).filter((word) => word.length > 1);
  return words.length > 0 && words.every(isOfAName);
}

/** How the run knows an address: the record's, or made of the name of someone it copies, "astrid.lindqvist", or a login. */
function howKnownIs(address: string, { emails, names, together }: Known): ReturnType<HowKnown> {
  if (emails.has(address.toLowerCase())) return 'held';
  const local = address.slice(0, address.indexOf('@'));
  const isOfAName = (word: string): boolean =>
    names?.isOfAName?.(word) === true || isTheirOwn(word, together);
  if (ownLogin(local, together) !== undefined || isMadeOfNames(local, isOfAName)) return 'named';
  return isSomeoneOf(names, local) ? 'theirs' : undefined;
}

/** Whether a redacted text is longer than its field takes: see {@link withinLength}. */
export const outgrows = (text: string, length: number | undefined): boolean =>
  length !== undefined && length > 0 && text.length > length;

/**
 * The changes of a text, with that of the address it ends on where its field
 * left no room for the rest, "rkessler@halvorsen-l" ({@link RedactionOptions.readWithin}).
 *
 * @param emails - The addresses the record holds, in lower case, each with what the run writes over it.
 */
export function withItsEnd(
  text: string,
  changes: readonly Change[],
  { emails, addressOf }: Pick<Known, 'emails' | 'addressOf'>,
  { digest, length, readWithin = length, isTheirs }: RedactionOptions,
): Change[] {
  const all = [...changes];
  if (readWithin === undefined || !(readWithin > 0) || text.length < readWithin) return all;
  const cut = addressCutAtTheEnd(text, emails.keys());
  if (!cut || all.some(({ start, end }) => start < cut.start && end > cut.start)) return all;
  const isFound = all.some(({ start, end }) => start === cut.start && end === text.length);
  const isHeld = emails.has(cut.address.toLowerCase());
  if (!isHeld && (isFound || isTheirs?.(cut.address) === false)) return all;
  return [
    ...all.filter(({ end }) => end <= cut.start),
    {
      start: cut.start,
      end: text.length,
      replacement: addressWritten(cut.address, { emails, addressOf }, digest),
    },
  ];
}

/**
 * A text with the personal data it holds replaced, and the rest as it was:
 * see the module's comment for what is replaced, and by what. The markup of a
 * rich text stays as it is, and so do its entities, a space written as one,
 * `&nbsp;`, read as a space; the values of its attributes — a `mailto:` link,
 * an image's alternative text — are redacted as its text is. Given its
 * field's length, the redacted text is then held to it (`withinLength`).
 *
 * @returns The text itself when it holds nothing to redact and fits.
 */
export function redactText(text: string, options: RedactionOptions): string {
  const known = knownOf(options);
  // The bodies a raw message writes encoded, each read by itself.
  const parts = (known.encoded ? partsOfAMessage(text) : [{ start: 0, written: text }])
    .filter(({ isAFile }: PartOfAMessage) => !isAFile)
    .map(({ start, written, reading }: PartOfAMessage) => ({
      start,
      reading,
      read: cutAtItsTags(reading?.text ?? written, known),
    }));
  const changes = (): Change[] =>
    parts.flatMap(({ start, reading, read }) => {
      const rich = changesInRich(read, known, options.digest);
      const own = known.encoded ? withNamesApart(read.text, rich, known.names, known.named) : rich;
      return shifted(reading?.back(own) ?? own, start);
    });
  let all = changes();
  // Whom one paragraph names, another names again by their first name.
  const isInParts = parts.length > 1 || parts.some(({ read }) => read.tags.length > 0);
  if (isInParts && known.named.length > 0) all = changes();
  const written = (): string => {
    // The header that says the charset of a body stands before it.
    if (parts.length > 1) all.sort((a, b) => a.start - b.start);
    if (!known.encoded) return changed(text, all);
    const inTheText = withItsEnd(text, all, known, options);
    return changed(
      text,
      withTheNameCut(text, inTheText, known.names, options.readWithin ?? options.length),
    );
  };
  let redacted = written();
  if (options.numberOf && outgrows(redacted, options.length)) {
    // Each number in no more characters than the one it replaces, rather than the end of the text.
    known.room = 0;
    all = changes();
    redacted = written();
  }
  const held = withinLength(redacted, options.length, {
    everyForm: known.encoded,
    lostItsEnd: options.lostItsEnd,
  });
  return held === text ? text : held;
}

/**
 * The names of `names` a text holds where redact looks for them: out of its
 * links and its addresses, and each part of a rich text by itself, with what
 * stands beside it on its line. Read again so, a text redact wrote holds none.
 *
 * @param encoded - Whether it is read as {@link RedactionOptions.encoded}
 *   says: the full names its links hold are then among them.
 */
export function namesReadIn(text: string, names: NamesAround, encoded = false): NameFound[] {
  const found: NameFound[] = [];
  const { lastBeginning, isOfAName, loginOf } = names;
  redactText(text, {
    names: {
      companies: [],
      ...(lastBeginning ? { lastBeginning } : {}),
      ...(isOfAName ? { isOfAName } : {}),
      ...(encoded && loginOf
        ? {
            loginOf: (login, isSaid) => {
              const held = loginOf(login, isSaid);
              if (held) found.push({ start: 0, end: login.length, ...held });
              return undefined;
            },
          }
        : {}),
      foundIn: (...read) => {
        found.push(...names.foundIn(...read));
        return [];
      },
      foundApart: (...read) => {
        found.push(...(names.foundApart?.(...read) ?? []));
        return [];
      },
      inALink: (words) => {
        found.push(...names.foundIn(words, []).filter(isFullName));
        return [];
      },
    },
    digest: () => '0'.repeat(64),
    encoded,
  });
  return found;
}

/** An encoded word of an email's headers, which its first half alone says nothing by. */
const ENCODED_WORD = /=\?[^\s?]+\?[bq]\?[^\s?]*\?=/gi;

/** Where a cut never falls: see {@link wholesOf}. */
interface Wholes {
  wholes: Array<[number, number]>;
  tags: PageTag[];
}

/**
 * Where the addresses, the encoded words, the tokens and the tags of a text
 * stand, start and end: a cut never falls within one.
 *
 * @param everyForm - Whether it never falls within an entity either, nor
 *   within what Word and a page declare between brackets.
 */
function wholesOf(text: string, everyForm: boolean): Wholes {
  const spans = (pattern: RegExp): Array<[number, number]> =>
    [...matchesOf(pattern, text)].map(({ index, found }) => [index, index + found.length]);
  const tokens: Array<[number, number]> = [];
  for (const token of WHOLE_TOKENS) {
    for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + token.length)) {
      tokens.push([at, at + token.length]);
    }
  }
  const tags = everyForm ? everyMarkupIn(text) : markupIn(text);
  const encoded = text.includes('=?') ? spans(ENCODED_WORD) : [];
  return {
    wholes: [
      ...spans(EMAIL_IN_TEXT),
      ...encoded,
      ...tokens,
      ...(everyForm ? entitiesIn(text) : []),
      ...tags.map(({ index, found }): [number, number] => [index, index + found.length]),
    ],
    tags,
  };
}

/**
 * How far before the bound a cut looks for the end of a word. Past it, a text
 * with no space near its end — addresses run together by a semicolon, a
 * sentence in Japanese — is cut at a character: cut at a word, it was emptied.
 */
const WORD_REACH = 40;

/** How a text is held to its field's length. */
interface HeldToItsLength {
  /** Whether every form a text writes is read, as {@link RedactionOptions.encoded} says. */
  everyForm?: boolean | undefined;
  /** Told when what the cut left out said something. */
  lostItsEnd?: (() => void) | undefined;
}

/** Whether a cut there falls between the two halves of a character written in two code units. */
function splitsPair(text: string, at: number): boolean {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

/**
 * A redacted text held to its field's length. An address redact writes is
 * longer than a short one it replaces, and a token than the number it
 * replaces: a text the org held at its limit came out longer, and the org
 * refused the record as too long.
 *
 * The length is counted as the org counts a text field's, in UTF-16 code
 * units, as `String.length` does: an emoji is two (probed: 254 letters and an
 * emoji are refused by a field of 255). A value read from a field never
 * exceeds the length its describe gives.
 *
 * The cut falls at a word, once every replacement is made — Frozen's record
 * ids too —, and a word it would fall within is left out whole: what is left
 * of an address cut in two is no address, and one a control would take for a
 * real one. A token is left out whole though it holds a space, "[ACCOUNT"
 * being none, and so is a tag of a rich text, whose edge ends a word. Where no
 * word ends near the bound, or a cut at a word would leave nothing, it falls
 * at a character instead, out of any address, token or tag, and never between
 * the two halves of an emoji. The spaces it would end on go.
 *
 * Where every form is read, no entity is cut in two either, nor a tag with a
 * bracket in its attributes, and what the text opened before the cut and
 * closed after it is closed again (`cutPage.ts`), within the length.
 *
 * @param length - The most characters the field takes; undefined or zero, no bound.
 * @returns The text itself when it fits.
 */
export function withinLength(
  text: string,
  length: number | undefined,
  { everyForm = false, lostItsEnd }: HeldToItsLength = {},
): string {
  if (length === undefined || !(length > 0) || text.length <= length) return text;
  const wholes = wholesOf(text, everyForm);
  let end = endWithin(text, length, wholes, everyForm);
  let closing = everyForm ? closingAt(wholes.tags, end) : '';
  // Room is made for what closes it: cut shorter, it may have more to close.
  for (let bound = length, tries = 0; closing !== '' && end + closing.length > length; tries++) {
    bound = Math.min(bound - 1, length - closing.length);
    if (bound <= 0 || tries === CLOSING_TRIES) {
      end = endWithin(text, length, wholes, everyForm);
      closing = '';
    } else {
      end = endWithin(text, bound, wholes, everyForm);
      closing = closingAt(wholes.tags, end);
    }
  }
  if (saysSomething(text.slice(end))) lostItsEnd?.();
  return `${text.slice(0, end).trimEnd()}${closing}`;
}

/** How many times a cut is made shorter for what closes the text to fit. */
const CLOSING_TRIES = 8;

/** Where a text is cut to a length: see {@link withinLength}. */
function endWithin(
  text: string,
  length: number,
  { wholes, tags }: Wholes,
  everyForm: boolean,
): number {
  const edges = new Set(tags.flatMap(({ index, found }) => [index, index + found.length]));
  const isSpace = (at: number): boolean => /\s/.test(text.charAt(at));
  /** Whether a cut there splits no word: a space or a tag's edge on either side. */
  const endsWord = (at: number): boolean =>
    at === 0 || isSpace(at) || isSpace(at - 1) || edges.has(at);
  /** Where a cut falls once out of every address, token and tag it would split. */
  const outOfWholes = (at: number): number => {
    let end = at;
    for (;;) {
      const within = wholes.find(([start, stop]) => start < end && end < stop);
      const start = within?.[0] ?? (everyForm ? startOfATagOver(text, end) : undefined);
      if (start === undefined) return end;
      end = start;
    }
  };
  let atWord = length;
  for (;;) {
    atWord = outOfWholes(atWord);
    if (endsWord(atWord)) break;
    while (!endsWord(atWord)) atWord--;
  }
  const kept = text.slice(0, atWord);
  const isLeftEmpty = everyForm ? !showsSomething(kept) : kept.trim() === '';
  if (atWord >= length - WORD_REACH && !isLeftEmpty) return atWord;
  let atCharacter = length;
  for (;;) {
    atCharacter = outOfWholes(atCharacter);
    if (!splitsPair(text, atCharacter)) break;
    atCharacter--;
  }
  return Math.max(atWord, atCharacter);
}
