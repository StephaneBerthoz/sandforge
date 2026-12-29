import { describe, expect, it } from 'vitest';
import { linkDuplicatesHeld } from './duplicatesHeld.js';
import type { PerObjectLoadResult } from './loadTypes.js';

const BOOK = '01s000000000001AAA';
const [WIDGET, GADGET] = ['01t000000000001AAA', '01t000000000002AAA'];
const [HELD_PRICE, OWN_PRICE] = ['01u000000000001AAA', '01u000000000002AAA'];
const REFUSED = 'DUPLICATE_VALUE: This price definition already exists in this price book';

/** A load whose first price is in, and whose two others the target refused as duplicates. */
function load() {
  const result: PerObjectLoadResult = {
    objectApiName: 'PricebookEntry',
    fromFiles: 3,
    inserted: 1,
    reused: 0,
    skippedDuplicates: ['PricebookEntry-2', 'PricebookEntry-3'].map((referenceId) => ({
      objectApiName: 'PricebookEntry',
      referenceId,
      errors: [REFUSED],
    })),
    failed: [],
  };
  const price = (Product2Id: string) => ({ Pricebook2Id: BOOK, Product2Id });
  return {
    result,
    sent: new Map([
      ['PricebookEntry-1', price(GADGET)],
      ['PricebookEntry-2', price(WIDGET)],
      ['PricebookEntry-3', price(GADGET)],
    ]),
    mapping: new Map([['PricebookEntry-1', OWN_PRICE]]),
    reused: new Set<string>(),
    created: ['PricebookEntry-1'],
  };
}

describe('the duplicates of a load the target names no record of', () => {
  it('are linked to the prices it holds, counted reused, but to one this load created', async () => {
    const at = load();

    await linkDuplicatesHeld({
      ...at,
      query: async () => [
        { Id: HELD_PRICE, Product2Id: WIDGET },
        { Id: OWN_PRICE, Product2Id: GADGET },
      ],
    });

    expect(at.mapping.get('PricebookEntry-2')).toBe(HELD_PRICE);
    expect([...at.reused]).toEqual(['PricebookEntry-2']);
    expect(at.result).toMatchObject({ inserted: 1, reused: 1 });
    // Linked to a second key, the load's own price would read as one it found.
    expect(at.result.skippedDuplicates.map((s) => s.referenceId)).toEqual(['PricebookEntry-3']);
    expect(at.mapping.has('PricebookEntry-3')).toBe(false);
  });

  it('stay skipped when the target cannot be asked', async () => {
    const at = load();

    await linkDuplicatesHeld({
      ...at,
      query: async () => {
        throw new Error('INSUFFICIENT_ACCESS: no read of PricebookEntry');
      },
    });

    expect(at.result.skippedDuplicates).toHaveLength(2);
    expect(at.reused.size).toBe(0);
  });
});
