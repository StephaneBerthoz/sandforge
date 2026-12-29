import { describe, expect, it, vi } from 'vitest';

import type { SoqlQuery } from './platformRecords.js';
import { isHeldByAKey, recordsHeldByKey, tellsItsCurrency } from './recordsHeldByKey.js';

const BOOK = '01s000000000001AAA';
const OTHER_BOOK = '01s000000000002AAA';
const WIDGET = '01t000000000001AAA';
const GADGET = '01t000000000002AAA';
const MONTHLY = '0jP000000000001AAA';
const MULTI = new Set(['Pricebook2Id', 'Product2Id', 'CurrencyIsoCode', 'UnitPrice']);

/** A target that holds `prices`, and answers the columns it is asked for. */
function holding(...prices: Record<string, unknown>[]) {
  return vi.fn<SoqlQuery>(async (soql) =>
    prices.filter(
      (price) => soql.includes(`'${price.Pricebook2Id}'`) && soql.includes(`'${price.Product2Id}'`),
    ),
  );
}

describe('the price a target holds under the key of one it refused', () => {
  it('is found by its product, its price book and its currency, in one query a price book', async () => {
    const query = holding(
      { Id: '01uUSD', Pricebook2Id: BOOK, Product2Id: WIDGET, CurrencyIsoCode: 'USD' },
      { Id: '01uEUR', Pricebook2Id: BOOK, Product2Id: WIDGET, CurrencyIsoCode: 'EUR' },
      { Id: '01uGADGET', Pricebook2Id: BOOK, Product2Id: GADGET, CurrencyIsoCode: 'USD' },
      { Id: '01uOTHER', Pricebook2Id: OTHER_BOOK, Product2Id: WIDGET, CurrencyIsoCode: 'USD' },
    );

    const found = await recordsHeldByKey(
      query,
      'PricebookEntry',
      [
        { Pricebook2Id: BOOK, Product2Id: WIDGET, CurrencyIsoCode: 'EUR', UnitPrice: 12 },
        { Pricebook2Id: BOOK, Product2Id: GADGET, CurrencyIsoCode: 'USD', UnitPrice: 5 },
        { Pricebook2Id: OTHER_BOOK, Product2Id: WIDGET, CurrencyIsoCode: 'USD', UnitPrice: 9 },
        { Pricebook2Id: OTHER_BOOK, Product2Id: GADGET, CurrencyIsoCode: 'USD', UnitPrice: 9 },
      ],
      MULTI,
    );

    expect(found).toEqual(['01uEUR', '01uGADGET', '01uOTHER', undefined]);
    expect(query.mock.calls.map(([soql]) => soql)).toEqual([
      `SELECT Id, Product2Id, CurrencyIsoCode FROM PricebookEntry WHERE Pricebook2Id = '${BOOK}' ` +
        `AND Product2Id IN ('${WIDGET}', '${GADGET}')`,
      `SELECT Id, Product2Id, CurrencyIsoCode FROM PricebookEntry WHERE Pricebook2Id = ` +
        `'${OTHER_BOOK}' AND Product2Id IN ('${WIDGET}', '${GADGET}')`,
    ]);
  });

  it('is told from the product’s other prices by its selling model, none being one of its own', async () => {
    const prices = [
      { Id: '01uPLAIN', Pricebook2Id: BOOK, Product2Id: WIDGET, ProductSellingModelId: null },
      { Id: '01uMONTHLY', Pricebook2Id: BOOK, Product2Id: WIDGET, ProductSellingModelId: MONTHLY },
    ];
    const fields = new Set(['ProductSellingModelId']);
    const sent = { Pricebook2Id: BOOK, Product2Id: WIDGET };

    expect(
      await recordsHeldByKey(
        holding(...prices),
        'PricebookEntry',
        [sent, { ...sent, ProductSellingModelId: MONTHLY.slice(0, 15) }],
        fields,
      ),
    ).toEqual(['01uPLAIN', '01uMONTHLY']);
  });

  it('is none when the target has several it could be, and asks for no field the target lacks', async () => {
    const sent = { Pricebook2Id: BOOK, Product2Id: WIDGET };
    const usd = { Id: '01uUSD', Pricebook2Id: BOOK, Product2Id: WIDGET, CurrencyIsoCode: 'USD' };
    // Sent with no currency into an org of several: either could be it.
    expect(
      await recordsHeldByKey(
        holding(usd, { ...usd, Id: '01uEUR', CurrencyIsoCode: 'EUR' }),
        'PricebookEntry',
        [sent],
        MULTI,
      ),
    ).toEqual([undefined]);
    expect(await recordsHeldByKey(holding(usd), 'PricebookEntry', [sent], MULTI)).toEqual([
      '01uUSD',
    ]);

    const one = holding({ Id: '01uONE', Pricebook2Id: BOOK, Product2Id: WIDGET });
    expect(
      await recordsHeldByKey(
        one,
        'PricebookEntry',
        [{ ...sent, CurrencyIsoCode: 'USD' }],
        new Set(),
      ),
    ).toEqual(['01uONE']);
    expect(one.mock.calls[0][0]).toMatch(/^SELECT Id, Product2Id FROM /);
    // With no describe, the fields sent say which the target takes.
    const undescribed = holding(usd);
    await recordsHeldByKey(undescribed, 'PricebookEntry', [{ ...sent, CurrencyIsoCode: 'USD' }]);
    expect(undescribed.mock.calls[0][0]).toMatch(/^SELECT Id, Product2Id, CurrencyIsoCode FROM /);
  });

  it('is asked for two hundred products at a time, and not at all of a row with no product', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);
    const rows = Array.from({ length: 201 }, (_, i) => ({
      Pricebook2Id: BOOK,
      Product2Id: `01t${String(i).padStart(12, '0')}AAA`,
    }));

    await recordsHeldByKey(query, 'PricebookEntry', rows, new Set());
    expect(query).toHaveBeenCalledTimes(2);

    query.mockClear();
    expect(
      await recordsHeldByKey(query, 'PricebookEntry', [{ Pricebook2Id: BOOK }], new Set()),
    ).toEqual([undefined]);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('the objects a key finds a record of', () => {
  it('are the prices, and those with a natural key, asked by it as before', async () => {
    expect(['PricebookEntry', 'ProductSellingModel', 'Account'].map(isHeldByAKey)).toEqual([
      true,
      true,
      false,
    ]);
    const query = vi.fn<SoqlQuery>(async () => [{ Id: '0jPEXISTING' }]);
    const once = { SellingModelType: 'OneTime', PricingTerm: null, PricingTermUnit: null };

    expect(await recordsHeldByKey(query, 'ProductSellingModel', [once])).toEqual(['0jPEXISTING']);
    expect(query).toHaveBeenCalledWith(
      "SELECT Id FROM ProductSellingModel WHERE SellingModelType = 'OneTime' AND PricingTerm = null AND PricingTermUnit = null LIMIT 2",
    );
    expect(await recordsHeldByKey(query, 'Account', [{ Name: 'Acme' }])).toEqual([undefined]);
  });
});

describe('tellsItsCurrency', () => {
  it('knows the currency a price goes in by its own, or where the target has none', () => {
    const one = new Set([...MULTI].filter((name) => name !== 'CurrencyIsoCode'));

    expect(tellsItsCurrency({ CurrencyIsoCode: 'EUR' }, MULTI)).toBe(true);
    expect(tellsItsCurrency({}, one)).toBe(true);
    // The org gives it one of its own.
    expect(tellsItsCurrency({}, MULTI)).toBe(false);
    expect(tellsItsCurrency({ CurrencyIsoCode: '' }, MULTI)).toBe(false);
    // Its describe not read, nothing says the target has a single one.
    expect(tellsItsCurrency({}, undefined)).toBe(false);
  });
});
