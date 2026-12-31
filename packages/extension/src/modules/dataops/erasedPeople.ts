/**
 * The people an erasure does away with, as the texts that name them are read:
 * their names, their addresses, their numbers and the date they were born,
 * and what the erasure writes over each.
 *
 * An erasure wrote over the fields of a person's records and left the texts
 * beside them: a description still said "Robert Kessler called from (212)
 * 555-0199", on a contact said erased. A text is read here by what a masking
 * of everything reads it by (`redactText`, `redactShortText`), so that the two
 * never disagree on what names someone.
 *
 * A masking of everything replaces the addresses and the numbers of anyone. An
 * erasure is of one person: "bill to accounts@buyer.example" on a deal of
 * theirs is their buyer's, and stays. A text of another record loses what is
 * theirs alone; one of their own, once it says something of them, the others
 * with it, which are theirs as often: "called from his new number".
 *
 * Pure: values and a text in, the text without them out.
 */

import { createHmac } from 'node:crypto';

import { personaPartOf } from '../autopilot/SmartAnonymizer.js';
import { knownValuesOf } from './AnonymizationEngine.js';
import type { DescribedField } from './DataQualityScanner.js';
import { isAddressPartNamed, NAMED_BY_A_RULE } from './everyPersonalField.js';
import type { RuleOnItsField } from './fieldTakes.js';
import { folded } from './firstNameAlone.js';
import { isFirstNameField, isLastNameField } from './firstNameFields.js';
import { isLookedForInOneLine, readsAsOneLine } from './oneLineTextsInPlace.js';
import { ownLogin, ownTogether, type OwnTogether } from './namesRunTogether.js';
import { ownNamesOf } from './ownNames.js';
import { partOfAPersonsAddress } from './personAddress.js';
import { redactShortText } from './shortTextRedaction.js';
import {
  knownValuesLeftIn,
  phonesOf,
  REDACTED_VALUE_TOKEN,
  redactText,
  type KnownValue,
  type NamesAround,
} from './textRedaction.js';

type Row = Readonly<Record<string, unknown>>;

/** One record of a person, as an erasure read it, and what it writes there. */
export interface ErasedRecord {
  record: Row;
  /** The record once written over; absent, its fields are emptied, or it is deleted. */
  masked?: Row;
  /** The fields it writes over, each with the rule it does it by. */
  rules: readonly RuleOnItsField[];
}

/** A field a text stands in. */
export interface TextRead {
  objectApiName: string;
  field: Pick<DescribedField, 'name' | 'type' | 'length'>;
  /**
   * Whether the text is one of a record that hangs from the person's: a town
   * or a postal code of theirs then says something of them beside their
   * street alone.
   */
  hangs: boolean;
  /** The Id of the record it is of: of the person's own, what is made up for it goes first. */
  of?: string;
}

/** What a text becomes. */
export interface TextErased {
  text: string;
  /** Whether it still holds a word that is one of their names, which may be another: "Rose", a company. */
  unsure: boolean;
  /** Whether it lost its end to the length of its field. */
  cut: boolean;
  /** Whether it still holds an address or a number that is none of theirs as their records hold them. */
  others: boolean;
}

/** A value of theirs, and whether it is a part of an address. */
interface Held extends KnownValue {
  part?: 'street' | 'place';
}

/** The languages a date of birth is looked for in the words of. */
const LANGUAGES = ['en', 'en-GB', 'fr', 'de', 'es', 'pt', 'ja'];

/** The least digits a value holds to be looked for as the number of an identity, an account or a contract. */
const DIGITS_OF_AN_IDENTIFIER = 5;

/** The most characters of one. */
const LONGEST_IDENTIFIER = 40;

/** A made-up value that is no person's, which a text takes nothing of. */
const OPAQUE = /^fake_[0-9a-f]+$/;

/** A date as a date field holds it. */
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/;

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What a field of a person's address holds of it: the street, or the place it is in. */
function partOf(objectApiName: string, field: string): Held['part'] {
  const part = personaPartOf(objectApiName, field) ?? partOfAPersonsAddress(objectApiName, field);
  if (part === 'address') return 'street';
  return isAddressPartNamed(field, 'string', NAMED_BY_A_RULE) ? 'place' : undefined;
}

