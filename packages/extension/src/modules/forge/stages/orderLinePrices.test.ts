import { describe, expect, it } from 'vitest';

import { PricesOfTheRun } from '../../../core/common/orderLineListPrices.js';
import { StandardAmounts } from '../../../core/common/standardPriceAmounts.js';
import { IdRemapper } from '../IdRemapper.js';
import type { CleanedRecord } from './RecordCleaner.js';
import {
  listPricesNote,
  noteOrderPrices,
  orderPricesSaid,
  takeStandardAmounts,
} from './orderLinePrices.js';

const cleanedOf = (sourceId: string): CleanedRecord =>
  ({ source: { Id: sourceId }, cleaned: {} }) as unknown as CleanedRecord;

const PRICE = '01u000000000001AAA';
const COPY = '01u000000000901AAA';
const LINE = '802000000000001AAA';

/** The ledger once the price, at 10, is written or linked, and a line listed at 10 sent on it. */
function ledger(price: 'written' | 'linked', line: 'created' | 'found' | 'refused' = 'created') {
  const prices = new PricesOfTheRun();
  const remapper = new IdRemapper();
  if (price === 'written') remapper.add(PRICE, COPY, 'PricebookEntry');
  else remapper.addExisting(PRICE, COPY, 'PricebookEntry');
  noteOrderPrices(
    prices,
    'PricebookEntry',
    [{ records: [{ UnitPrice: 10 }], cleaned: [cleanedOf(PRICE)] }],
    remapper,
  );
  const payload: Record<string, unknown> = { PricebookEntryId: COPY, ListPrice: 10 };
  prices.leaveListPrice('OrderItem', payload);
  if (line === 'created') remapper.add(LINE, '802000000000901AAA', 'OrderItem');
  if (line === 'found') remapper.addExisting(LINE, '802000000000901AAA', 'OrderItem');
  noteOrderPrices(
    prices,
    'OrderItem',
    [{ records: [payload], cleaned: [cleanedOf(LINE)] }],
    remapper,
  );
  return { payload, note: listPricesNote(prices, 'OrderItem') };
}

describe('the list price of an order line a clone writes', () => {
  it('is kept on a price the run wrote, and nothing is said', () => {
    expect(ledger('written')).toEqual({
      payload: { PricebookEntryId: COPY, ListPrice: 10 },
      note: '',
    });
  });

  it('is left to a price the run linked, and said on the line’s object', () => {
    const { payload, note } = ledger('linked');

    expect(payload).toEqual({ PricebookEntryId: COPY });
    expect(note).toBe(
      ', 1 order product(s) go in without the list price read: each takes the amount of the ' +
        'price it points to in the target org, as Salesforce requires',
    );
  });

  it('counts no line the target refused, or held already', () => {
    expect(ledger('linked', 'refused').note).toBe('');
    expect(ledger('linked', 'found').note).toBe('');
  });
});

describe('the amount of a price of a clone that uses the standard one', () => {
  const [STANDARD, BOOK] = ['01s000000000001AAA', '01s000000000901AAA'];
  const [PRODUCT, THERE] = ['01t000000000001AAA', '01t000000000901AAA'];

  it('is the target’s standard price, of a row an upsert found and sends without its product too', async () => {
    const prices = new PricesOfTheRun();
    const remapper = new IdRemapper();
    remapper.add(PRODUCT, THERE, 'Product2');
    remapper.add(PRICE, COPY, 'PricebookEntry');
    const created = {
      Pricebook2Id: BOOK,
      Product2Id: THERE,
      UnitPrice: 10,
      UseStandardPrice: true,
    };
    const found = { Ref__c: 'P-1', UnitPrice: 10, UseStandardPrice: true };
    const round = {
      records: [created, found] as Record<string, unknown>[],
      cleaned: [PRICE, LINE].map((Id) => ({
        ...cleanedOf(Id),
        source: { Id, Product2Id: PRODUCT, Pricebook2Id: '01s000000000002AAA' },
      })),
    };

    await takeStandardAmounts('PricebookEntry', round, [{ name: 'UnitPrice' }], {
      amounts: new StandardAmounts({
        query: async (soql) =>
          soql.includes('IsStandard') ? [{ Id: STANDARD }] : [{ Product2Id: THERE, UnitPrice: 77 }],
      }),
      prices,
      remapper,
      onProgress: () => undefined,
    });
    noteOrderPrices(prices, 'PricebookEntry', [round], remapper);

    expect(created.UnitPrice).toBe(77);
    expect(found).toEqual({ Ref__c: 'P-1', UnitPrice: 77, UseStandardPrice: true });
    // The one the target took: the other has no copy.
    expect(orderPricesSaid(prices)).toEqual({ pricesAtStandard: 1 });
    expect(listPricesNote(prices, 'PricebookEntry')).toContain(
      ', 1 price(s) that use the standard',
    );
  });
});
