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
 * price at that very amount, and goes without it anywhere else. The lines of
 * an opportunity or of a quote have a list price too, which no write can set.
 */

import { PRICEBOOK_ENTRY_OBJECT } from '@sandforge/shared';

/** The lines whose list price a write can set, and must set to their price's. */
export const ORDER_LINE_OBJECT = 'OrderItem';

const LIST_PRICE = 'ListPrice';
const LINE_PRICE = 'PricebookEntryId';
const PRICE_AMOUNT = 'UnitPrice';

/** An amount as a number: a query answers one, a bulk read or a mapping may hold its text. */
function amountOf(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
    return undefined;
  }
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : undefined;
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
  return listed === undefined || (price !== undefined && amountOf(price[PRICE_AMOUNT]) === listed);
}

/** An id by its first fifteen characters, which name the record in either form. */
const idKey = (id: string): string => id.slice(0, 15);

/**
 * The amount each price a run wrote went in at, by the id its lines name it
 * by. A price the run linked, or an earlier one wrote, is not among them:
 * what the target holds it at is its own.
 */
export class PricesOfTheRun {
  private readonly amounts = new Map<string, number>();
  /** The lines whose list price was taken out, until they are written. */
  private readonly unlisted = new WeakSet<object>();
  private lines = 0;

  /** A record the run wrote as `payload`, under the id what points to it is given. */
  noteWritten(objectApiName: string, id: string, payload: Readonly<Record<string, unknown>>): void {
    if (this.unlisted.delete(payload)) this.lines++;
    if (objectApiName !== PRICEBOOK_ENTRY_OBJECT) return;
    const amount = amountOf(payload[PRICE_AMOUNT]);
    if (amount !== undefined) this.amounts.set(idKey(id), amount);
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

  /** What an object's result carries of the lines written so: nothing of another object, or of none. */
  saidOf(objectApiName: string): { listPricesLeftOut?: number } {
    return objectApiName === ORDER_LINE_OBJECT && this.lines > 0
      ? { listPricesLeftOut: this.lines }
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