/** A street with its number, in a field an admin added for an address: "14 Hollow Lane". */
const isAStreet = (field: string, value: string): boolean =>
  isAddressPartNamed(field, 'string', NAMED_BY_A_RULE) &&
  /\p{Nd}/u.test(value) &&
  /\p{L}{2}/u.test(value) &&
  /\S\s+\S/.test(value);

/** A number that identifies the person, or their contract: digits enough, and no sentence. */
function isAnIdentifier(value: string): boolean {
  const digits = value.match(/\p{Nd}/gu)?.length ?? 0;
  return (
    digits >= DIGITS_OF_AN_IDENTIFIER &&
    value.length <= LONGEST_IDENTIFIER &&
    /^[\p{L}\p{Nd}]+(?:[ ./-][\p{L}\p{Nd}]+)*$/u.test(value)
  );
}

/** The values of a record the erasure writes over, each with what it writes there. */
function valuesOf({ record, masked = {}, rules }: ErasedRecord): Held[] {
  const original: Record<string, unknown> = { ...record };
  const written: Record<string, unknown> = { ...record };
  for (const { fieldApiName: field } of rules) {
    const made = masked[field];
    written[field] = typeof made === 'string' && OPAQUE.test(made) ? null : (made ?? null);
  }
  const known: Held[] = knownValuesOf(original, written, rules, true);
  const named = new Set(known.map(({ field }) => field));
  const objectApiName = rules[0]?.objectApiName ?? '';
  for (const { fieldApiName: field, takes } of rules) {
    const value = record[field];
    if (named.has(field) || typeof value !== 'string' || takes?.type?.startsWith('date')) continue;
    const typed = value.trim();
    if (isAStreet(field, typed))
      known.push({ original: typed, masked: null, field, part: 'street' });
    else if (isAnIdentifier(typed)) known.push({ original: typed, masked: null, field });
  }
  return known
    .filter(({ original: value }) => value.trim() !== '')
    .map((value) => {
      const part =
        value.part ?? (value.field === undefined ? undefined : partOf(objectApiName, value.field));
      return part ? { ...value, part } : value;
    });
}

/** Every way a day is written in a text, in figures and in words. */
function writtenDates(year: number, month: number, day: number): string[] {
  const at = new Date(Date.UTC(year, month - 1, day));
  const inWords = LANGUAGES.flatMap((language) =>
    (['long', 'short'] as const).map((width) =>
      new Intl.DateTimeFormat(language, {
        day: 'numeric',
        month: width,
        year: 'numeric',
        timeZone: 'UTC',
      }).format(at),
    ),
  );
  const either = (n: number): string[] => [...new Set([String(n), String(n).padStart(2, '0')])];
  const inFigures = ['/', '-', '.'].flatMap((sign) =>
    either(day).flatMap((d) =>
      either(month).flatMap((m) => [
        [year, m, d].join(sign),
        ...[String(year), String(year).slice(-2)].flatMap((y) => [
          [d, m, y].join(sign),
          [m, d, y].join(sign),
        ]),
      ]),
    ),
  );
  return [...new Set([...inFigures, ...inWords])];
}

/** The least digits a phone is known by, its last ones: with or without its country code. */
const DIGITS_OF_A_PHONE = 8;

/** The least letters and digits two numbers share for one to be a part of the other: a RIB in its IBAN. */
const SHARED = 8;

/** A number by its letters and digits alone, whatever stands between them. */
const lettersAndDigits = (text: string): string => folded(text).replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Whose an address or a number a text holds is, asked of each: theirs where
 * their records hold it, however either is typed, and an address where it is
 * made of their name, "rkessler@work.example".
 */
class Theirs {
  private readonly phones: ReadonlySet<string>;
  private readonly numbers: readonly string[];
  private readonly names: ReadonlySet<string>;
  private readonly together: readonly OwnTogether[];

