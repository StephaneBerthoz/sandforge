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
  type ForgeContactPointKind,
} from '@sandforge/shared';
import { NOWHERE } from '../../core/common/contactPointLists.js';
import { isFictionalNumber } from '../forge/stages/ContactPointNeutralizer.js';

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
 * What someone can be reached at in a value: an email address, or a number
 * written to be dialled. None for one a run made up, at `example.invalid` or
 * in the range kept for fiction. A run of digits alone is a code: the schema
 * lists cost centers and account codes that start with 0.
 */
export function reachesSomeone(value: string): ForgeContactPointKind | undefined {
  for (const [address] of value.matchAll(EMAIL_ADDRESS)) {
    if (!address.toLowerCase().endsWith(NOWHERE)) return 'email';
  }
  for (const [number] of value.matchAll(WRITTEN_PHONE)) {
    if (
      isWrittenPhone(number) &&
      DIALLED.test(number) &&
      !ROUND_AMOUNT.test(number) &&
      !isFictionalNumber(number)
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
      .filter((value) => reachesSomeone(value) === undefined)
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
