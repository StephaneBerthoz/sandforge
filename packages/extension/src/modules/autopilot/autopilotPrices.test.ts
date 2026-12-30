import { describe, expect, it } from 'vitest';
import { pricesPlanLines } from './autopilotPrices.js';

describe('pricesPlanLines', () => {
  it('says which prices the run links and does not write, and that the plan and its bound count them', () => {
    expect(pricesPlanLines([{ objectApiName: 'PricebookEntry', rows: 3 }])).toEqual([
      '  PricebookEntry: a price of a product the target already prices in the same price book is ' +
        'linked to that one, which keeps its amount, and is not written. The records to write ' +
        'above count it all the same, and so does --max-total: the run meets it as it writes. One ' +
        'that uses the standard price (UseStandardPrice) goes in at the amount the target holds it ' +
        'at, not the one read, as Salesforce requires: the run says how many.',
    ]);
  });

  it('says nothing of a plan that copies no price', () => {
    expect(pricesPlanLines([{ objectApiName: 'Product2', rows: 3 }])).toEqual([]);
    expect(pricesPlanLines([{ objectApiName: 'PricebookEntry', rows: 0 }])).toEqual([]);
  });
});