  constructor(values: readonly Held[]) {
    const isOf = (isIts: (field: string) => boolean): Held[] =>
      values.filter(({ field }) => field !== undefined && isIts(field));
    const [firsts, lasts] = [isOf(isFirstNameField), isOf(isLastNameField)];
    this.phones = new Set(
      values.flatMap(({ original }) => phonesOf(original)).map(({ key }) => key),
    );
    this.numbers = [
      ...new Set(
        values.flatMap(({ original }) =>
          isAnIdentifier(original.trim()) ? [lettersAndDigits(original)] : [],
        ),
      ),
    ];
    this.names = new Set(
      [...firsts, ...lasts]
        .map(({ original }) => folded(original).replace(/[^\p{L}]+/gu, ''))
        .filter((name) => [...name].length > 1),
    );
    this.together = ownTogether(firsts, lasts);
  }

  /** Whether an address, or several, or a number, is theirs. */
  has(written: string): boolean {
    return written.includes('@')
      ? written.split(', ').some((address) => this.isMadeOfTheirName(address))
      : this.isTheirNumber(written);
  }

  private isTheirNumber(written: string): boolean {
    const digits = written.replace(/\P{Nd}/gu, '');
    if (digits.length >= DIGITS_OF_A_PHONE && this.phones.has(digits.slice(-DIGITS_OF_A_PHONE))) {
      return true;
    }
    const said = lettersAndDigits(written);
    return this.numbers.some(
      (number) =>
        number === said ||
        (Math.min(number.length, said.length) >= SHARED &&
          (number.includes(said) || said.includes(number))),
    );
  }

  private isMadeOfTheirName(address: string): boolean {
    const local = folded(address.slice(0, address.indexOf('@')));
    const letters = local.replace(/[^\p{L}]+/gu, '');
    // The last word of an address is a country's or a kind's: ".li" is no one's.
    const words =
      folded(address)
        .replace(/\.\p{L}+$/u, '')
        .match(/\p{L}+/gu) ?? [];
    return (
      words.some((word) => this.names.has(word)) ||
      this.together.some(({ first, last }) => [first + last, last + first].includes(letters)) ||
      ownLogin(local, this.together) !== undefined
    );
  }
}

/** What a text is read for: their values, the streets among them, and their names. */
interface Reading {
  held: readonly Held[];
  streets: readonly Held[];
  names: NamesAround | undefined;
}

/** What two records hold the same of is said once: what is made up for the first that has some. */
function readingOf(values: readonly Held[]): Reading {
  const held = new Map<string, Held>();
  for (const value of [
    ...values.filter(({ masked }) => masked !== null),
    ...values.filter(({ masked }) => masked === null),
  ]) {
    const same = `${value.field ?? ''} ${folded(value.original.trim())}`;
    if (!held.has(same)) held.set(same, value);
  }
  const all = [...held.values()];
  return {
    held: all,
    streets: all.filter(({ part }) => part === 'street'),
    names: ownNamesOf(all),
  };
}

/** The people of one erasure: see the module's comment. */
export class ErasedPeople {
  private readonly values: ReadonlyArray<{ of: string; held: readonly Held[] }>;
  private readonly all: Reading;
  /** The reading of the record a text was last read of, whose texts come together. */
  private last: { of: string; reading: Reading } | undefined;
  /** Their first and last names, each as a word of a text is compared with it. */
  private readonly words: RegExp | undefined;
  private readonly born: RegExp | undefined;
  /** Their addresses, lowercased, and what else makes an address or a number theirs. */
  private readonly emails: ReadonlySet<string>;
  private readonly theirs: Theirs;

