import { describe, expect, it } from 'vitest';

import { PricesOfTheRun } from '../../../core/common/orderLineListPrices.js';
import { IdRemapper } from '../IdRemapper.js';
import type { CleanedRecord } from './RecordCleaner.js';
import { listPricesNote, noteOrderPrices } from './orderLinePrices.js';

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
