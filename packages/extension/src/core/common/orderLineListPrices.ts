/**
 * The list price of an order's lines, which Salesforce holds equal to the
 * amount of the price each line points to: sent with another, a line is
 * refused, "An Order Product must have the same List Price as the related
 * Price Book Entry".
 *
 * Between two orgs the price a line points to is often not the source's: one
 * the target already held, at its own amount, and that the run linked. Run
 * for real, an order whose product cost 10 in one org and 12 in the other was
 * written without its line, which a dry run had announced. Sent without its
 * list price, the line goes in and Salesforce gives it that of its price.
 *
 * So a line keeps the list price it was read with where the run wrote its
 * price at that very amount, and goes without it anywhere else: a price that
 * uses the standard one goes at the amount of the target's standard price, not
 * the one it was read with (`standardPriceAmounts.ts`). The lines of an
 * opportunity or of a quote have a list price too, which no write can set.
 */

import { PRICEBOOK_ENTRY_OBJECT } from '@sandforge/shared';
import { PRICE_AMOUNT, amountOf, usesTheStandardPrice } from './standardPriceAmounts.js';

/** The lines whose list price a write can set, and must set to their price's. */
export const ORDER_LINE_OBJECT = 'OrderItem';

const LIST_PRICE = 'ListPrice';
const LINE_PRICE = 'PricebookEntryId';

/** The amount a price written so holds in its org; undefined where nothing sent says it. */
function amountWritten(price: Readonly<Record<string, unknown>>): number | undefined {
  return usesTheStandardPrice(price) ? undefined : amountOf(price[PRICE_AMOUNT]);
}

/**
 * Whether an order's line keeps the list price it was read with: it has none
 * to lose, or the run writes its price, `price`, at that very amount.
 */
export function keepsItsListPrice(
  line: Readonly<Record<string, unknown>>,
  price: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const listed = amountOf(line[LIST_PRICE]);
  return listed === undefined || (price !== undefined && amountWritten(price) === listed);
}

/** An id by its first fifteen characters, which name the record in either form. */
const idKey = (id: string): string => id.slice(0, 15);

/**
 * The amount each price a run wrote went in at, by the id its lines name it
 * by. A price the run linked, or an earlier one wrote, or one that uses the
 * standard price, is not among them: what the target holds it at is its own.
 */
export class PricesOfTheRun {
  private readonly amounts = new Map<string, number>();
  /** The lines whose list price was taken out, until they are written. */
  private readonly unlisted = new WeakSet<object>();
  private lines = 0;
  /** The prices given the amount of the target's standard one, until they are written. */
  private readonly atStandard = new WeakSet<object>();
  private standard = 0;
  /** Why the target would not say its standard prices, where the run says it on the line of its prices. */
  standardUnread: string | undefined;

  /** Prices about to go at the amount of the target's standard price (`StandardAmounts.take`). */
  noteAtStandard(prices: Iterable<object>): void {
    for (const price of prices) this.atStandard.add(price);
  }

  /** A record the run wrote as `payload`, under the id what points to it is given. */
  noteWritten(objectApiName: string, id: string, payload: Readonly<Record<string, unknown>>): void {
    if (this.unlisted.delete(payload)) this.lines++;
    if (this.atStandard.delete(payload)) this.standard++;
    if (objectApiName !== PRICEBOOK_ENTRY_OBJECT) return;
    const amount = amountWritten(payload);
    if (amount === undefined) this.amounts.delete(idKey(id));
    else this.amounts.set(idKey(id), amount);
  }

  /**
   * Take its list price out of `payload` when it is an order's line whose
   * price the run did not write at that amount. A line with no price keeps
   * its own: nothing gives it another.
   *
   * @returns Whether it was taken out.
   */
  leaveListPrice(objectApiName: string, payload: Record<string, unknown>): boolean {
    if (objectApiName !== ORDER_LINE_OBJECT) return false;
    const price = payload[LINE_PRICE];
    if (typeof price !== 'string' || price === '') return false;
    const listed = amountOf(payload[LIST_PRICE]);
    if (listed === undefined || this.amounts.get(idKey(price)) === listed) return false;
    delete payload[LIST_PRICE];
    this.unlisted.add(payload);
    return true;
  }

  /**
   * What an object's result carries of the lines written without their list
   * price, and of the prices written at the target's standard one: nothing of
   * another object, or of none.
   */
  saidOf(objectApiName: string): { listPricesLeftOut?: number; pricesAtStandard?: number } {
    if (objectApiName === ORDER_LINE_OBJECT && this.lines > 0) {
      return { listPricesLeftOut: this.lines };
    }
    return objectApiName === PRICEBOOK_ENTRY_OBJECT && this.standard > 0
      ? { pricesAtStandard: this.standard }
      : {};
  }
}

/** A result with how many of its lines went without the source's list price; the result itself when none. */
export function withListPricesLeftOut<T extends { listPricesLeftOut?: number }>(
  result: T,
  lines: number | undefined,
): T {
  return lines ? { ...result, listPricesLeftOut: lines } : result;
}

/**
 * What a run and a dry run say of `lines` lines gone without the list price
 * they were read with, as a clause among an object's others; none for none.
 */
export function listPricesLeftOutClauses(lines: number | undefined): string[] {
  if (!lines) return [];
  return [
    `${lines} order product(s) go in without the list price read: each takes the amount of the ` +
      'price it points to in the target org, as Salesforce requires',
  ];
}

/** {@link listPricesLeftOutClauses} as sentences of their own. */
export function listPricesLeftOutLines(lines: number | undefined): string[] {
  return listPricesLeftOutClauses(lines).map((clause) => `${clause}.`);
}
