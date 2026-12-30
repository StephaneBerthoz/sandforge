/**
 * What the prices the target holds change of a load: those of the dataset it
 * links to one of them, told before a record is written, and the amount of
 * those that use the standard price (`core/common/standardPriceAmounts.ts`),
 * which each takes of the target's, in the load and in its simulation alike.
 *
 * A load that reuses a product meets the prices it is sold at in the target,
 * and links its own to them once refused (`linkDuplicatesHeld`). Its
 * simulation counted each to insert — on a real org, "PricebookEntry: 1 to
 * insert" of a load that inserted none —, and an order's line sold at one of
 * them with the list price the load leaves to that price.
 */

import {
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  isPricebookEntry,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  ORDER_LINE_OBJECT,
  keepsItsListPrice,
  listPricesLeftOutClauses,
  withListPricesLeftOut,
  type PricesOfTheRun,
} from '../../core/common/orderLineListPrices.js';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { recordsHeldByKey, tellsItsCurrency } from '../../core/common/recordsHeldByKey.js';
import {
  PRICE_AMOUNT,
  StandardAmounts,
  pricesAtStandardClauses,
  standardAmountsUnreadNotes,
  usesTheStandardPrice,
  type StandardAmountsTaken,
} from '../../core/common/standardPriceAmounts.js';

/** A record of the dataset, as the target takes it, its lookups by referenceId. */
interface LoadRecord {
  referenceId: string;
  fields: Readonly<Record<string, unknown>>;
}

/** The target of a load, as its prices ask it. */
export interface PricedTarget {
  query: SoqlQuery;
  /** Its describe of its prices, read when one of the load's names no currency. */
  describe: () => Promise<{ fields: ReadonlyArray<{ name: string }> }>;
  /** The id of the user the load writes as. */
  runningUser: () => Promise<string | undefined>;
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

/** {@link StandardAmounts.take} with the fields the target's prices have, where one names no currency. */
async function taken(
  amounts: StandardAmounts,
  prices: Array<Record<string, unknown>>,
  describe: PricedTarget['describe'],
  named?: (rows: ReadonlyArray<Record<string, unknown>>) => Array<Record<string, unknown>>,
): Promise<StandardAmountsTaken> {
  const untold = prices.some(
    (price) => usesTheStandardPrice(price) && !tellsItsCurrency(price, undefined),
  );
  try {
    const fields = untold
      ? { fields: new Set((await describe()).fields.map(({ name }) => name)) }
      : {};
    return await amounts.take(PRICEBOOK_ENTRY_OBJECT, prices, {
      ...fields,
      ...(named ? { named: async (rows) => named(rows) } : {}),
    });
  } catch (err: unknown) {
    return { taken: new Set(), unread: extractErrorMessage(err) };
  }
}

/**
 * Give the prices an insert of the load is about to send that use the
 * standard one the amount the target holds it at, its lookups settled, and
 * note them among those of the run.
 *
 * @param records - The records `payloads` are of, side by side.
 * @returns The referenceIds of those it gave another amount than the dataset's.
 */
export async function takeStandardAmounts(
  objectApiName: string,
  records: ReadonlyArray<{ referenceId: string }>,
  payloads: Array<Record<string, unknown>>,
  prices: PricesOfTheRun,
  target: PricedTarget,
): Promise<Set<string>> {
  if (!isPricebookEntry(objectApiName)) return new Set();
  const given = await taken(new StandardAmounts(target), payloads, target.describe);
  prices.standardUnread ??= given.unread;
  return new Set(
    records.flatMap(({ referenceId }, at) => (given.taken.has(payloads[at]) ? [referenceId] : [])),
  );
}

/**
 * Of a load's simulation, give the prices of `sent` it would insert that use
 * the standard one the amount they would go in at: that of the standard price
 * the load writes before them, or of the one the target holds.
 *
 * @param sent - The records as the load sends them (`recordsAsSent`), by
 *   object: its prices are replaced by those so given.
 * @returns How many would go at another amount than the dataset's.
 * @throws What the target answered a read it refused, as any read a
 *   simulation needs.
 */
export async function pricesAtStandardOfTheLoad(
  load: {
    refIndex: { has(referenceId: string): boolean };
    mapping: ReadonlyMap<string, string>;
    reused: { has(referenceId: string): boolean };
  },
  sent: Map<string, Array<{ referenceId: string; fields: Record<string, unknown> }>>,
  target: PricedTarget,
): Promise<number> {
  const { refIndex, mapping, reused } = load;
  const prices = sent.get(PRICEBOOK_ENTRY_OBJECT) ?? [];
  const rows = new Map(
    prices
      .filter(({ referenceId }) => !reused.has(referenceId))
      .map(({ referenceId, fields }) => [
        referenceId,
        Object.fromEntries(
          Object.entries(fields).map(([field, value]) => [
            field,
            typeof value === 'string' && reused.has(value) ? (mapping.get(value) ?? value) : value,
          ]),
        ),
      ]),
  );
  const written = [...rows.values()];
  const amounts = new StandardAmounts(target);
  amounts.plan(written);
  // The target holds no price of a product that goes in with the load.
  const asked = (all: ReadonlyArray<Record<string, unknown>>) =>
    all.map((row) => (refIndex.has(String(row[PRICEBOOK_ENTRY_PRODUCT_FIELD])) ? {} : row));
  const given = await taken(amounts, written, target.describe, asked);
  if (given.unread !== undefined) throw new Error(given.unread);
  if (given.taken.size === 0) return 0;
  sent.set(
    PRICEBOOK_ENTRY_OBJECT,
    prices.map((price) => {
      const row = rows.get(price.referenceId);
      return row && given.taken.has(row)
        ? { ...price, fields: { ...price.fields, [PRICE_AMOUNT]: row[PRICE_AMOUNT] } }
        : price;
    }),
  );
  return given.taken.size;
}

/** What the line an object of a load ends on says of its prices, or of its order products. */
export function loadPricesClauses(
  result: { objectApiName: string; listPricesLeftOut?: number; pricesAtStandard?: number },
  prices: PricesOfTheRun,
): string[] {
  return [
    ...listPricesLeftOutClauses(result.listPricesLeftOut),
    ...pricesAtStandardClauses(result.pricesAtStandard),
    ...(isPricebookEntry(result.objectApiName)
      ? standardAmountsUnreadNotes(prices.standardUnread)
      : []),
  ];
}

/**
 * What a load's plan says of an object's prices, or of its order products:
 * {@link listPricesPlanned}, and how many prices would go in at the amount of
 * the target's standard one ({@link pricesAtStandardOfTheLoad}).
 *
 * @param sent - The records as the load sends them, by object.
 */
export function pricesPlanned(
  objectApiName: string,
  lines: readonly LoadRecord[],
  sent: ReadonlyMap<string, readonly LoadRecord[]>,
  reused: { has(referenceId: string): boolean },
  atStandard: number | undefined,
): { listPricesLeftOut?: number; pricesAtStandard?: number } {
  return {
    ...listPricesPlanned(objectApiName, lines, sent.get(PRICEBOOK_ENTRY_OBJECT) ?? [], reused),
    ...(isPricebookEntry(objectApiName) && atStandard ? { pricesAtStandard: atStandard } : {}),
  };
}

/**
 * What a load's plan says of the order lines it would write without the list
 * price they were read with: those whose price it links, or writes at
 * another amount.
 *
 * @param lines - The records of `objectApiName` it would insert.
 * @param prices - The dataset's prices as the load sends them.
 */
function listPricesPlanned(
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
