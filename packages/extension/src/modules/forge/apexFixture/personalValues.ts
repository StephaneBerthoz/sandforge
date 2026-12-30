/**
 * The personal values the org holds in the records a clone read, and whether a
 * text still holds one of them.
 *
 * A clone reads the texts of a record for that record's own name, email and
 * phone, and for the names of the run's other people (`ForgeAnonymizer`): a
 * case whose subject says the last name alone of someone it does not point at
 * keeps it. A class goes into a repository, where nothing is verified after: its texts are
 * looked at against every personal value of every record read.
 */
import { phoneDigits, plainDigits } from '@sandforge/shared';

import {
  everythingKindOf,
  isAddressPartNamed,
  LISTED_ADDRESS_PART,
  NAMED_BY_A_RULE,
} from '../../dataops/everyPersonalField.js';

/** The fewest characters a value, or a word of a name, is looked for from. */
const SHORTEST_VALUE = 2;
const SHORTEST_NAME_WORD = 3;

/** From this many characters a value is found inside a word as well: `GARNIER2024`. */
const FOUND_ANYWHERE_FROM = 5;

/** The last digits a number is told by, whatever its layout: `+33 6 12…`, `06.12…`. */
const DIGITS_OF_A_NUMBER = 7;

/** A date as an org gives it, whose digits a text may hold in another order. */
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/;

/** A text without its accents or its case, a space for whatever parts its words and numbers. */
function folded(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * The last digits of each number a value holds: of the whole of it, and of
 * what a word, a comma or a slash sets apart in it, a number before its
 * extension or one of two. A slash may as well follow an area code.
 */
function numbersOf(typed: string): string[] {
  const value = plainDigits(typed);
  return [value, ...value.split(/[^\d\s().+/-]+/), ...value.split(/[^\d\s().+-]+/)]
    .map(phoneDigits)
    .filter((digits) => digits.length >= DIGITS_OF_A_NUMBER)
    .map((digits) => digits.slice(-DIGITS_OF_A_NUMBER));
}

/** Whether `value` stands in `text` on its own: neither preceded nor followed by a letter or a digit. */
function standsAlone(text: string, value: string): boolean {
  for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + 1)) {
    const before = text[at - 1] ?? ' ';
    const after = text[at + value.length] ?? ' ';
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
  }
  return false;
}

/** The personal values of the records read, kept to look for them in the class's texts. */
export class PersonalValues {
  private readonly values = new Set<string>();
  private readonly numbers = new Set<string>();

  /**
   * Keep what a personal field of a record held. A state or a country is not
   * kept: it names nobody, and an org's lists hold it for other uses.
   */
  add(
    objectApiName: string,
    field: { name: string; type?: string; compoundFieldName?: string },
    value: unknown,
  ): void {
    // A phone kept as a number: told by its last digits, as one kept as a text is.
    if (typeof value === 'number') {
      for (const number of numbersOf(String(value))) this.numbers.add(number);
      return;
    }
    if (typeof value !== 'string' || LISTED_ADDRESS_PART.test(field.name)) return;
    const type = field.type ?? '';
    const { name, compoundFieldName } = field;
    const kind = everythingKindOf(
      objectApiName,
      { name, type, compoundFieldName },
      NAMED_BY_A_RULE,
    );
    this.keep(value);
    const date = DATE_RE.exec(value);
    if (date) {
      const [, year, month, day] = date;
      for (const written of [year + month + day, day + month + year, month + day + year]) {
        this.numbers.add(written);
      }
    } else {
      for (const number of numbersOf(value)) this.numbers.add(number);
    }
    if (type === 'email' || /^[^\s@]+@[^\s@]+$/.test(value)) this.keep(value.split('@')[0]);
    // The lines of a street, each said on its own; a long text's are anyone's.
    if (kind === 'address' || isAddressPartNamed(field.name, 'string', NAMED_BY_A_RULE)) {
      for (const line of value.split(/[\r\n]+/)) this.keep(line);
    }
    // A person or a company is named by one word of its name as by them all.
    if (kind === 'person_name' || kind === 'company_name' || /name(?:__p?c)?$/i.test(field.name)) {
      for (const word of folded(value).split(' ')) {
        if (word.length >= SHORTEST_NAME_WORD) this.values.add(word);
      }
    }
  }

  /**
   * Whether a number is one of the values, or holds the last digits of a phone
   * or a birthdate: as it is written, or with the zero no number starts with,
   * which one of them or a postal code lost in it. A value of fewer digits is
   * looked for whole: the postal code 50000 left a revenue of 500,000 out.
   */
  inNumber(value: unknown): boolean {
    const written = String(value).trim();
    if (this.is(written) || this.is(`0${written}`)) return true;
    const digits = `0${phoneDigits(written)}`;
    return [...this.numbers].some((number) => digits.includes(number));
  }

  /** Whether `text` is one of the values, or a date or a number written as one of them is. */
  is(text: string): boolean {
    return this.values.has(folded(text)) || this.numbers.has(phoneDigits(text));
  }

  /**
   * Whether `text` holds one of the values, in any case, with or without its
   * accents, its words and its digits parted otherwise or not at all.
   */
  foundIn(text: string): boolean {
    const digits = phoneDigits(text);
    for (const number of this.numbers) if (digits.includes(number)) return true;
    const read = folded(text);
    for (const value of this.values) {
      // A name in a script that parts no words stands against its neighbours.
      const anywhere = value.length >= FOUND_ANYWHERE_FROM || /[^ -~]/.test(value);
      if (anywhere ? read.includes(value) : standsAlone(read, value)) return true;
    }
    return false;
  }

  private keep(value: string): void {
    const kept = folded(value);
    if (kept.length >= SHORTEST_VALUE) this.values.add(kept);
  }
}
