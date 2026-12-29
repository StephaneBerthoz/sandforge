/**
 * The list price of an order's lines in a clone, by the rule of every module
 * (`core/common/orderLineListPrices.ts`): a line keeps the one read where the
 * run wrote its price at that amount, and goes without it on a price the
 * target held, or that the run wrote at another.
 */

import { isPricebookEntry } from '@sandforge/shared';
import {
  listPricesLeftOutClauses,
  type PricesOfTheRun,
} from '../../../core/common/orderLineListPrices.js';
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

/** What the line an object ends on says of them, after what it wrote; nothing for no line. */
export function listPricesNote(prices: PricesOfTheRun, objectApiName: string): string {
  return listPricesLeftOutClauses(prices.saidOf(objectApiName).listPricesLeftOut)
    .map((clause) => `, ${clause}`)
    .join('');
}
