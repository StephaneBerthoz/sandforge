import { describe, expect, it, vi } from 'vitest';
import {
  StandardAmounts,
  pricesAtStandardLines,
  standardAmountsUnreadNotes,
  usesTheStandardPrice,
} from './standardPriceAmounts.js';

const STANDARD = '01s000000000001AAA';
const PARTNERS = '01s000000000002AAA';
const WIDGET = '01t000000000001AAA';
const GADGET = '01t000000000002AAA';
const USER = '005000000000001AAA';

type Row = Record<string, unknown>;

/** A price of the partners' book that uses the standard one. */
const following = (over: Row = {}): Row => ({
  Pricebook2Id: PARTNERS,
  Product2Id: WIDGET,
  UnitPrice: 10,
  UseStandardPrice: true,
  ...over,
});

/** The target's standard prices, and what it was asked. */
function target(prices: Row[], userCurrency?: string) {
  const query = vi.fn(async (soql: string): Promise<Row[]> => {
    if (soql.includes('IsStandard = true')) return [{ Id: STANDARD }];
    if (soql.includes('FROM User')) return [{ DefaultCurrencyIsoCode: userCurrency }];
    if (soql.includes('WHERE Id IN')) return [{ Id: '01u000000000009AAA', Product2Id: WIDGET }];
    return prices.filter((price) => soql.includes(`'${String(price['Product2Id'])}'`));
  });
  return { query, asked: () => query.mock.calls.map(([soql]) => soql) };
}

const held = (UnitPrice: unknown, over: Row = {}): Row => ({
  Product2Id: WIDGET,
  UnitPrice,
  ...over,
});
const IN_SEVERAL = new Set(['Product2Id', 'UnitPrice', 'UseStandardPrice', 'CurrencyIsoCode']);

