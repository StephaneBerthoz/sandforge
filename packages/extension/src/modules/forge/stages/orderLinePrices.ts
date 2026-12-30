/**
 * The amounts of the prices a clone writes and the list price of its order
 * lines, by the rules of every module. A price that uses the standard one goes
 * at the amount the target holds that one at
 * (`core/common/standardPriceAmounts.ts`). A line keeps the list price read
 * where the run wrote its price at that amount, and goes without it on a price
 * the target held, or that the run wrote at another
 * (`core/common/orderLineListPrices.ts`).
 */

import {
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  PRICEBOOK_ENTRY_OBJECT,
  isPricebookEntry,
} from '@sandforge/shared';
import {
  ORDER_LINE_OBJECT,
  listPricesLeftOutClauses,
  type PricesOfTheRun,
} from '../../../core/common/orderLineListPrices.js';
import {
  pricesAtStandardClauses,
  standardAmountsUnreadNotes,
  type StandardAmounts,
} from '../../../core/common/standardPriceAmounts.js';
import { PRICE_PARENTS } from '../../sync/pricesHeld.js';
import type { FieldInfo, ForgeProgressEvent } from '../ForgeExecutor.js';
import type { IdRemapper } from '../IdRemapper.js';
import type { CleanedRecord } from './RecordCleaner.js';

/** The rows of one call of a node's write, side by side with the records they come from. */
interface Round {
  records: readonly Record<string, unknown>[];
  cleaned: readonly CleanedRecord[];
}

/**
 * Note, of the rows a node handed to its write, the prices and the lines the
 * run wrote, a simulation what it would: a row linked to a record the target
 * held is neither, nor is a line an upsert found, which keeps its list price.
 */
export function noteOrderPrices(
  prices: PricesOfTheRun,
  objectApiName: string,
  rounds: readonly Round[],
  remapper: Pick<IdRemapper, 'get' | 'isExisting' | 'wasCreated'>,
): void {
  for (const { records, cleaned } of rounds) {
    records.forEach((payload, at) => {
      const sourceId = cleaned[at]?.source['Id'];
      if (typeof sourceId !== 'string' || remapper.isExisting(sourceId)) return;
      if (!isPricebookEntry(objectApiName) && !remapper.wasCreated(sourceId)) return;
      const id = remapper.get(sourceId);
      if (id) prices.noteWritten(objectApiName, id, payload);
    });
  }
}

/** What a call of prices is taken with. */
interface PricesTaken {
  amounts: StandardAmounts;
  prices: PricesOfTheRun;
  remapper: Pick<IdRemapper, 'get'>;
  onProgress: (event: ForgeProgressEvent) => void;
}

/**
 * Give the prices of a call about to go that use the standard one the amount
 * the target holds it at. A row an upsert finds goes without what only an
 * insert sets, its product with it: the row read says which it is of.
 */
export async function takeStandardAmounts(
  objectApiName: string,
  { records, cleaned }: Round & { records: Record<string, unknown>[] },
  fields: readonly Pick<FieldInfo, 'name'>[] | undefined,
  { amounts, prices, remapper, onProgress }: PricesTaken,
): Promise<void> {
  if (!isPricebookEntry(objectApiName)) return;
  const read = new Map<object, Record<string, unknown> | undefined>(
    records.map((payload, at) => [payload, cleaned[at]?.source]),
  );
  const { taken, unread } = await amounts.take(objectApiName, records, {
    ...(fields ? { fields: new Set(fields.map(({ name }) => name)) } : {}),
    named: async (rows) =>
      rows.map((payload) => {
        const source = read.get(payload) ?? {};
        const named: Record<string, unknown> = {
          [PRICEBOOK_ENTRY_CURRENCY_FIELD]: source[PRICEBOOK_ENTRY_CURRENCY_FIELD],
          ...payload,
        };
        for (const { field } of PRICE_PARENTS) {
          const id = source[field];
          if (named[field] === undefined && typeof id === 'string') named[field] = remapper.get(id);
        }
        return named;
      }),
  });
  prices.noteAtStandard(taken);
  sayStandardAmountsUnread(objectApiName, unread, onProgress);
}

/** Say on an object's line, while it goes, that the target would not say its standard prices. */
export function sayStandardAmountsUnread(
  objectName: string,
  unread: string | undefined,
  onProgress: (event: ForgeProgressEvent) => void,
  before = '',
): void {
  for (const note of standardAmountsUnreadNotes(unread)) {
    onProgress({
      objectName,
      status: 'running',
      progress: 0,
      message: `${before}${objectName}: ${note}`,
    });
  }
}

/** What the line an object ends on says of them, after what it wrote; nothing for none. */
export function listPricesNote(prices: PricesOfTheRun, objectApiName: string): string {
  const { listPricesLeftOut, pricesAtStandard } = prices.saidOf(objectApiName);
  return [
    ...listPricesLeftOutClauses(listPricesLeftOut),
    ...pricesAtStandardClauses(pricesAtStandard),
  ]
    .map((clause) => `, ${clause}`)
    .join('');
}

/** What a run's summary carries of them. */
export function orderPricesSaid(prices: PricesOfTheRun): {
  listPricesLeftOut?: number;
  pricesAtStandard?: number;
} {
  return { ...prices.saidOf(ORDER_LINE_OBJECT), ...prices.saidOf(PRICEBOOK_ENTRY_OBJECT) };
}
