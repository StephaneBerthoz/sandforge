import { describe, expect, it } from 'vitest';
import { PricesOfTheRun } from '../../../core/common/orderLineListPrices.js';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import type { FieldInfo, ForgeProgressEvent } from '../ForgeExecutor.js';
import { SimulatedPrices } from './simulatedPrices.js';

/*
 * Two products of a clone's simulation, their prices in the target's standard
 * price book: the target holds the first product under its unique code, and
 * prices it.
 */

const BOOK = '01sT00000000001AAA';
const HELD_PRODUCT = '01tT00000000001AAA';
const PRODUCTS = ['01t000000000001AAA', '01t000000000002AAA'];
const SIMULATED = ['01tSIM000000001AAA', '01tSIM000000002AAA'];

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
  ...more,
});
const PRODUCT_FIELDS = [
  field('Name'),
  field('Code__c', { type: 'string', unique: true }),
  field('Number__c', { type: 'double', scale: 0, externalId: true }),
];
const PRICE_FIELDS = [
  field('Pricebook2Id', { type: 'reference', isReference: true }),
  field('Product2Id', { type: 'reference', isReference: true }),
  field('UnitPrice', { type: 'currency', nillable: false }),
  field('Ref__c', { type: 'string', externalId: true }),
];

const HELD: Record<string, FakeRow[]> = {
  Product2: [{ Id: HELD_PRODUCT, Code__c: 'C-1', Number__c: 1 }],
  PricebookEntry: [
    {
      Id: '01uT00000000001AAA',
      Pricebook2Id: BOOK,
      Product2Id: HELD_PRODUCT,
      UnitPrice: 77,
      Ref__c: 'P-1',
    },
  ],
};

const product = { objectApiName: 'Product2' };
const price = { objectApiName: 'PricebookEntry' };

const PRICES = {
  records: SIMULATED.map((id, n): Record<string, unknown> => ({
    Pricebook2Id: BOOK,
    Product2Id: id,
    UnitPrice: 10,
    Ref__c: `P-${n + 1}`,
  })),
  cleaned: PRODUCTS.map((id, n) => ({
    source: { Id: `01u00000000000${n + 1}AAA`, Product2Id: id, Pricebook2Id: '01s000000000001AAA' },
  })),
};
const NONE = { linkedByTheirValue: new Map<Record<string, unknown>, string>() };

/** The simulation of the two products, each under what `by` says, and what it was told. */
function simulation(
  by: { linked?: string; upsertKey?: string },
  answer: (soql: string) => FakeRow[] = (soql) => selectRows(HELD, soql),
) {
  const asked: string[] = [];
  const said: string[] = [];
  const written = new PricesOfTheRun();
  const prices = new SimulatedPrices(
    async (soql) => {
      asked.push(soql);
      return answer(soql);
    },
    new Set(SIMULATED),
    written,
  );
  const records = [1, 2].map((n) => ({ Name: `Product ${n}`, Code__c: `C-${n}`, Number__c: n }));
  prices.note(
    product,
    PRODUCTS.map((id) => ({ source: { Id: id } })),
    records,
    {
      linkedByTheirValue: new Map(by.linked === undefined ? [] : [[records[0], by.linked]]),
      ...(by.upsertKey === undefined ? {} : { upsertKey: by.upsertKey }),
      fields: PRODUCT_FIELDS,
    },
  );
  const onProgress = (event: ForgeProgressEvent): void => void said.push(event.message);
  return { prices, written, asked, said, onProgress };
}