describe('the amount of a price that uses the standard one', () => {
  it('is the one the target holds the standard price at, not the one read', async () => {
    const org = target([held(77)]);
    const price = following();

    const { taken, unread } = await new StandardAmounts(org).take('PricebookEntry', [price]);

    expect(price).toEqual(following({ UnitPrice: 77 }));
    expect([...taken]).toEqual([price]);
    expect(unread).toBeUndefined();
    expect(org.asked()).toEqual([
      'SELECT Id FROM Pricebook2 WHERE IsStandard = true LIMIT 1',
      `SELECT UnitPrice, Product2Id FROM PricebookEntry WHERE Pricebook2Id = '${STANDARD}' ` +
        `AND Product2Id IN ('${WIDGET}')`,
    ]);
  });

  it('is left as read where it is that one, whatever type each is told in', async () => {
    const price = following({ UnitPrice: '77.00', UseStandardPrice: 'true' });

    const { taken } = await new StandardAmounts(target([held(77)])).take('PricebookEntry', [price]);

    expect(taken.size).toBe(0);
    expect(price['UnitPrice']).toBe('77.00');
  });

  it('is given to a price read without one, which the target requires', async () => {
    const price = following({ UnitPrice: undefined });

    await new StandardAmounts(target([held(77)])).take('PricebookEntry', [price]);

    expect(price['UnitPrice']).toBe(77);
  });

  it('is no concern of a price of its own amount, of a standard price, nor of another object', async () => {
    const org = target([held(77)]);
    const amounts = new StandardAmounts(org);
    const own = following({ UseStandardPrice: false });
    const standard = following({ Pricebook2Id: STANDARD });
    const other = following();

    await amounts.take('PricebookEntry', [own]);
    await amounts.take('OrderItem', [other]);
    expect(org.query).not.toHaveBeenCalled();
    await amounts.take('PricebookEntry', [standard]);

    expect([own, standard, other].map((row) => row['UnitPrice'])).toEqual([10, 10, 10]);
    expect(usesTheStandardPrice({ UseStandardPrice: 'false' })).toBe(false);
  });

  it('is that of its own currency and its own selling model', async () => {
    const [MONTHLY, YEARLY] = ['0jP000000000001AAA', '0jP000000000002AAA'];
    const org = target([
      held(44, { CurrencyIsoCode: 'EUR', ProductSellingModelId: MONTHLY }),
      held(48, { CurrencyIsoCode: 'USD', ProductSellingModelId: MONTHLY }),
      held(480, { CurrencyIsoCode: 'USD', ProductSellingModelId: YEARLY }),
    ]);
    const price = (CurrencyIsoCode: string, ProductSellingModelId: string) =>
      following({ CurrencyIsoCode, ProductSellingModelId });
    const prices = [
      price('EUR', MONTHLY),
      price('USD', MONTHLY),
      price('USD', YEARLY),
      // The target has no standard price of it: it refuses the price, and says so.
      price('EUR', YEARLY),
    ];

    await new StandardAmounts(org).take('PricebookEntry', prices);

    expect(prices.map((row) => row['UnitPrice'])).toEqual([44, 48, 480, 10]);
  });

  it('is that of the product sold under no model, for a price that names none', async () => {
    const YEARLY = '0jP000000000002AAA';
    const org = target([
      held(77, { CurrencyIsoCode: 'EUR', ProductSellingModelId: null }),
      held(480, { CurrencyIsoCode: 'EUR', ProductSellingModelId: YEARLY }),
    ]);
    // A query answers the fields it names alone.
    const query = async (soql: string): Promise<Row[]> => {
      const columns = /^SELECT (.+?) FROM /.exec(soql)![1].split(', ');
      const rows = await org.query(soql);
      return rows.map((row) =>
        Object.fromEntries(columns.filter((c) => c in row).map((c) => [c, row[c]])),
      );
    };
    const fields = vi.fn(async () => new Set([...IN_SEVERAL, 'ProductSellingModelId']));
    const amounts = new StandardAmounts({ query, fields });
    const price = following({ CurrencyIsoCode: 'EUR' });

    await amounts.take('PricebookEntry', [price]);
    await amounts.take('PricebookEntry', [following({ CurrencyIsoCode: 'EUR' })]);

    expect(price['UnitPrice']).toBe(77);
    expect(fields).toHaveBeenCalledTimes(1);
  });

  it('is that of the currency of the user who writes, for a price that names none', async () => {
    const both = [held(44, { CurrencyIsoCode: 'EUR' }), held(48, { CurrencyIsoCode: 'USD' })];
    const take = async (userCurrency: string | undefined, prices = both, writer = true) => {
      const price = following();
      const amounts = new StandardAmounts({
        ...target(prices, userCurrency),
        ...(writer ? { runningUser: async () => USER } : {}),
      });
      await amounts.take('PricebookEntry', [price], { fields: IN_SEVERAL });
      return price['UnitPrice'];
    };

    expect(await take('USD')).toBe(48);
    expect(await take('EUR')).toBe(44);
    // The one held in another currency is not the one it follows.
    expect(await take('USD', both.slice(0, 1))).toBe(10);
    // Not known: two that differ are no answer, two alike are one.
    expect(await take('USD', both, false)).toBe(10);
    expect(await take('USD', [both[0], { ...both[1], UnitPrice: 44 }], false)).toBe(44);
  });

  it('is told of an update by the price its id names, which names no product', async () => {
    const org = target([held(77)]);
    const price = { Id: '01u000000000009AAA', UnitPrice: 10, UseStandardPrice: true };

    await new StandardAmounts(org).take('PricebookEntry', [price]);

    expect(price).toEqual({ Id: '01u000000000009AAA', UnitPrice: 77, UseStandardPrice: true });
  });

  it('is told of an update that does not say whether it uses that price by the record it updates', async () => {
    const [FOLLOWS, OWN] = ['01u000000000001AAA', '01u000000000002AAA'];
    const query = vi.fn(async (soql: string): Promise<Row[]> => {
      if (soql.includes('IsStandard = true')) return [{ Id: STANDARD }];
      if (!soql.includes('WHERE Id IN')) return [held(77)];
      return [FOLLOWS, OWN].map((Id) => ({
        Id,
        Pricebook2Id: PARTNERS,
        Product2Id: WIDGET,
        UseStandardPrice: Id === FOLLOWS,
      }));
    });
    const update = (Id: string, more: Row = { UnitPrice: 12 }): Row => ({ Id, ...more });
    const prices = [
      update(FOLLOWS),
      update(OWN),
      update(FOLLOWS, { UnitPrice: 12, UseStandardPrice: false }),
      update(FOLLOWS, { IsActive: false }),
    ];

    const { taken } = await new StandardAmounts({ query }).take('PricebookEntry', prices);

    expect(prices.map((price) => price['UnitPrice'])).toEqual([77, 12, 12, undefined]);
    expect([...taken]).toEqual([prices[0]]);
  });

  it('is taken by those that say so, and by those whose record in the target does', async () => {
    const [FOLLOWS, OWN] = ['01u000000000001AAA', '01u000000000002AAA'];
    const prices: Row[] = [
      following(),
      following({ UseStandardPrice: false }),
      { Id: FOLLOWS, UnitPrice: 12 },
      { Id: OWN, UnitPrice: 12 },
    ];
    const query = async (): Promise<Row[]> =>
      [FOLLOWS, OWN].map((Id) => ({ Id, UseStandardPrice: Id === FOLLOWS }));
    const closed = async (): Promise<Row[]> => {
      throw new Error('INSUFFICIENT_ACCESS');
    };

    const told = async (asked: typeof query | undefined): Promise<Row[]> => [
      ...(await new StandardAmounts({ query: asked }).followers(prices)),
    ];

    expect(await told(query)).toEqual([prices[0], prices[2]]);
    expect(await told(closed)).toEqual([prices[0]]);
    expect(await told(undefined)).toEqual([prices[0]]);
  });

  it('asks nothing of a price that does not say, where the user may not see the field or the price is new', async () => {
    const org = target([held(77)]);
    const amounts = new StandardAmounts(org);

    await amounts.take('PricebookEntry', [{ Product2Id: WIDGET, UnitPrice: 12 }]);
    await amounts.take('PricebookEntry', [{ Id: '01u000000000009AAA', UnitPrice: 12 }], {
      fields: new Set(['Product2Id', 'UnitPrice']),
    });

    expect(org.query).not.toHaveBeenCalled();
  });

  it('is left as read, and says why, where the target would not be asked', async () => {
    const refused = async (): Promise<never> => {
      throw new Error('INSUFFICIENT_ACCESS');
    };
    const price = following();

    const answer = await new StandardAmounts({ query: refused }).take('PricebookEntry', [price]);

    expect(answer).toEqual({ taken: new Set(), unread: 'INSUFFICIENT_ACCESS' });
    expect(price['UnitPrice']).toBe(10);
    expect(standardAmountsUnreadNotes(answer.unread).join()).toContain('INSUFFICIENT_ACCESS');
    expect(standardAmountsUnreadNotes(undefined)).toEqual([]);
    const unasked = await new StandardAmounts({ query: undefined }).take('PricebookEntry', [price]);
    expect(unasked.taken.size).toBe(0);
  });

  it('asks once a product, two hundred a query, and once for the standard price book', async () => {
    const products = Array.from({ length: 450 }, (_, n) => `01t${String(n).padStart(12, '0')}AAA`);
    const org = target(products.map((Product2Id) => held(77, { Product2Id })));
    const amounts = new StandardAmounts(org);
    const prices = products.map((Product2Id) => following({ Product2Id }));

    const { taken } = await amounts.take('PricebookEntry', prices);
    await amounts.take('PricebookEntry', [following()]);

    expect(taken.size).toBe(450);
    // The book, three pages of products, then the one asked after.
    expect(org.query).toHaveBeenCalledTimes(5);
    const known = target([held(77)]);
    await new StandardAmounts({ ...known, standardBook: STANDARD }).take('PricebookEntry', [
      following(),
    ]);
    expect(known.query).toHaveBeenCalledTimes(1);
  });
});

