import { describe, expect, it, vi } from 'vitest';

import { FollowingPricesTarget } from '../../test/followingPrices.js';
import { RestorePrices } from './restorePrices.js';

type Row = Record<string, unknown>;

const PARTNERS = '01s000000000999AAA';
const FIELDS = [
  'Id',
  'Pricebook2Id',
  'Product2Id',
  'CurrencyIsoCode',
  'UnitPrice',
  'UseStandardPrice',
  'IsActive',
].map((name) => ({ name }));

/** An org that holds the standard price of a product at 77, one that uses it and one that does not. */
function restoring(query?: (soql: string) => Promise<Row[]>) {
  const org = new FollowingPricesTarget();
  const [standard] = org.held.PricebookEntry;
  const follower = { ...standard, Pricebook2Id: PARTNERS, UseStandardPrice: true };
  org.held.PricebookEntry = [
    { ...follower, Id: '01u000000000801AAA' },
    { ...standard, Id: '01u000000000802AAA' },
    { ...follower, Id: '01u000000000803AAA', UseStandardPrice: false, UnitPrice: 60 },
  ];
  const [uses, theStandard, own] = org.held.PricebookEntry.map(({ Id }) => String(Id));
  const leave = vi.fn();
  const log = vi.fn();
  const asked = vi.fn(query ?? (async (soql: string): Promise<Row[]> => org.query(soql)));
  const prices = new RestorePrices({
    query: asked,
    describe: async () => ({ fields: FIELDS }),
    values: { leave },
    log,
  });
  return { prices, leave, log, asked, uses, theStandard, own };
}

/** Batches read again each time they are gone through, as those of a backup. */
const batchesOf = (...batches: Row[][]): AsyncIterable<Row[]> => ({
  async *[Symbol.asyncIterator]() {
    yield* batches;
  },
});

async function idsOf(batches: AsyncIterable<Row[]>): Promise<unknown[][]> {
  const ids: unknown[][] = [];
  for await (const batch of batches) ids.push(batch.map(({ Id }) => Id));
  return ids;
}

describe('the prices of a backup put back', () => {
  it('go back after those they take the amount of, whatever batch each is in', async () => {
    const { prices, uses, theStandard, own, asked } = restoring();
    const row = (Id: string): Row => ({ Id, UnitPrice: 10, UseStandardPrice: Id === uses });

    const order = await idsOf(
      prices.inTurn('PricebookEntry', batchesOf([row(uses), row(own)], [row(theStandard)])),
    );

    expect(order).toEqual([[own], [theStandard], [uses]]);
    expect(asked).not.toHaveBeenCalled();
  });

  it('are told by the org of a backup that holds the amount alone, as a Sync run’s may', async () => {
    const { prices, uses, theStandard, own } = restoring();
    const row = (Id: string): Row => ({ Id, UnitPrice: 10 });

    const order = await idsOf(
      prices.inTurn('PricebookEntry', batchesOf([row(uses), row(own), row(theStandard)])),
    );

    expect(order).toEqual([[own, theStandard], [uses]]);
  });

  it('leave in their batches those of which none uses the standard price, and any other object', async () => {
    const { prices, uses, own } = restoring();
    const batches = batchesOf(
      [{ Id: own, UseStandardPrice: false }],
      [{ Id: uses, IsActive: true }],
    );

    expect(await idsOf(prices.inTurn('PricebookEntry', batches))).toEqual([[own], [uses]]);
    expect(prices.inTurn('Product2', batches)).toBe(batches);
  });

  it('take the amount the org holds the standard price at, and are named where it is not the backup’s', async () => {
    const { prices, uses, own, leave, log } = restoring();
    const rows: Row[] = [
      { Id: uses, UnitPrice: 10, UseStandardPrice: true },
      { Id: uses, UnitPrice: 77, UseStandardPrice: true },
      { Id: own, UnitPrice: 10, UseStandardPrice: false },
    ];

    expect(await prices.settle('PricebookEntry', rows)).toBe(1);

    expect(rows.map((row) => row['UnitPrice'])).toEqual([77, 77, 10]);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledWith(
      'PricebookEntry',
      rows[0],
      ['UnitPrice'],
      'standardPrice',
      expect.stringContaining('UseStandardPrice'),
    );
    expect(log).not.toHaveBeenCalled();
  });

  it('go at the amount of the backup where the org would not say, which the log tells', async () => {
    const { prices, uses, leave, log } = restoring(async () => {
      throw new Error('INSUFFICIENT_ACCESS');
    });
    const rows: Row[] = [{ Id: uses, UnitPrice: 10, UseStandardPrice: true }];

    expect(await prices.settle('PricebookEntry', rows)).toBe(0);

    expect(rows).toEqual([{ Id: uses, UnitPrice: 10, UseStandardPrice: true }]);
    expect(leave).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[WARN\] .*INSUFFICIENT_ACCESS$/));
  });
});
