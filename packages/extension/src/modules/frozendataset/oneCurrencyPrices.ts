/**
 * The prices of a dataset a target of one currency does not take.
 *
 * An org of several currencies prices a product once per currency in each
 * price book. A target of one has no currency to tell those prices apart: it
 * takes the first of a book and product and refuses the others as
 * `DUPLICATE_VALUE`, and the opportunity, quote and order lines that name a
 * refused one go in without their price, or are refused in turn. So the load
 * sends one price per product and book — an active one before an inactive
 * one, then the one in the target's currency, then the first — and writes
 * what names another with the price kept, as a clone does
 * (`keptPricebookEntries`).
 */

import {
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  keptPricebookEntries,
  type FrozenPricesStoodFor,
} from '@sandforge/shared';
import type { FrozenDataset } from './types.js';
import type { TargetOrgAccess } from './loadTypes.js';

/** The prices the load leaves out for the one it keeps of the same product and book. */
export interface PricesStoodFor {
  /** How many. */
  count: number;
  /** The currencies of those left out for a price in another. */
  from: string[];
  /** The currencies of the prices kept. */
  to: string[];
  /** The target's currency, when it says it and a price kept is in another. */
  writtenAs?: string;
  /** The records that name one left out, written with the price kept. */
  naming: number;
}

/**
 * `dataset` without the prices that share their book and product — and their
 * selling model, where the target has them — with one it keeps, what names
 * them pointed at that one: a live price before a retired one, then the one
 * in the target's currency, then the first. The dataset itself is left as it
 * is, and given back when the target tells prices apart by currency, or takes
 * them all. Settled before a reload looks prices up by their identity keys,
 * which two currencies of one price share.
 *
 * The target is asked only when two prices share a book and a product. One
 * that does not describe its prices keeps them all, for the load to say what
 * it lacks; one that does not say its currency keeps the first live price.
 */
export async function keepOnePricePerProduct(
  dataset: FrozenDataset,
  access: Pick<TargetOrgAccess, 'describe' | 'currency'>,
  orgId: string,
): Promise<{ dataset: FrozenDataset; stoodFor?: PricesStoodFor }> {
  const held = dataset.objects.find((o) => o.objectApiName === PRICEBOOK_ENTRY_OBJECT);
  const prices = (held?.records ?? []).map(({ referenceId, fields }) => ({
    ...fields,
    referenceId,
    // A lookup left empty names no book and no product: such a price
    // collides with none.
    [PRICEBOOK_ENTRY_BOOK_FIELD]: fields[PRICEBOOK_ENTRY_BOOK_FIELD] || undefined,
    [PRICEBOOK_ENTRY_PRODUCT_FIELD]: fields[PRICEBOOK_ENTRY_PRODUCT_FIELD] || undefined,
  }));
  const collide = (sellingModel: boolean): boolean =>
    keptPricebookEntries(prices, { sellingModel, oneCurrency: {} }).standsFor.length > 0;
  if (!collide(false)) return { dataset };
  const described = await access.describe(orgId, PRICEBOOK_ENTRY_OBJECT).catch(() => undefined);
  const has = (name: string): boolean => described?.fields.some((f) => f.name === name) === true;
  const sellingModel = has(PRICEBOOK_ENTRY_SELLING_MODEL_FIELD);
  if (!described || has(PRICEBOOK_ENTRY_CURRENCY_FIELD) || !collide(sellingModel)) {
    return { dataset };
  }
  const code = await Promise.resolve(access.currency?.(orgId)).catch(() => undefined);
  const { standsFor } = keptPricebookEntries(prices, {
    sellingModel,
    oneCurrency: code === undefined ? {} : { code },
  });
  const standIn = new Map(standsFor.map(({ left, kept }) => [left.referenceId, kept.referenceId]));
  let naming = 0;
  const objects = dataset.objects.map((object) => ({
    ...object,
    records: object.records.flatMap((record) => {
      if (standIn.has(record.referenceId)) return [];
      const named = Object.entries(record.fields).flatMap(([field, value]) => {
        const kept = typeof value === 'string' ? standIn.get(value) : undefined;
        return kept === undefined ? [] : [[field, kept] as const];
      });
      if (named.length === 0) return [record];
      naming++;
      return [{ ...record, fields: { ...record.fields, ...Object.fromEntries(named) } }];
    }),
  }));
  /** A price's currency, when the dataset carries it. */
  const currencyOf = (price: Record<string, unknown>): string[] => {
    const currency = price[PRICEBOOK_ENTRY_CURRENCY_FIELD];
    return typeof currency === 'string' && currency !== '' ? [currency] : [];
  };
  // Two prices of one currency differ by something else, a selling model the
  // target does not have: neither is left out for its currency.
  const from = standsFor.flatMap(({ left, kept }) =>
    currencyOf(left).filter((currency) => !currencyOf(kept).includes(currency)),
  );
  const to = [...new Set(standsFor.flatMap(({ kept }) => currencyOf(kept)))];
  return {
    dataset: { ...dataset, objects },
    stoodFor: {
      count: standIn.size,
      from: [...new Set(from)],
      to,
      ...(code !== undefined && to.some((currency) => currency !== code)
        ? { writtenAs: code }
        : {}),
      naming,
    },
  };
}

/**
 * What a load, or its preview (`would`), says of them: `2 not sent: the
 * target has one currency, and a price book of it takes one price per product
 * — EUR left out for USD, and the 3 record(s) naming one written with the
 * price kept`.
 */
export function pricesStoodForNote(prices: PricesStoodFor, would = false): string {
  const swapped = prices.from.length > 0 && prices.to.length > 0;
  return (
    `${prices.count} ${would ? 'would not be sent' : 'not sent'}: the target has one currency, ` +
    'and a price book of it takes one price per product — ' +
    (swapped ? `${prices.from.join(', ')} left out for ${prices.to.join(', ')}` : 'one kept') +
    (prices.writtenAs === undefined ? '' : `, whose amounts go in as ${prices.writtenAs}`) +
    (prices.naming === 0
      ? ''
      : `, and the ${prices.naming} record(s) naming one ` +
        `${would ? 'would be ' : ''}written with the price kept`)
  );
}

/** The report's or the plan's `pricesStoodFor`, `{}` when the load sends every price. */
export function pricesStoodForOf(
  prices: PricesStoodFor | undefined,
  would = false,
): { pricesStoodFor?: FrozenPricesStoodFor[] } {
  if (!prices) return {};
  const note = pricesStoodForNote(prices, would);
  return {
    pricesStoodFor: [
      {
        objectApiName: PRICEBOOK_ENTRY_OBJECT,
        count: prices.count,
        note,
        leftOutIn: prices.from,
        keptIn: prices.to,
        ...(prices.writtenAs === undefined ? {} : { writtenAs: prices.writtenAs }),
      },
    ],
  };
}