describe('the amount of such a price in a simulation', () => {
  const made = { Pricebook2Id: STANDARD, Product2Id: GADGET, UnitPrice: 25 };

  it('is the one the run would write the standard price at, which the target does not hold', async () => {
    const amounts = new StandardAmounts(target([held(77)]));
    amounts.plan([made, { ...made, Pricebook2Id: PARTNERS, UnitPrice: 99 }]);
    const [gadget, widget] = [following({ Product2Id: GADGET }), following()];

    const { taken } = await amounts.take('PricebookEntry', [gadget, widget]);

    expect([gadget, widget].map((row) => row['UnitPrice'])).toEqual([25, 77]);
    expect(taken.size).toBe(2);
  });

  it('is the one an update of the standard price sets, which names its record alone', async () => {
    const [ITS, OTHER] = ['01u000000000001AAA', '01u000000000002AAA'];
    const query = async (soql: string): Promise<Row[]> => {
      if (soql.includes('IsStandard = true')) return [{ Id: STANDARD }];
      const at = (Id: string, Pricebook2Id: string): Row[] =>
        soql.includes(`'${Id}'`) ? [{ Id, Pricebook2Id, Product2Id: WIDGET }] : [];
      return soql.includes('WHERE Id IN')
        ? [...at(ITS, STANDARD), ...at(OTHER, PARTNERS)]
        : [held(77)];
    };
    const amounts = new StandardAmounts({ query });
    const update = { Id: OTHER, UnitPrice: 90, UseStandardPrice: true };
    const insert = following({ UnitPrice: 90 });

    amounts.plan([{ Id: ITS, UnitPrice: 90 }, update]);
    const { taken } = await amounts.take('PricebookEntry', [update, insert]);

    expect(taken.size).toBe(0);
    expect([update, insert].map((row) => row.UnitPrice)).toEqual([90, 90]);
  });

  it('is asked under the ids the target knows its product by, and left under the run’s own', async () => {
    const org = target([held(77)]);
    const price = following({ Product2Id: 'the one of the simulation' });

    await new StandardAmounts(org).take('PricebookEntry', [price], {
      named: async (prices) => prices.map((row) => ({ ...row, Product2Id: WIDGET })),
    });

    expect(price).toMatchObject({ Product2Id: 'the one of the simulation', UnitPrice: 77 });
  });
});

describe('what a run says of them', () => {
  it('counts them in a sentence, and says nothing of none', () => {
    expect(pricesAtStandardLines(undefined)).toEqual([]);
    expect(pricesAtStandardLines(0)).toEqual([]);
    expect(pricesAtStandardLines(2)).toEqual([
      '2 price(s) that use the standard price (UseStandardPrice) go in at the amount the target ' +
        'org holds it at, not the one read, as Salesforce requires.',
    ]);
  });
});
