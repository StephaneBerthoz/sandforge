/**
 * Field pairs the platform accepts one of, never both.
 *
 * A describe says both fields are createable, because each one is — just not
 * at the same time. Nothing in the metadata expresses "one or the other", so
 * every module that builds an insert payload from the createable set sends
 * both and the write is refused.
 *
 * Run between a real pair of orgs, cloning an Opportunity that carried
 * products failed on all three of its line items with
 * `FIELD_INTEGRITY_EXCEPTION: only one of unit price or total price may be
 * specified`. Any Opportunity with products hits it, which makes it a main
 * path rather than an edge case: a clone that drops the very line items the
 * user wanted is worse than one that stops.
 *
 * The first field of a group wins because it is the one the platform derives
 * the others from — `TotalPrice` is `UnitPrice` × `Quantity`, so keeping the
 * unit price reproduces the total, while keeping the total and losing the
 * unit price does not reproduce the unit price when the quantity is not 1.
 */

import { VALIDATED_SENDER } from '../utils/contact-points.js';

/** One set of fields of an object that may not travel together. */
export interface ExclusiveFieldGroup {
  /** SObject the rule applies to. */
  objectApiName: string;
  /** The mutually exclusive fields, the one to keep first. */
  fields: readonly string[];
}

/**
 * The known groups.
 *
 * Both entries are the same documented platform rule on the same field pair;
 * the Opportunity line was the one observed failing against a live org.
 */
export const EXCLUSIVE_FIELD_GROUPS: readonly ExclusiveFieldGroup[] = Object.freeze([
  Object.freeze({
    objectApiName: 'OpportunityLineItem',
    fields: Object.freeze(['UnitPrice', 'TotalPrice']),
  }),
  Object.freeze({
    objectApiName: 'QuoteLineItem',
    fields: Object.freeze(['UnitPrice', 'TotalPrice']),
  }),
]) as readonly ExclusiveFieldGroup[];

/**
 * The fields the platform writes itself from another of the same record, by
 * object. A describe says an insert and an update may set one, and a write
 * that does is refused unless it holds what the platform would have written:
 * an email's `ValidatedFromAddress` is its `FromAddress`, copied in as the
 * email is taken. Run for real, an email whose `FromAddress` a copy had made
 * unreachable went beside the address read, and the target refused it:
 * `UNKNOWN_EXCEPTION: An email can't have more than 1 sender.`
 */
const COPIED_BY_THE_PLATFORM: Readonly<Record<string, readonly string[]>> = Object.freeze({
  EmailMessage: Object.freeze([VALIDATED_SENDER]),
});

/**
 * Whether the platform writes a field itself from another of its record, so
 * that no copy sends it, whatever it holds and with the other or without: a
 * run that leaves an email's `FromAddress` out would send the address it holds
 * all the same. No value is lost for it, and a run says none is.
 */
export function isCopiedByThePlatform(objectApiName: string, field: string): boolean {
  return copiedFieldsOf(objectApiName).includes(field);
}

/** The fields of an object the platform writes itself from another of the same record. */
function copiedFieldsOf(objectApiName: string): readonly string[] {
  return Object.prototype.hasOwnProperty.call(COPIED_BY_THE_PLATFORM, objectApiName)
    ? COPIED_BY_THE_PLATFORM[objectApiName]
    : [];
}

/**
 * The fields to leave out of `record` so no exclusive group travels twice, and
 * none the platform copies from another travels at all
 * ({@link isCopiedByThePlatform}).
 *
 * A value of a group counts as present when it is neither `undefined` nor
 * `null`: a record that carries only one of the pair is already valid and
 * nothing is dropped. Returns the names to omit, empty when the record is fine.
 */
export function exclusiveFieldsToDrop(
  objectApiName: string,
  record: Readonly<Record<string, unknown>>,
): string[] {
  const drop = copiedFieldsOf(objectApiName).filter((field) => field in record);
  for (const group of EXCLUSIVE_FIELD_GROUPS) {
    if (group.objectApiName !== objectApiName) continue;
    const present = group.fields.filter((f) => record[f] !== undefined && record[f] !== null);
    // One value, or none, is not a conflict.
    if (present.length < 2) continue;
    // Keep the first of the group that the record actually carries.
    drop.push(...present.slice(1));
  }
  return drop;
}

/**
 * The field a record has to be given when it would go in holding no field of
 * its object's group: the platform takes one of a group and needs one, and
 * the describe says neither, both fields reading nillable. The first of the
 * group an insert can set; undefined when the record holds one, or its object
 * has no group.
 *
 * Run for real, a dataset whose rules cleared an opportunity's line prices
 * counted its lines to insert, and the org refused each one:
 * `FIELD_INTEGRITY_EXCEPTION: field integrity exception: TotalPrice (total
 * price must be specified)`.
 *
 * @param settable - Whether an insert can set a field: a quote line's total is
 *   the org's own, so a quote line's group comes down to its unit price.
 * @param holds - Whether the record, or the records, hold a value of a field.
 */
export function exclusiveFieldToFill(
  objectApiName: string,
  settable: (field: string) => boolean,
  holds: (field: string) => boolean,
): string | undefined {
  for (const group of EXCLUSIVE_FIELD_GROUPS) {
    if (group.objectApiName !== objectApiName) continue;
    const sent = group.fields.filter(settable);
    if (sent.length > 0 && !sent.some(holds)) return sent[0];
  }
  return undefined;
}
