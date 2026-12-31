/**
 * What tells a word of the schema from what someone typed, in a field a frozen
 * dataset keeps without a rule.
 *
 * A picklist the org restricts was taken to hold one of its values and nothing
 * else, and kept as read. The platform writes one itself outside of its list:
 * an email's `ValidatedFromAddress` is described as a restricted picklist, and
 * holds the address the email was sent from, a customer's for an email
 * received. Run for real, every email of a dataset kept that address beside
 * the made-up one of its `FromAddress`, and the control passed. So the values
 * the source's describe lists are kept, and no other; and nothing that reaches
 * someone, listed or not.
 */

import {
  EMAIL_ADDRESS,
  WRITTEN_PHONE,
  isWrittenPhone,
  plainDigits,
  type ForgeContactPointKind,
} from '@sandforge/shared';
import { NOWHERE } from '../../core/common/contactPointLists.js';
import { reachesNobody } from '../forge/stages/ContactPointNeutralizer.js';

/** What a describe says of a field, that tells whether it holds the schema's words. */
export interface FieldOfWords {
  readonly type: string;
  readonly restrictedPicklist?: boolean;
  readonly nillable?: boolean;
  readonly compoundFieldName?: string | null;
}

/** The same, with the values the org lists for a picklist. */
export interface PicklistDescribed extends FieldOfWords {
  readonly picklistValues?: readonly string[];
}

/**
 * Whether a field holds the schema's own words, as far as its type says: a
 * picklist the org restricts, or one no record goes without, but for a part of
 * an address.
 */
export function holdsSchemaWords(field: FieldOfWords): boolean {
  return (
    field.type === 'picklist' &&
    (field.restrictedPicklist === true || field.nillable === false) &&
    !field.compoundFieldName
  );
}

/** How a number to dial starts, or is grouped: a code or an amount of as many digits is neither. */
const DIALLED = /^(?:\+|\(|0\d*[ ./-])|^\d{3}[ .-]\d{3}[ .-]\d{4}$/;

/** An amount in groups of three digits, whose last ones are zeros: `0-50 000 000`. */
const ROUND_AMOUNT = /(?:[ .]000){2}$/;

/**
 * How a number of a country is written whole: `01 23 45 67 89`,
 * `020 7946 0958`, `0 800 123 456`, `(415) 555-0100`, `415-555-0100`.
 */
const NATIONAL = [
  /^0[1-9]\d{0,4}(?:[ ./-]\d{2,}){1,4}$/,
  /^0[ .]8\d{2}(?:[ .]\d{2,3}){2,3}$/,
  /^\(/,
  /^[2-9]\d{2}[ .-][2-9]\d{2}[ .-]\d{4}$/,
];

/** The same dialled from another country without its plus: `0033 1 23 45 67 89`. */
const FROM_ABROAD = /^00 ?[1-9]/;

/** The digits such numbers have at least, theirs and one dialled from abroad. */
const WHOLE = { national: 9, fromAbroad: 11 } as const;

/** What a list says in as many digits: opening hours, months, amounts, each from one to another. */
const FROM_ONE_TO_ANOTHER = [
  /^(?:[01]\d|2[0-4])\.?[0-5][05]-(?:[01]\d|2[0-4])\.?[0-5][05](?!\d)/,
  /^\d{2}[./]\d{4}-\d{2}[./]\d{4}$/,
  /^\d{1,3}(?:[ .]\d{3})+-\d{1,3}(?:[ .]\d{3})+$/,
];

/** The most from one number of a series to the next: `05-10-15-20-25`, not `01 23 45 67 89`. */
const STEP = 10;

/** Whether groups of digits are a range, `01000-19999`, or a series, `01-02-03-04-05`, `250-500-1000`. */
function isCounted(number: string): boolean {
  const groups = number.split(/[ ./-]/);
  const [first, second] = groups.map(Number);
  if (groups.length === 2) {
    return number.includes('-') && groups[0].length === groups[1].length && first < second;
  }
  const step = second - first;
  const even = groups.every(
    (group, i) => i === 0 || Number(group) - Number(groups[i - 1]) === step,
  );
  if (even && step !== 0 && Math.abs(step) <= STEP) return true;
  return !number.startsWith('0') && groups.every((group) => Number(group) % 50 === 0);
}

/**
 * Whether a number a list holds is one to dial all the same. Its digits and
 * their separators are the schema's: `0800-1700` is a slot, `0-9 999 999` an
 * amount, `0 12 24 36 48` a series of months, and taken for phone numbers they
 * were emptied from every record. So it takes a leading plus, or the whole
 * number of a country that is no range, hours or series.
 */
function isWholeNumber(number: string): boolean {
  if (number.startsWith('+')) return true;
  const digits = number.replace(/\D/g, '').length;
  if (FROM_ABROAD.test(number)) return digits >= WHOLE.fromAbroad;
  return (
    digits >= WHOLE.national &&
    NATIONAL.some((form) => form.test(number)) &&
    !FROM_ONE_TO_ANOTHER.some((form) => form.test(number)) &&
    !isCounted(number)
  );
}

/**
 * What someone can be reached at in a value: an email address, or a number
 * written to be dialled. None for one a run made up, at `example.invalid`, in
 * the range kept for fiction or one no country gives. A run of digits alone is a code: the schema
 * lists cost centers and account codes that start with 0.
 *
 * @param listed - Whether a list of the schema holds the value: a number takes
 *   more to be one to dial there ({@link isWholeNumber}).
 */
export function reachesSomeone(value: string, listed = false): ForgeContactPointKind | undefined {
  for (const [address] of value.matchAll(EMAIL_ADDRESS)) {
    if (!address.toLowerCase().endsWith(NOWHERE)) return 'email';
  }
  for (const [number] of plainDigits(value).matchAll(WRITTEN_PHONE)) {
    if (
      isWrittenPhone(number) &&
      DIALLED.test(number) &&
      !ROUND_AMOUNT.test(number) &&
      (!listed || isWholeNumber(number)) &&
      !reachesNobody(number)
    ) {
      return 'phone';
    }
  }
  return undefined;
}

/** A value as the org compares it with those it lists: whatever its case. */
export function wordKey(value: string): string {
  return value.toLowerCase();
}

/**
 * The words a picklist may keep, by {@link wordKey}: the values its describe
 * lists, but for one that reaches someone. None when the describe lists none.
 */
export function wordsOfPicklist(field: PicklistDescribed): ReadonlySet<string> {
  return new Set(
    (field.picklistValues ?? [])
      .filter((value) => reachesSomeone(value, true) === undefined)
      .map((value) => wordKey(value)),
  );
}

/**
 * Whether a describe says which picklists hold the schema's words and not
 * which words: one kept in the sas by a version that did not read them.
 */
export function lacksItsWords(described: { fields: readonly PicklistDescribed[] }): boolean {
  return described.fields.some(
    (field) => holdsSchemaWords(field) && field.picklistValues === undefined,
  );
}
