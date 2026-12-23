/**
 * The personal values the org holds in the records a clone read, and whether a
 * text still holds one of them.
 *
 * A clone reads the short texts of a record for that record's own name, email
 * and phone (`ForgeAnonymizer`): a case whose subject names its contact keeps
 * the contact's name, which its verification finds in the target. A class goes
 * into a repository, where nothing is verified after: its texts are looked at
 * against the personal values of every record read.
 */
import { everythingKindOf, isAddressPartNamed } from '../../dataops/everyPersonalField.js';
import { LISTED_ADDRESS_PART } from '../ForgeAnonymizer.js';

/** The fewest characters a value, or a word of a name, is looked for from. */
const SHORTEST_VALUE = 2;
const SHORTEST_NAME_WORD = 3;

/** From this many characters a value is found inside a word as well: `GARNIER2024`. */
const FOUND_ANYWHERE_FROM = 5;

/**
 * The digits in a row a number is told by, whatever its layout: `+33 6 12…` and
 * `06.12…` share them, and so do a number and the same one with its extension.
 */
const DIGITS_OF_A_NUMBER = 7;

/** A date as an org gives it, whose digits a text may hold in another order. */
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/;
const DIGITS_OF_A_DATE = 8;

/** A text without its accents or its case, a space for whatever parts its words and numbers. */
function folded(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const digitsOf = (text: string): string => text.replace(/\D/g, '');

/** Each run of `length` digits a text holds, its other characters left out. */
function digitRunsOf(text: string, length: number): string[] {
  const digits = digitsOf(text);
  return Array.from({ length: Math.max(0, digits.length - length + 1) }, (_, at) =>
    digits.slice(at, at + length),
  );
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
  private readonly dates = new Set<string>();

  /**
   * Keep what a personal field of a record held. A state or a country is not
   * kept: it names nobody, and an org's lists hold it for other uses.
   */
  add(objectApiName: string, field: { name: string; type?: string }, value: unknown): void {
    if (typeof value !== 'string' || LISTED_ADDRESS_PART.test(field.name)) return;
    const type = field.type ?? '';
    const kind = everythingKindOf(objectApiName, { name: field.name, type });
    this.keep(value);
    const date = DATE_RE.exec(value);
    if (date) {
      const [, year, month, day] = date;
      for (const written of [year + month + day, day + month + year, month + day + year]) {
        this.dates.add(written);
      }
    } else {
      for (const run of digitRunsOf(value, DIGITS_OF_A_NUMBER)) this.numbers.add(run);
    }
    if (type === 'email' || /^[^\s@]+@[^\s@]+$/.test(value)) this.keep(value.split('@')[0]);
    // The lines of a street, each said on its own; a long text's are anyone's.
    if (kind === 'address' || isAddressPartNamed(field.name)) {
      for (const line of value.split(/[\r\n]+/)) this.keep(line);
    }
    // A person or a company is named by one word of its name as by them all.
    if (kind === 'person_name' || kind === 'company_name' || /name(?:__c)?$/i.test(field.name)) {
      for (const word of folded(value).split(' ')) {
        if (word.length >= SHORTEST_NAME_WORD) this.values.add(word);
      }
    }
  }

  /** Whether `text` is one of the values, or a date written as one of them is. */
  is(text: string): boolean {
    return this.values.has(folded(text)) || this.dates.has(digitsOf(text));
  }

  /**
   * Whether `text` holds one of the values, in any case, with or without its
   * accents, its words and its digits parted otherwise or not at all.
   */
  foundIn(text: string): boolean {
    if (digitRunsOf(text, DIGITS_OF_A_NUMBER).some((run) => this.numbers.has(run))) return true;
    if (digitRunsOf(text, DIGITS_OF_A_DATE).some((run) => this.dates.has(run))) return true;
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
