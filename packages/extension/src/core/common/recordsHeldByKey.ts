/**
 * The record of the target behind a refusal that says it holds one and names
 * none: found by what the platform keeps the object unique on.
 *
 * A price is one per product, price book, selling model and currency, and
 * "This price definition already exists in this price book" names no price.
 * Run for real, the second clone of an opportunity linked its products to
 * those the first had written, was refused each of their prices so, and ended
 * partial on them and on every line that waited for its price — while the
 * platform had given each line the right one from its product.
 *
 * A price's key is no fixed list of fields, as a selling model's is
 * (`NATURAL_KEYS`): an org with one currency has no `CurrencyIsoCode`, one that
 * sells under no model has no `ProductSellingModelId`, and a query that names
 * a field the org lacks is refused.
 */

import {
  PRICEBOOK_ENTRY_BOOK_FIELD as BOOK,
  PRICEBOOK_ENTRY_CURRENCY_FIELD as CURRENCY,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD as PRODUCT,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD as SELLING_MODEL,
  isPricebookEntry,
} from '@sandforge/shared';

import { NATURAL_KEYS, recordsByNaturalKey, type SoqlQuery } from './platformRecords.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from './soqlValidator.js';

/** Products named in one query: their ids stay under what a query's text may take. */
export const PRODUCTS_PER_QUERY = 200;

/** Whether a duplicate of the object the target names no record of may be found by its key. */
export function isHeldByAKey(objectApiName: string): boolean {
  return NATURAL_KEYS[objectApiName] !== undefined || isPricebookEntry(objectApiName);
}

/** An id as either of its forms compares: its 15 characters, or none. */
function idOf(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 15) : '';
}

/**
 * Whether the currency `price` goes in is told before it is sent: it names
 * one, or the target's prices have none. A price read of an org of one
 * currency names none, and an org of several gives it one nothing here reads:
 * the price held of its product may be in another, and the org takes both. A
 * describe that was not read tells nothing.
 *
 * @param targetFields - The names of the fields the target's `PricebookEntry` has.
 */
export function tellsItsCurrency(
  price: Readonly<Record<string, unknown>>,
  targetFields: ReadonlySet<string> | undefined,
): boolean {
  const currency = price[CURRENCY];
  return (typeof currency === 'string' && currency !== '') || targetFields?.has(CURRENCY) === false;
}

/** Whether the target's price `held` is the one `sent` was refused for. */
function samePrice(held: Record<string, unknown>, sent: Record<string, unknown>): boolean {
  if (idOf(held[PRODUCT]) !== idOf(sent[PRODUCT])) return false;
  if (SELLING_MODEL in held && idOf(held[SELLING_MODEL]) !== idOf(sent[SELLING_MODEL])) {
    return false;
  }
  // Sent without its currency, a price goes in the one the org gives it, which
  // nothing here says: two prices left then are two candidates, and no answer.
  const currency = sent[CURRENCY];
  return typeof currency !== 'string' || !(CURRENCY in held) || held[CURRENCY] === currency;
}

/**
 * The prices the target holds for each payload's product, price book, selling
 * model and currency, by payload index: one at most of a payload that names
 * its currency, or in an org of one.
 *
 * @param targetFields - The fields the target's `PricebookEntry` has, when its
 *   describe says: a selling model or a currency only the payloads name is
 *   asked for without it.
 * @param read - What is read of each price besides what it is known by.
 */
export async function pricesOfTheirKey(
  query: SoqlQuery,
  payloads: readonly Record<string, unknown>[],
  targetFields: ReadonlySet<string> | undefined,
  read: readonly string[],
): Promise<Array<Array<Record<string, unknown>>>> {
  const optional = [SELLING_MODEL, CURRENCY].filter(
    (field) =>
      targetFields?.has(field) ?? payloads.some((payload) => typeof payload[field] === 'string'),
  );
  const columns = [...read, PRODUCT, ...optional].map(assertSoqlIdentifier).join(', ');
  const productsByBook = new Map<string, Set<string>>();
  for (const { [BOOK]: book, [PRODUCT]: product } of payloads) {
    if (typeof book !== 'string' || typeof product !== 'string') continue;
    productsByBook.set(book, (productsByBook.get(book) ?? new Set()).add(product));
  }
  const heldByBook = new Map<string, Map<string, Record<string, unknown>[]>>();
  for (const [book, products] of productsByBook) {
    const all = [...products];
    const held = new Map<string, Record<string, unknown>[]>();
    for (let start = 0; start < all.length; start += PRODUCTS_PER_QUERY) {
      const ids = all
        .slice(start, start + PRODUCTS_PER_QUERY)
        .map((id) => `'${sanitizeSoqlValue(id)}'`)
        .join(', ');
      const rows = await query(
        `SELECT ${columns} FROM ${PRICEBOOK_ENTRY_OBJECT} ` +
          `WHERE ${BOOK} = '${sanitizeSoqlValue(book)}' AND ${PRODUCT} IN (${ids})`,
      );
      for (const row of rows) {
        const product = idOf(row[PRODUCT]);
        const prices = held.get(product);
        if (prices) prices.push(row);
        else held.set(product, [row]);
      }
    }
    heldByBook.set(book, held);
  }
  return payloads.map((payload) =>
    typeof payload[PRODUCT] !== 'string'
      ? []
      : (heldByBook.get(String(payload[BOOK]))?.get(idOf(payload[PRODUCT])) ?? []).filter((row) =>
          samePrice(row, payload),
        ),
  );
}

/** The one price the target holds under each payload's key ({@link pricesOfTheirKey}), by payload index. */
async function pricesHeld(
  query: SoqlQuery,
  payloads: readonly Record<string, unknown>[],
  targetFields: ReadonlySet<string> | undefined,
): Promise<Array<string | undefined>> {
  const held = await pricesOfTheirKey(query, payloads, targetFields, ['Id']);
  return held.map((same) => {
    const id = same.length === 1 ? same[0]['Id'] : undefined;
    return typeof id === 'string' ? id : undefined;
  });
}

/**
 * The one record of the target each payload was refused for, by payload index
 * — or nothing where none, or more than one, has its key.
 *
 * @param targetFields - The names of the fields the target's object has, when
 *   the caller could read its describe.
 */
export async function recordsHeldByKey(
  query: SoqlQuery,
  objectApiName: string,
  payloads: readonly Record<string, unknown>[],
  targetFields?: ReadonlySet<string>,
): Promise<Array<string | undefined>> {
  if (isPricebookEntry(objectApiName)) return pricesHeld(query, payloads, targetFields);
  const keyFields = NATURAL_KEYS[objectApiName];
  if (!keyFields) return payloads.map(() => undefined);
  return recordsByNaturalKey(query, objectApiName, keyFields, payloads);
}
