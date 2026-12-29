import { describe, expect, it, vi } from 'vitest';
import { listPricesPlanned, pricesHeldOfTheLoad } from './loadPricesHeld.js';

const BOOK = '01s000000000001AAA';
const [WIDGET, GADGET] = ['01t000000000001AAA', '01t000000000002AAA'];
const HELD = '01u000000000001AAA';

const price = (rank: number, product: string) => ({
  referenceId: `PricebookEntry-00000${rank}`,
  fields: { Pricebook2Id: 'Pricebook2-000001', Product2Id: product, UnitPrice: 10 * rank },
});

const PRICES = [price(1, 'Product2-000001'), price(2, 'Product2-000002')];
const MAPPING = new Map([
  ['Pricebook2-000001', BOOK],
  ['Product2-000001', WIDGET],
]);

/** The target, which prices the widget alone. */
const query = () =>
  vi.fn(async (_soql: string) => [{ Id: HELD, Pricebook2Id: BOOK, Product2Id: WIDGET }]);

const given = (over: Partial<Parameters<typeof pricesHeldOfTheLoad>[0]> = {}) => ({
  prices: PRICES,
  refIndex: new Set(['Pricebook2-000001', 'Product2-000001', 'Product2-000002']),
  mapping: MAPPING,
  reused: new Set(MAPPING.keys()),
  purged: new Set<string>(),
  query: query(),
  describe: async () => ({ fields: [{ name: 'UnitPrice' }] }),
  ...over,
});

describe('pricesHeldOfTheLoad', () => {
  it('finds the price of a product the load reuses, and does not ask for one it writes', async () => {
    const asked = query();

    const held = await pricesHeldOfTheLoad(given({ query: asked }));

    expect([...held]).toEqual(['PricebookEntry-000001']);
    expect(asked.mock.calls.map(([soql]) => soql)).toEqual([
      `SELECT Id, Product2Id FROM PricebookEntry WHERE Pricebook2Id = '${BOOK}' ` +
        `AND Product2Id IN ('${WIDGET}')`,
    ]);
  });

  it('leaves to the insert a price without a currency, in a target of several, and links the others', async () => {
    const [widget] = PRICES;
    const held = { Id: HELD, Pricebook2Id: BOOK, Product2Id: WIDGET, CurrencyIsoCode: 'EUR' };
    const describe = vi.fn(async () => ({ fields: [{ name: 'CurrencyIsoCode' }] }));
    const ask = async (fields: Record<string, unknown>) => {
      const asked = vi.fn(async (_soql: string) => [held]);
      const prices = [{ ...widget, fields: { ...widget.fields, ...fields } }];
      const found = await pricesHeldOfTheLoad(given({ prices, query: asked, describe }));
      return { linked: found.size, asked: asked.mock.calls.length };
    };

    expect(await ask({ CurrencyIsoCode: 'EUR' })).toEqual({ linked: 1, asked: 1 });
    expect(await ask({ CurrencyIsoCode: 'USD' })).toEqual({ linked: 0, asked: 1 });
    expect(describe).not.toHaveBeenCalled();
    expect(await ask({})).toEqual({ linked: 0, asked: 0 });
    expect(describe).toHaveBeenCalledTimes(1);
  });

  it('leaves out a price a reload deletes first, and writes again', async () => {
    const held = await pricesHeldOfTheLoad(given({ purged: new Set([HELD.slice(0, 15)]) }));

    expect(held.size).toBe(0);
  });

  it('asks nothing of the prices of products the load writes', async () => {
    const asked = query();

    await pricesHeldOfTheLoad(given({ reused: new Set(['Pricebook2-000001']), query: asked }));

    expect(asked).not.toHaveBeenCalled();
  });

  it('throws what the target answered a read it refused, and never takes it for no price', async () => {
    const refused = async (): Promise<never> => {
      throw new Error('INSUFFICIENT_ACCESS');
    };

    await expect(pricesHeldOfTheLoad(given({ query: refused }))).rejects.toThrow(
      'INSUFFICIENT_ACCESS',
    );
  });

  it('knows a product by its place in the mapping, not by its id alone', async () => {
    const held = await pricesHeldOfTheLoad(
      given({
        prices: [price(1, GADGET), price(2, 'Product2-000001')],
      }),
    );

    expect([...held]).toEqual(['PricebookEntry-000002']);
  });
});

describe('listPricesPlanned', () => {
  const line = (priced: string, ListPrice?: number) => ({
    referenceId: `OrderItem-${priced}-${ListPrice}`,
    fields: { PricebookEntryId: priced, ListPrice, UnitPrice: 9 },
  });

  it('counts the lines on a price linked, or written at another amount', () => {
    const lines = [
      line('PricebookEntry-000001', 10),
      line('PricebookEntry-000002', 20),
      line('PricebookEntry-000002', 25),
      line('PricebookEntry-000001'),
    ];

    expect(
      listPricesPlanned('OrderItem', lines, PRICES, new Set(['PricebookEntry-000001'])),
    ).toEqual({ listPricesLeftOut: 2 });
    expect(listPricesPlanned('OrderItem', [lines[1]], PRICES, new Set())).toEqual({});
    expect(listPricesPlanned('OpportunityLineItem', lines, PRICES, new Set())).toEqual({});
    // At the standard price of the target, whatever the dataset holds.
    const standard = PRICES.map(({ referenceId, fields }) => ({
      referenceId,
      fields: { ...fields, UseStandardPrice: true },
    }));
    expect(listPricesPlanned('OrderItem', [lines[1]], standard, new Set())).toEqual({
      listPricesLeftOut: 1,
    });
  });
});
