import { describe, expect, it } from 'vitest';
import { isPricedByCurrency, linesPricedApart } from './syncLineCurrencies.js';

const line = (opportunity: string, price?: string) => ({
  OpportunityId: opportunity,
  ...(price !== undefined ? { PricebookEntryId: price } : {}),
});
const CURRENCIES: Record<string, string> = {
  dealInEuros: 'EUR',
  dealInDollars: 'USD',
  priceInDollars: 'USD',
  priceInPounds: 'GBP',
};
const currencyOf = (id: unknown): string | undefined =>
  typeof id === 'string' ? CURRENCIES[id] : undefined;

describe('linesPricedApart', () => {
  it('says the lines priced apart, one line of text per pair of currencies', () => {
    const said = linesPricedApart(
      'OpportunityLineItem',
      [
        line('dealInEuros', 'priceInDollars'),
        line('dealInEuros', 'priceInDollars'),
        line('dealInDollars', 'priceInPounds'),
        line('dealInDollars', 'priceInDollars'),
      ],
      currencyOf,
    );

    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(
      /^2 OpportunityLineItem records: their prices go in USD and their opportunities in EUR/,
    );
    expect(said[1]).toMatch(
      /^1 OpportunityLineItem record: its price goes in GBP and its opportunity in USD/,
    );
  });

  it('says nothing of a line without a price, or whose price or opportunity the run does not write', () => {
    expect(
      linesPricedApart(
        'OpportunityLineItem',
        [
          line('dealInEuros'),
          line('dealInEuros', 'anotherRunsPrice'),
          line('anotherRunsDeal', 'priceInDollars'),
          undefined,
        ],
        currencyOf,
      ),
    ).toEqual([]);
  });

  it('says nothing of another object', () => {
    expect(
      linesPricedApart('OrderItem', [line('dealInEuros', 'priceInDollars')], currencyOf),
    ).toEqual([]);
  });
});

describe('isPricedByCurrency', () => {
  it('holds the lines against their opportunities and their prices alone', () => {
    expect(['Opportunity', 'PricebookEntry', 'Account'].map(isPricedByCurrency)).toEqual([
      true,
      true,
      false,
    ]);
  });
});
