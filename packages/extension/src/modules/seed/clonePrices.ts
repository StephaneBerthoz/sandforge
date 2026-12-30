/**
 * The price books and prices of a clone from an org, as the platform takes
 * them, by the rule a Sync goes by (`modules/sync/syncPrices.ts`).
 *
 * Every org has one standard price book, which no copy can create. The clone
 * sent the source's as a price book of its own, and no price went in: a
 * product takes a price of its own only once it has a standard one. And with
 * the currencies converted, a product priced in two of which the target holds
 * one had its price in the other converted into the first, and the source's
 * own price in it was refused, the book holding one already.
 */

import {
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_OBJECT,
  type CloneObjectResult,
  type CurrencyReplaced,
} from '@sandforge/shared';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { PricesOfTheRun } from '../../core/common/orderLineListPrices.js';
import type { RunCurrencies } from '../../core/common/recordCurrencies.js';
import {
  StandardAmounts,
  standardAmountsUnreadNotes,
  usesTheStandardPrice,
} from '../../core/common/standardPriceAmounts.js';
import {
  namesAPricebook,
  pricesHeldWithTheirs,
  pricesHeldWithTheirsNote,
  readStandardPricebooks,
  settleSyncPrices,
  type SettledSyncRows,
  type StandardPricebooks,
} from '../sync/syncPrices.js';
import type { OperationOutcome } from '../sync/DataSync.js';

type Row = Record<string, unknown>;

/** The prices of a clone's write, settled. */
export interface SettledClonePrices {
  /** The rows to write, by their place among those given, standard prices first. */
  readonly order: readonly number[];
  /** How many of them, from the first, are standard prices: written in calls of their own. */
  readonly standardFirst: number;
  readonly settled: Pick<SettledSyncRows, 'prices' | 'leftIn' | 'standsFor'>;
}

/** Whether an object's records are, or name, a price book: what makes a clone read the standard ones. */
export function meetsAPricebook(
  objectApiName: string,
  described: { readonly fields: ReadonlyArray<{ readonly name: string }> } | undefined,
): boolean {
  return (
    objectApiName === PRICEBOOK_OBJECT ||
    (described?.fields ?? []).some(({ name }) => name === PRICEBOOK_ENTRY_BOOK_FIELD)
  );
}

/** The price books and prices of one clone: see the module's comment. */
export class ClonePrices {
  private books?: Promise<StandardPricebooks | undefined>;
  /** The prices the clone wrote, which its orders' lines take their list price by. */
  private readonly written = new PricesOfTheRun();

  private standardAmounts?: StandardAmounts;

  /**
   * @param currencies - Both orgs' currencies, as the clone reads them.
   * @param runningUser - The id of the user the clone writes as in the target.
   */
  constructor(
    private readonly source: SoqlQuery,
    private readonly target: SoqlQuery,
    private readonly currencies: () => Promise<RunCurrencies | undefined>,
    private readonly runningUser?: () => Promise<string | undefined>,
  ) {}

  private standard(): Promise<StandardPricebooks | undefined> {
    this.books ??= readStandardPricebooks(this.source, this.target);
    return this.books;
  }

  /**
   * Point each row that names the source's standard price book at the
   * target's, whether or not the clone copies price books.
   *
   * @param payloads - The rows about to be written, changed in place.
   * @param sources - The same rows as read, side by side.
   */
  async matchStandardBook(
    objectApiName: string,
    payloads: readonly Row[],
    sources: readonly Row[],
  ): Promise<void> {
    if (!namesAPricebook(objectApiName, [...sources])) return;
    const books = await this.standard();
    if (!books) return;
    for (const payload of payloads) {
      if (payload[PRICEBOOK_ENTRY_BOOK_FIELD] === books.source) {
        payload[PRICEBOOK_ENTRY_BOOK_FIELD] = books.target;
      }
    }
  }

  /**
   * Write rows of an object, an order's lines without the list price their
   * price may not have in the target (`orderLineListPrices.ts`), a price that
   * uses the standard one at the amount the target holds that one at
   * (`standardPriceAmounts.ts`). Where the target would not say it, the ones
   * it refuses say so.
   *
   * @param rows - The rows as they go, changed in place.
   * @param fields - The names of the fields the target's object has.
   * @param insert - The write, whose outcomes answer them in order.
   */
  async wroteWith<T extends { outcomes: OperationOutcome[] }>(
    objectApiName: string,
    rows: readonly Row[],
    fields: ReadonlySet<string>,
    insert: () => Promise<T>,
  ): Promise<T> {
    for (const row of rows) this.written.leaveListPrice(objectApiName, row);
    const unread = await this.takeStandardAmounts(objectApiName, rows, fields);
    const answer = await insert();
    answer.outcomes.forEach(({ success, id }, at) => {
      if (success && id) this.written.noteWritten(objectApiName, id, rows[at]);
    });
    if (unread === undefined) return answer;
    const outcomes = answer.outcomes.map((outcome, at) =>
      outcome.success || !usesTheStandardPrice(rows[at])
        ? outcome
        : {
            ...outcome,
            errors: [[...outcome.errors, ...standardAmountsUnreadNotes(unread)].join(' ')],
          },
    );
    return { ...answer, outcomes };
  }

