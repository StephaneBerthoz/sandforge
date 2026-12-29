/**
 * The prices of a load the target holds already, told before a record is
 * written.
 *
 * A load that reuses a product meets the prices it is sold at in the target,
 * and links its own to them once refused (`linkDuplicatesHeld`). Its
 * simulation counted each to insert — on a real org, "PricebookEntry: 1 to
 * insert" of a load that inserted none —, and an order's line sold at one of
 * them with the list price the load leaves to that price.
 */

import { PRICEBOOK_ENTRY_OBJECT } from '@sandforge/shared';
import {
  ORDER_LINE_OBJECT,
  keepsItsListPrice,
  withListPricesLeftOut,
} from '../../core/common/orderLineListPrices.js';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { recordsHeldByKey, tellsItsCurrency } from '../../core/common/recordsHeldByKey.js';

/** A record of the dataset, as the target takes it, its lookups by referenceId. */
interface LoadRecord {
  referenceId: string;
  fields: Readonly<Record<string, unknown>>;
}

/**
 * Of the prices a load would send, by referenceId, those it links to one the
 * target holds of the same product, price book, selling model and currency:
 * of a product and a book the load reuses, any other having no price there.
 * One that names no currency, in a target of several, is not told linked
 * (`tellsItsCurrency`).
 *
 * @param input.purged - The prices, by the first fifteen characters of their
 *   id, a reload's purge deletes first: the load writes them again.
 * @throws What the target answered a read it refused.
 */
export async function pricesHeldOfTheLoad(input: {
  prices: readonly LoadRecord[];
  refIndex: { has(referenceId: string): boolean };
  mapping: ReadonlyMap<string, string>;
  reused: { has(referenceId: string): boolean };
  purged: ReadonlySet<string>;
  query: SoqlQuery;
  /** The target's describe of its prices, read when one of the load's names no currency. */
  describe: () => Promise<{ fields: ReadonlyArray<{ name: string }> }>;
}): Promise<Set<string>> {
  const { prices, refIndex, mapping, reused, purged, query } = input;
  const reusing = prices.flatMap(({ referenceId, fields }) => {
    if (reused.has(referenceId)) return [];
    const payload: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(fields)) {
      if (typeof value !== 'string' || !refIndex.has(value)) payload[field] = value;
      else if (reused.has(value) && mapping.has(value)) payload[field] = mapping.get(value);
      // One of its records goes in with the load: the target prices nothing of it.
      else return [];
    }
    return [{ referenceId, payload }];
  });
  const fields = reusing.every(({ payload }) => tellsItsCurrency(payload, undefined))
    ? undefined
    : new Set((await input.describe()).fields.map(({ name }) => name));
  const asked = reusing.filter(({ payload }) => tellsItsCurrency(payload, fields));
  if (asked.length === 0) return new Set();
  const held = await recordsHeldByKey(
    query,
    PRICEBOOK_ENTRY_OBJECT,
    asked.map(({ payload }) => payload),
    fields,
  );
  return new Set(
    asked.flatMap(({ referenceId }, at) => {
      const id = held[at];
      return id !== undefined && !purged.has(id.slice(0, 15)) ? [referenceId] : [];
    }),
  );
}

/**
 * What a load's plan says of the order lines it would write without the list
 * price they were read with: those whose price it links, or writes at
 * another amount.
 *
 * @param lines - The records of `objectApiName` it would insert.
 * @param prices - The dataset's prices as the target takes them.
 */
export function listPricesPlanned(
  objectApiName: string,
  lines: readonly LoadRecord[],
  prices: readonly LoadRecord[],
  reused: { has(referenceId: string): boolean },
): { listPricesLeftOut?: number } {
  if (objectApiName !== ORDER_LINE_OBJECT) return {};
  const written = new Map(
    prices.flatMap(({ referenceId, fields }) =>
      reused.has(referenceId) ? [] : [[referenceId, fields] as const],
    ),
  );
  const left = lines.filter(({ fields }) => {
    const price = fields['PricebookEntryId'];
    return typeof price === 'string' && !keepsItsListPrice(fields, written.get(price));
  }).length;
  return withListPricesLeftOut({}, left);
}
