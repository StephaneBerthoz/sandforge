import { describe, expect, it, vi } from 'vitest';
import {
  keepOnePricePerProduct,
  pricesStoodForNote,
  pricesStoodForOf,
} from './oneCurrencyPrices.js';
import type { FrozenDataset } from './types.js';
import type { TargetObjectDescribe } from './loadTypes.js';

type Row = { referenceId: string; fields: Record<string, unknown> };

const describing = (...names: string[]): TargetObjectDescribe => ({
  name: 'PricebookEntry',
  fields: names.map((name) => ({
    name,
    type: 'string',
    createable: true,
    nillable: true,
    defaultedOnCreate: false,
  })),
});

const price = (referenceId: string, over: Record<string, unknown> = {}): Row => ({
  referenceId,
  fields: { Pricebook2Id: 'Pricebook2-000001', Product2Id: 'Product2-000001', ...over },
});

/** A dataset of the prices, each in its currency, and of a quote line per price. */
function given(prices: Row[], currencies: string[]): FrozenDataset {
  return {
    datasetVersion: '1.0.0',
    objects: [
      {
        objectApiName: 'PricebookEntry',
        records: prices.map(({ referenceId, fields }, i) => ({
          referenceId,
          fields: { ...fields, CurrencyIsoCode: currencies[i] },
        })),
      },
      {
        objectApiName: 'QuoteLineItem',
        records: prices.map(({ referenceId }, i) => ({
          referenceId: `QuoteLineItem-00000${i + 1}`,
          fields: { PricebookEntryId: referenceId },
        })),
      },
    ],
    recordTypes: {},
    personContactSidecar: [],
  };
}

/** A target whose describe of the prices names `fields`, of one currency, `code`. */
function target(fields: string[], code?: string) {
  return {
    describe: vi.fn(async () => describing(...fields)),
    currency: vi.fn(async () => code),
  };
}

const linesOf = (dataset: FrozenDataset): unknown[] =>
  dataset.objects[1].records.map((row) => row.fields.PricebookEntryId);
const pricesOf = (dataset: FrozenDataset): string[] =>
  dataset.objects[0].records.map((row) => row.referenceId);

describe('keepOnePricePerProduct', () => {
  it('points what names a price left out at the one kept, and leaves the dataset it was given as it is', async () => {
    const dataset = given([price('P-1'), price('P-2')], ['EUR', 'USD']);

    const kept = await keepOnePricePerProduct(dataset, target([], 'USD'), 'org-2');

    expect(pricesOf(kept.dataset)).toEqual(['P-2']);
    expect(linesOf(kept.dataset)).toEqual(['P-2', 'P-2']);
    expect(kept.stoodFor).toEqual({ count: 1, from: ['EUR'], to: ['USD'], naming: 1 });
    expect(linesOf(dataset)).toEqual(['P-1', 'P-2']);
  });

  it('keeps a live price in another currency over a retired one in the target’s, and says what its amount is written as', async () => {
    const dataset = given(
      [price('P-1', { IsActive: false }), price('P-2', { IsActive: true })],
      ['USD', 'EUR'],
    );

    const kept = await keepOnePricePerProduct(dataset, target([], 'USD'), 'org-2');

    expect(pricesOf(kept.dataset)).toEqual(['P-2']);
    expect(pricesStoodForOf(kept.stoodFor).pricesStoodFor).toEqual([
      expect.objectContaining({ leftOutIn: ['USD'], keptIn: ['EUR'], writtenAs: 'USD' }),
    ]);
  });

  it('keeps a price per selling model where the target has them, one where it does not', async () => {
    const dataset = given(
      [
        price('P-1', { ProductSellingModelId: 'M-1' }),
        price('P-2', { ProductSellingModelId: 'M-2' }),
      ],
      ['EUR', 'EUR'],
    );
    const withModels = target(['ProductSellingModelId'], 'EUR');

    expect(await keepOnePricePerProduct(dataset, withModels, 'org-2')).toEqual({ dataset });
    expect(withModels.currency).not.toHaveBeenCalled();
    const without = await keepOnePricePerProduct(dataset, target([], 'EUR'), 'org-2');
    expect(linesOf(without.dataset)).toEqual(['P-1', 'P-1']);
    // Of one currency, the two differ by their model alone: none is named as
    // left out for itself.
    expect(without.stoodFor).toMatchObject({ from: [], to: ['EUR'] });
    expect(pricesStoodForOf(without.stoodFor).pricesStoodFor?.[0].note).toContain('— one kept');
  });

  it('asks the target nothing when no two prices share a book and a product', async () => {
    const org = target([], 'USD');
    const dataset = given(
      [price('P-1', { Product2Id: '' }), price('P-2', { Product2Id: '' }), price('P-3')],
      ['EUR', 'USD', 'USD'],
    );

    expect(await keepOnePricePerProduct(dataset, org, 'org-2')).toEqual({ dataset });
    expect(org.describe).not.toHaveBeenCalled();
  });

  it('keeps every price of a target that does not describe them', async () => {
    const dataset = given([price('P-1'), price('P-2')], ['EUR', 'USD']);
    const org = { describe: vi.fn(async () => Promise.reject(new Error('NOT_FOUND'))) };

    expect(await keepOnePricePerProduct(dataset, org, 'org-2')).toEqual({ dataset });
  });
});

describe('pricesStoodForNote', () => {
  it('names no currency the dataset does not carry, and no record when none names a price left out', () => {
    expect(pricesStoodForNote({ count: 1, from: [], to: [], naming: 0 })).toBe(
      '1 not sent: the target has one currency, and a price book of it takes one price per ' +
        'product — one kept',
    );
  });
});