describe('SimulatedPrices', () => {
  it.each([
    ['linked by a value the target keeps unique', { linked: 'Code__c' }],
    ['upserted by a text key', { upsertKey: 'Code__c' }],
    ['upserted by a number', { upsertKey: 'Number__c' }],
  ])('links the price of a product %s, not that of one the run creates', async (_name, by) => {
    const { prices, said, onProgress } = simulation(by);

    const linked = await prices.linked(
      price,
      PRICES,
      { ...NONE, fields: PRICE_FIELDS },
      onProgress,
    );

    expect([...(linked ?? [])]).toEqual([[0, 'held']]);
    expect(said).toEqual([
      '[dry-run] PricebookEntry: 1 fewer would be inserted, linked to the price the target holds ' +
        'of the same product in the same price book, which keeps its amount',
    ]);
  });

  it('asks nothing of the prices of products the run creates, of another object, of a real run', async () => {
    const { prices, asked, onProgress } = simulation({});
    const rows = { ...NONE, fields: PRICE_FIELDS };

    expect([...((await prices.linked(price, PRICES, rows, onProgress)) ?? [])]).toEqual([]);
    expect(await prices.linked(product, PRICES, rows, onProgress)).toBeUndefined();
    expect(await prices.linked(price, PRICES, null, onProgress)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it('leaves to the update a price the target holds under the key it is upserted by', async () => {
    const { prices, onProgress, said } = simulation({ linked: 'Code__c' });
    const rows = { ...NONE, upsertKey: 'Ref__c', fields: PRICE_FIELDS };
    prices.note(price, PRICES.cleaned, PRICES.records, rows);

    expect([...((await prices.linked(price, PRICES, rows, onProgress)) ?? [])]).toEqual([]);
    expect(said).toEqual([]);
  });

  it('leaves out of them a price refused for a field left empty, or linked by its own value', async () => {
    const { prices, onProgress } = simulation({ linked: 'Code__c' });
    const unpriced = { ...PRICES.records[0], UnitPrice: null };
    const rows = { ...NONE, fields: PRICE_FIELDS };

    const empty = { records: [unpriced], cleaned: [PRICES.cleaned[0]] };
    expect([...((await prices.linked(price, empty, rows, onProgress)) ?? [])]).toEqual([]);
    const linkedByTheirValue = new Map([[PRICES.records[0], 'Ref__c']]);
    expect([
      ...((await prices.linked(price, PRICES, { ...rows, linkedByTheirValue }, onProgress)) ?? []),
    ]).toEqual([]);
  });

  it('gives a price that uses the standard one the amount of the target’s, or of the one it counts', async () => {
    // Both in a book of the run's own; the first product is the target's, at 77.
    const { prices, written, onProgress } = simulation({ linked: 'Code__c' }, (soql) =>
      soql.includes('IsStandard') ? [{ Id: BOOK }] : selectRows(HELD, soql),
    );
    const custom = SIMULATED.map((Product2Id): Record<string, unknown> => ({
      Pricebook2Id: 'the run’s own',
      Product2Id,
      UnitPrice: 5,
      UseStandardPrice: true,
    }));
    const rows = { ...NONE, fields: PRICE_FIELDS };
    const standard = PRICES.records.map((row) => ({ ...row }));

    await prices.linked(price, { ...PRICES, records: standard }, rows, onProgress);
    await prices.linked(price, { ...PRICES, records: custom }, rows, onProgress);
    custom.forEach((row, n) => written.noteWritten('PricebookEntry', `01u-${n}`, row));

    expect(custom.map((row) => row['UnitPrice'])).toEqual([77, 10]);
    expect(written.saidOf('PricebookEntry')).toEqual({ pricesAtStandard: 2 });
  });

  it.each(['Product2', 'PricebookEntry'])(
    'says a target that would not let its %s be read, and links none',
    async (object) => {
      const { prices, said, onProgress } = simulation({ linked: 'Code__c' }, (soql) => {
        if (soql.includes(` FROM ${object} `)) throw new Error('QUERY_TIMEOUT');
        return selectRows(HELD, soql);
      });

      const rows = { ...NONE, fields: PRICE_FIELDS };
      expect(await prices.linked(price, PRICES, rows, onProgress)).toBeUndefined();
      expect(said).toEqual([
        '[dry-run] PricebookEntry: the prices the target holds already could not be read ' +
          '(QUERY_TIMEOUT), so one of them is counted among the records to insert, where the run ' +
          'links it',
      ]);
    },
  );
});
