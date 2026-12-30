/**
 * What an Autopilot plan says of its prices, before the run.
 *
 * A price book prices a product once: a price of a product the target prices
 * already is refused, and the run links it to the one the target holds. The
 * run meets the products it did not create as it writes them, so the plan
 * cannot tell those prices apart: it counts them among the records to write,
 * and so does the bound given to the run. Nor can it tell those that use the
 * standard price of a product the target prices at another amount, which go in
 * at that one.
 */

import { PRICEBOOK_ENTRY_OBJECT } from '@sandforge/shared';

/** The line of a plan that copies prices; nothing for one that copies none. */
export function pricesPlanLines(
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
): string[] {
  const prices = objects.some(
    ({ objectApiName, rows }) => objectApiName === PRICEBOOK_ENTRY_OBJECT && rows > 0,
  );
  if (!prices) return [];
  return [
    `  ${PRICEBOOK_ENTRY_OBJECT}: a price of a product the target already prices in the same price ` +
      'book is linked to that one, which keeps its amount, and is not written. The records to ' +
      'write above count it all the same, and so does --max-total: the run meets it as it writes. ' +
      'One that uses the standard price (UseStandardPrice) goes in at the amount the target holds ' +
      'it at, not the one read, as Salesforce requires: the run says how many.',
  ];
}