  /** @returns Why the target would not say its standard prices, when it would not. */
  private async takeStandardAmounts(
    objectApiName: string,
    rows: readonly Row[],
    fields: ReadonlySet<string>,
  ): Promise<string | undefined> {
    if (objectApiName !== PRICEBOOK_ENTRY_OBJECT || !rows.some(usesTheStandardPrice)) {
      return undefined;
    }
    const books = await this.standard();
    this.standardAmounts ??= new StandardAmounts({
      query: this.target,
      ...(this.runningUser ? { runningUser: this.runningUser } : {}),
      ...(books ? { standardBook: books.target } : {}),
    });
    const { taken, unread } = await this.standardAmounts.take(objectApiName, rows, { fields });
    this.written.noteAtStandard(taken);
    return unread;
  }

  /** What an object's result carries of the prices written at the target's standard one, and of the order lines without their list price. */
  saidOf(objectApiName: string): Pick<CloneObjectResult, 'listPricesLeftOut' | 'pricesAtStandard'> {
    return this.written.saidOf(objectApiName);
  }

  /** Of the price books read, the standard one with the target's, by its source id: linked, never sent. */
  async standardBookAmong(sources: readonly Row[]): Promise<Map<string, string>> {
    const books = sources.length > 0 ? await this.standard() : undefined;
    return books && sources.some((row) => row['Id'] === books.source)
      ? new Map([[books.source, books.target]])
      : new Map();
  }

  /**
   * The prices in the order they are written, those the source's own price
   * in the currency written stands for left out; nothing for another object.
   *
   * @param payloads - The rows about to be written.
   * @param sources - The same rows as read, side by side.
   */
  async settle(
    objectApiName: string,
    payloads: Row[],
    sources: Row[],
  ): Promise<SettledClonePrices | undefined> {
    if (objectApiName !== PRICEBOOK_ENTRY_OBJECT || sources.length === 0) return undefined;
    const priced = sources.some((row) => typeof row['CurrencyIsoCode'] === 'string');
    const settled = settleSyncPrices(
      objectApiName,
      {
        records: payloads,
        sources,
        sourceIds: sources.map((row) => (typeof row['Id'] === 'string' ? row['Id'] : undefined)),
      },
      // Not read, no price is known for a standard one: the others are
      // settled all the same.
      (await this.standard()) ?? { source: '', target: '' },
      priced ? await this.currencies() : undefined,
    );
    const place = new Map(sources.map((row, index) => [row, index]));
    return {
      order: settled.sources.map((row) => place.get(row) ?? 0),
      standardFirst: settled.standardFirst,
      settled,
    };
  }
}

/** What a preview says of the prices in a currency the target does not hold active. */
export interface ClonePricesPreviewed {
  currenciesReplaced?: CurrencyReplaced[];
  pricesSettled?: NonNullable<CloneObjectResult['pricesSettled']>;
}

/**
 * How the prices a preview counted in such a currency will go: those the
 * source's own price stands for are replaced by it, and only the others are
 * written in another currency, their amounts converted.
 *
 * @param replaced - The prices counted per currency, all taken for converted.
 */
export function previewedPrices(
  replaced: readonly CurrencyReplaced[],
  settled: SettledClonePrices | undefined,
): ClonePricesPreviewed {
  const prices = settled?.settled.prices ?? [];
  const converted = replaced
    .map((entry) => ({
      ...entry,
      rows: prices
        .filter(({ from, how }) => from === entry.from && how === 'converted')
        .reduce((sum, { prices: count }) => sum + count, 0),
    }))
    .filter(({ rows }) => rows > 0);
  return {
    ...(converted.length > 0 ? { currenciesReplaced: converted } : {}),
    ...(prices.length > 0 ? { pricesSettled: prices } : {}),
  };
}

/**
 * Link each price left out to the copy of the one it stands for, for the
 * lines that name it, and say on the object's result how the prices went. One
 * whose own the target refused is counted failed with it; one the clone was
 * stopped before is left unsaid, as every record it did not reach.
 */
export function linkPricesLeftOut(
  result: CloneObjectResult,
  { settled }: Pick<SettledClonePrices, 'settled'>,
  written: Map<string, string>,
): void {
  const refused = new Set(result.errors.map(({ sourceId }) => sourceId));
  const heldWith: string[] = [];
  for (const [left, stand] of settled.standsFor) {
    const copy = written.get(stand);
    if (copy !== undefined) {
      written.set(left, copy);
      result.linkedCount = (result.linkedCount ?? 0) + 1;
      result.idMappings.push({ sourceId: left, targetId: copy });
    } else if (refused.has(stand)) {
      heldWith.push(left);
      result.failedCount++;
      result.errors.push({
        sourceId: left,
        message: pricesHeldWithTheirsNote(result.objectApiName, 1),
      });
    }
  }
  const prices = pricesHeldWithTheirs(settled, heldWith);
  if (prices.length > 0) result.pricesSettled = prices;
}
