import { describe, expect, it, vi } from 'vitest';
import { PricesOfTheRun } from '../../core/common/orderLineListPrices.js';
import {
  loadPricesClauses,
  pricesAtStandardOfTheLoad,
  pricesHeldOfTheLoad,
  pricesPlanned,
  takeStandardAmounts,
} from './loadPricesHeld.js';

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

/** The widget's price in the book of the partners, which follows its standard one. */
const PARTNERS = '01s000000000002AAA';
const follower = (over: Record<string, unknown> = {}) => ({
  Pricebook2Id: PARTNERS,
  Product2Id: WIDGET,
  UnitPrice: 10,
  UseStandardPrice: true,
  ...over,
});

/** A target that holds the widget's standard price at 77 euros and 88 dollars. */
function pricedTarget() {
  const query = vi.fn(async (soql: string): Promise<Array<Record<string, unknown>>> => {
    if (soql.includes('IsStandard = true')) return [{ Id: BOOK }];
    if (soql.includes('FROM User')) return [{ DefaultCurrencyIsoCode: 'EUR' }];
    return [
      { Product2Id: WIDGET, UnitPrice: 77, CurrencyIsoCode: 'EUR' },
      { Product2Id: WIDGET, UnitPrice: 88, CurrencyIsoCode: 'USD' },
    ];
  });
  return {
    query,
    describe: vi.fn(async () => ({ fields: [{ name: 'CurrencyIsoCode' }] })),
    runningUser: async () => '005000000000001AAA',
  };
}

describe('takeStandardAmounts', () => {
  it('names the prices given the amount of the target, in their currency or that of the user', async () => {
    const target = pricedTarget();
    const payloads: Array<Record<string, unknown>> = [
      follower({ CurrencyIsoCode: 'USD' }),
      follower(),
      follower({ UseStandardPrice: false }),
    ];
    const records = payloads.map((_, k) => ({ referenceId: `PricebookEntry-${k}` }));

    const given = await takeStandardAmounts(
      'PricebookEntry',
      records,
      payloads,
      new PricesOfTheRun(),
      target,
    );

    expect([...given]).toEqual(['PricebookEntry-0', 'PricebookEntry-1']);
    expect(payloads.map((price) => price.UnitPrice)).toEqual([88, 77, 10]);
  });

  it('asks nothing of another object, nor of prices that follow none', async () => {
    const target = pricedTarget();
    for (const [object, payload] of [
      ['Product2', { Name: 'Rack' }],
      ['PricebookEntry', follower({ UseStandardPrice: false })],
    ] as const) {
      const given = await takeStandardAmounts(
        object,
        [{ referenceId: 'R-1' }],
        [payload],
        new PricesOfTheRun(),
        target,
      );
      expect(given.size).toBe(0);
    }

    expect(target.query).not.toHaveBeenCalled();
    expect(target.describe).not.toHaveBeenCalled();
  });

  it('keeps why the target would not say its prices, for the line of the object', async () => {
    const target = {
      ...pricedTarget(),
      describe: vi.fn(async (): Promise<never> => {
        throw new Error('INSUFFICIENT_ACCESS');
      }),
    };
    const prices = new PricesOfTheRun();
    const payload = follower();

    const given = await takeStandardAmounts(
      'PricebookEntry',
      [{ referenceId: 'R-1' }],
      [payload],
      prices,
      target,
    );

    expect(given.size).toBe(0);
    expect(payload.UnitPrice).toBe(10);
    expect(loadPricesClauses({ objectApiName: 'PricebookEntry' }, prices)).toEqual([
      expect.stringContaining('INSUFFICIENT_ACCESS'),
    ]);
    expect(loadPricesClauses({ objectApiName: 'OrderItem' }, prices)).toEqual([]);
  });
});

describe('pricesAtStandardOfTheLoad', () => {
  const { refIndex, mapping, reused } = given();
  const load = { refIndex, mapping, reused };
  const sent = () =>
    new Map([
      [
        'PricebookEntry',
        [
          // The gadget goes in with the load, its standard price with it.
          price(2, 'Product2-000002'),
          {
            referenceId: 'PricebookEntry-000003',
            fields: follower({
              Pricebook2Id: 'Pricebook2-000002',
              Product2Id: 'Product2-000001',
              CurrencyIsoCode: 'USD',
            }),
          },
          {
            referenceId: 'PricebookEntry-000004',
            fields: follower({
              Pricebook2Id: 'Pricebook2-000002',
              Product2Id: 'Product2-000002',
              UnitPrice: 15,
            }),
          },
        ],
      ],
    ]);

  it('gives each the amount it would go in at, and leaves the dataset as it is', async () => {
    const target = pricedTarget();
    const records = sent();
    const [, ofTheWidget] = records.get('PricebookEntry')!;

    const given = await pricesAtStandardOfTheLoad(load, records, target);

    expect(given).toBe(2);
    expect(records.get('PricebookEntry')!.map(({ fields }) => fields.UnitPrice)).toEqual([
      20, 88, 20,
    ]);
    expect(ofTheWidget.fields.UnitPrice).toBe(10);
    // Of the product the load writes, the target is asked nothing.
    for (const [soql] of target.query.mock.calls) expect(soql).not.toContain('Product2-');
  });

  it('throws what the target answered a read it refused', async () => {
    const refused = {
      ...pricedTarget(),
      query: async (): Promise<never> => {
        throw new Error('INSUFFICIENT_ACCESS');
      },
    };

    await expect(pricesAtStandardOfTheLoad(load, sent(), refused)).rejects.toThrow(
      'INSUFFICIENT_ACCESS',
    );
  });
});

describe('pricesPlanned', () => {
  const line = (priced: string, ListPrice?: number) => ({
    referenceId: `OrderItem-${priced}-${ListPrice}`,
    fields: { PricebookEntryId: priced, ListPrice, UnitPrice: 9 },
  });
  const planned = (
    objectApiName: string,
    lines: ReturnType<typeof line>[],
    prices: Array<{ referenceId: string; fields: Record<string, unknown> }> = PRICES,
    reused = new Set<string>(),
  ) => pricesPlanned(objectApiName, lines, new Map([['PricebookEntry', prices]]), reused, 4);

  it('counts the lines on a price linked, or written at another amount', () => {
    const lines = [
      line('PricebookEntry-000001', 10),
      line('PricebookEntry-000002', 20),
      line('PricebookEntry-000002', 25),
      line('PricebookEntry-000001'),
    ];

    expect(planned('OrderItem', lines, PRICES, new Set(['PricebookEntry-000001']))).toEqual({
      listPricesLeftOut: 2,
    });
    expect(planned('OrderItem', [lines[1]])).toEqual({});
    expect(planned('OpportunityLineItem', lines)).toEqual({});
    // At the standard price of the target, whatever the dataset holds.
    const standard = PRICES.map(({ referenceId, fields }) => ({
      referenceId,
      fields: { ...fields, UseStandardPrice: true },
    }));
    expect(planned('OrderItem', [lines[1]], standard)).toEqual({ listPricesLeftOut: 1 });
  });

  it('says of the prices alone how many go at the amount of the standard one', () => {
    expect(planned('PricebookEntry', [])).toEqual({ pricesAtStandard: 4 });
  });
});