  /**
   * @param records - Their records, those of one person first or not: a value
   *   two of them hold becomes what is made up for the first.
   * @param key - What an address or a number none of them holds is made up with.
   * @param numberOf - The number the erasure gives one, wherever it holds it:
   *   each is then written in the layout the text has (`numberLayout.ts`).
   */
  constructor(
    records: readonly ErasedRecord[],
    private readonly key: string,
    private readonly numberOf?: (written: string) => string,
  ) {
    this.values = records.map((one) => ({ of: String(one.record.Id), held: valuesOf(one) }));
    this.all = readingOf(this.values.flatMap(({ held }) => held));
    const words = this.all.held.flatMap(({ original, field = '' }) =>
      isFirstNameField(field) || isLastNameField(field) ? [folded(original.trim())] : [],
    );
    const said = [...new Set(words)].filter((word) => [...word].length > 1).map(escaped);
    this.words =
      said.length > 0
        ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${said.join('|')})(?![\\p{L}\\p{N}])`, 'u')
        : undefined;
    this.emails = new Set(
      this.all.held.flatMap(({ original }) =>
        original.includes('@') ? [original.trim().toLowerCase()] : [],
      ),
    );
    this.theirs = new Theirs(this.all.held);
    const dates = new Set(records.flatMap(bornOf));
    this.born =
      dates.size > 0
        ? new RegExp(
            `(?<![\\p{L}\\p{N}./-])(?:${[...dates].map(escaped).join('|')})(?![\\p{L}\\p{N}]|[./-]\\p{N})`,
            'giu',
          )
        : undefined;
  }

  /** Whether nothing is known of them that a text could say. */
  get empty(): boolean {
    return this.all.held.length === 0 && this.born === undefined;
  }

  /** Whether a value typed alone in an address or a number field is one of theirs. */
  holds(value: string): boolean {
    return knownValuesLeftIn(value, this.all.held).length > 0;
  }

  /** What a text of a record is read for: of the person's own, its values before the others'. */
  private readingFor(of: string | undefined): Reading {
    if (of === undefined || this.values.length < 2) return this.all;
    if (this.last?.of !== of) {
      const own = this.values.filter((one) => one.of === of);
      const others = this.values.filter((one) => one.of !== of);
      this.last = {
        of,
        reading:
          own.length > 0 ? readingOf([...own, ...others].flatMap(({ held }) => held)) : this.all,
      };
    }
    return this.last.reading;
  }

  /** Whether an address or a number found in a text is theirs. */
  private isTheirs(written: string): boolean {
    return (
      written.split(', ').some((address) => this.emails.has(address.toLowerCase())) ||
      this.theirs.has(written)
    );
  }

  /** A text without them: see the module's comment for what else goes. */
  outOf(text: string, where: TextRead): TextErased {
    const theirs = this.read(text, where, true);
    const isAllOut = !theirs.others || where.hangs || theirs.text === text;
    return isAllOut ? theirs : this.read(text, where, false);
  }

  /** @param alone - Whether what is theirs alone goes, or anyone's address and number with it. */
  private read(
    text: string,
    { objectApiName, field, hangs, of }: TextRead,
    alone: boolean,
  ): TextErased {
    const { held, streets, names } = this.readingFor(of);
    const undated = this.born ? text.replace(this.born, REDACTED_VALUE_TOKEN) : text;
    const isBySomeStreet =
      !hangs || (streets.length > 0 && knownValuesLeftIn(text, streets).length > 0);
    const known = held.filter(({ part }) => part !== 'place' || isBySomeStreet);
    let cut = false;
    let others = false;
    const isTheirs = (written: string): boolean => {
      const isOne = this.isTheirs(written);
      others ||= !isOne;
      return isOne;
    };
    const options = {
      names,
      digest: (input: string) => createHmac('sha256', this.key).update(input).digest('hex'),
      numberOf: this.numberOf,
      encoded: true,
      // As read, a text fits its field.
      ...(field.length ? { length: Math.max(field.length, text.length) } : {}),
      lostItsEnd: () => void (cut = true),
      ...(alone ? { isTheirs } : {}),
    };
    const type = field.type.toLowerCase();
    const written = readsAsOneLine({ objectApiName, fieldApiName: field.name, takes: { type } })
      ? redactShortText(undated, {
          ...options,
          known: known.filter((value) => isLookedForInOneLine(value.field)),
          field: field.name,
        })
      : redactText(undated, { ...options, known, machines: true });
    return { text: written, unsure: this.words?.test(folded(written)) === true, cut, others };
  }
}

/** The ways the date a person was born is written, of a record that holds one the erasure writes over. */
function bornOf({ record, rules }: ErasedRecord): string[] {
  return rules.flatMap(({ fieldApiName: field, takes }) => {
    const value = record[field];
    if (takes?.type !== 'date' || typeof value !== 'string') return [];
    const read = DATE.exec(value);
    return read ? writtenDates(Number(read[1]), Number(read[2]), Number(read[3])) : [];
  });
}
