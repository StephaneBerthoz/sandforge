import { describe, expect, it } from 'vitest';
import {
  PricesOfTheRun,
  keepsItsListPrice,
  listPricesLeftOutLines,
  withListPricesLeftOut,
} from './orderLineListPrices.js';

const PRICE = '01u000000000001';

/** An order's line on `PRICE`, listed at `listed`. */
const line = (listed: unknown): Record<string, unknown> => ({
  PricebookEntryId: `${PRICE}AAA`,
  ListPrice: listed,
  UnitPrice: 9,
  Quantity: 2,
});

describe('the list price of an order line', () => {
  it('leaves without it on a price the run did not write', () => {
    const payload = line(10);

    expect(new PricesOfTheRun().leaveListPrice('OrderItem', payload)).toBe(true);

    expect(payload).toEqual({ PricebookEntryId: `${PRICE}AAA`, UnitPrice: 9, Quantity: 2 });
  });

  it('keeps it on a price the run wrote at that amount, whichever form its id is in', () => {
    const prices = new PricesOfTheRun();
    prices.noteWritten('PricebookEntry', PRICE, { UnitPrice: '10.0' });
    const payload = line(10);

    expect(prices.leaveListPrice('OrderItem', payload)).toBe(false);

    expect(payload).toEqual(line(10));
  });

  it('leaves without it on a price the run wrote at another amount', () => {
    // A price changed since the order was made, or given a default.
    const prices = new PricesOfTheRun();
    prices.noteWritten('PricebookEntry', PRICE, { UnitPrice: 99 });

    expect(prices.leaveListPrice('OrderItem', line(10))).toBe(true);
  });

  it('leaves without it on a price written with no amount', () => {
    const prices = new PricesOfTheRun();
    prices.noteWritten('PricebookEntry', PRICE, { UnitPrice: null });

    expect(prices.leaveListPrice('OrderItem', line(0))).toBe(true);
  });

  it('leaves without it on a price that takes the standard one, whatever amount it was sent with', () => {
    // A price of the kind `Use Standard Price` holds the standard price's
    // amount in its org, which may not be the one read.
    for (const UseStandardPrice of [true, 'true']) {
      const prices = new PricesOfTheRun();
      const price = { UnitPrice: 10, UseStandardPrice };
      prices.noteWritten('PricebookEntry', PRICE, { UnitPrice: 10 });
      prices.noteWritten('PricebookEntry', PRICE, price);

      expect(prices.leaveListPrice('OrderItem', line(10))).toBe(true);
      expect(keepsItsListPrice(line(10), price)).toBe(false);
    }
    const own = { UnitPrice: 10, UseStandardPrice: false };
    const prices = new PricesOfTheRun();
    prices.noteWritten('PricebookEntry', PRICE, own);

    expect(prices.leaveListPrice('OrderItem', line(10))).toBe(false);
    expect(keepsItsListPrice(line(10), own)).toBe(true);
  });

  it('keeps that of a line with no price, and touches no line without one', () => {
    const prices = new PricesOfTheRun();
    const free = { ListPrice: 10, UnitPrice: 9 };

    expect(prices.leaveListPrice('OrderItem', free)).toBe(false);
    expect(free.ListPrice).toBe(10);
    expect(prices.leaveListPrice('OrderItem', line(null))).toBe(false);
    expect(prices.leaveListPrice('OrderItem', line(''))).toBe(false);
  });

  it('counts the lines written so, each once, and none the target refused', () => {
    const prices = new PricesOfTheRun();
    const [written, refused] = [line(10), line(10)];
    prices.leaveListPrice('OrderItem', written);
    prices.leaveListPrice('OrderItem', refused);

    prices.noteWritten('OrderItem', '802000000000001AAA', written);
    prices.noteWritten('OrderItem', '802000000000001AAA', written);

    expect(prices.saidOf('OrderItem')).toEqual({ listPricesLeftOut: 1 });
    expect(prices.saidOf('Order')).toEqual({});
    expect(new PricesOfTheRun().saidOf('OrderItem')).toEqual({});
  });

  it('touches no other object, and takes no amount from one', () => {
    const prices = new PricesOfTheRun();
    prices.noteWritten('Product2', PRICE, { UnitPrice: 10 });

    expect(prices.leaveListPrice('OpportunityLineItem', line(10))).toBe(false);
    expect(prices.leaveListPrice('OrderItem', line(10))).toBe(true);
  });
});

describe('what a run says of them', () => {
  it('counts them on the result and in a sentence, and says nothing of none', () => {
    const result: { success: number; listPricesLeftOut?: number } = { success: 2 };

    expect(withListPricesLeftOut(result, 2)).toEqual({ success: 2, listPricesLeftOut: 2 });
    expect(withListPricesLeftOut(result, 0)).toBe(result);
    expect(listPricesLeftOutLines(undefined)).toEqual([]);
    expect(listPricesLeftOutLines(2)).toEqual([
      '2 order product(s) go in without the list price read: each takes the amount of the price it ' +
        'points to in the target org, as Salesforce requires.',
    ]);
  });
});
