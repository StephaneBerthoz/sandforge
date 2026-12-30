/**
 * How often a record the target refused goes again without what the refusal
 * named.
 *
 * The target names one refusal at a time: a record refused for its address,
 * then, sent without it, for the value of a list, holds two values it does not
 * take, and goes in without both. Counted together, or each kind only before
 * the other, whether it went in hung on which the target named first. Each
 * kind of refusal has its own count: a list and an address name a value each,
 * and a record may hold many; a rule says how the record must be written, and
 * one that goes on refusing it is no reason to strip it bare.
 */

import type { FieldToLeaveOut } from './refusedFields.js';

/** The most times a record goes again for the lists that refuse a value of it, and for its addresses. */
export const MOST_FOR_VALUES = 20;

/** The most times it goes again for a rule, a lookup's filter or its owner. */
export const MOST_FOR_A_RULE = 3;

/** What a refusal said of a field, as far as counting goes. */
type Refusal = Pick<FieldToLeaveOut, 'refusedBy'>;

/** The kinds of refusal that name one value of a record at a time. */
const OF_A_VALUE: ReadonlySet<FieldToLeaveOut['refusedBy']> = new Set([
  'restricted-picklist',
  'invalid-email',
]);

/** The kind of refusal a record went again for as often as a write does. */
export interface KindSpent {
  readonly refusedBy: FieldToLeaveOut['refusedBy'];
  readonly times: number;
}

/**
 * The kind of refusal among those of `named` the record has gone again for as
 * often as a write does; undefined when it goes again without them.
 *
 * @param named - The fields its last refusal names.
 * @param before - What each earlier write of it went without.
 */
export function kindSpent(
  named: readonly Refusal[],
  before: readonly (readonly Refusal[])[],
): KindSpent | undefined {
  for (const refusedBy of new Set(named.map((refusal) => refusal.refusedBy))) {
    const most = OF_A_VALUE.has(refusedBy) ? MOST_FOR_VALUES : MOST_FOR_A_RULE;
    const times = before.filter((left) =>
      left.some((refusal) => refusal.refusedBy === refusedBy),
    ).length;
    if (times >= most) return { refusedBy, times: most };
  }
  return undefined;
}

/** Whether the kind of refusal a record went again for as often as a write does is a value's. */
export function isOfAValue({ refusedBy }: KindSpent): boolean {
  return OF_A_VALUE.has(refusedBy);
}
