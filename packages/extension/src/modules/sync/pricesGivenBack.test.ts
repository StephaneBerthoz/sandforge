import { describe, expect, it, vi } from 'vitest';
import { FollowingPricesTarget } from '../../test/followingPrices.js';
import { PricesGivenBack, type PricesOrg } from './pricesGivenBack.js';

type Update = Record<string, unknown> & { Id: string };

const PARTNERS = '01s000000000999AAA';
const FIELDS = ['Id', 'Pricebook2Id', 'Product2Id', 'CurrencyIsoCode', 'UnitPrice'];

/** An org that prices a product at 44 euros and 48 dollars, and holds a price that uses each. */
function org(fields = [...FIELDS, 'UseStandardPrice']) {
  const target = new FollowingPricesTarget();
  const twice = target.held.Product2.find(({ Name }) => Name === 'TWICE')?.Id;
  const standard = target.held.PricebookEntry.filter(({ Product2Id }) => Product2Id === twice);
  const following = standard.map((price, at) => ({
    ...price,
    Id: `01u00000000080${at}AAA`,
    Pricebook2Id: PARTNERS,
    UseStandardPrice: true,
  }));
  target.held.PricebookEntry.push(...following);
  const describe = vi.fn(async () => ({
    name: 'PricebookEntry',
    label: 'Price Book Entry',
    fields: fields.map((name) => ({ name, label: name, type: 'string' })),
  }));
  const asked = {
    query: async (soql: string) => ({ records: target.query(soql) }),
    describe,
  } as unknown as PricesOrg;
  const id = (price: Record<string, unknown>): string => String(price.Id);
  return { target, asked, standard: standard.map(id), following: following.map(id) };
}

const amount = (Id: string, UnitPrice: number, more: object = {}): Update => ({
  Id,
  UnitPrice,
  ...more,
});

describe('PricesGivenBack', () => {
  it('sends the prices held to a standard one in calls of their own, after the others', async () => {
    const { asked, standard, following } = org();
    const updates = [
      amount(following[0], 1),
      amount(standard[0], 2),
      { Id: following[1], IsActive: true },
      amount(standard[1], 3),
      amount('01u000000000999AAA', 4, { UseStandardPrice: true }),
    ];

    const calls = await new PricesGivenBack(asked, true).calls('PricebookEntry', updates, 2);

    // One given back no amount is taken by the org whatever the standard one's is.
    expect(calls.map((call) => call.map(({ Id }) => Id))).toEqual([
      [standard[0], following[1]],
      [standard[1]],
      [following[0], '01u000000000999AAA'],
    ]);
  });

  it('cuts any other object in calls, and asks the org nothing of it', async () => {
    const { target, asked } = org();
    const updates = [1, 2, 3].map((n) => ({ Id: `001000000000${n}`, UnitPrice: n }));
    const prices = new PricesGivenBack(asked, true);

    expect(await prices.calls('Asset', updates, 2)).toEqual([updates.slice(0, 2), [updates[2]]]);
    expect(await prices.settled('Asset', updates)).toEqual(
      updates.map((record) => ({ record, leftOut: [] })),
    );
    expect(target.asked).toEqual([]);
  });

  it('leaves out the amount the org would refuse, told by the standard price of its currency', async () => {
    const { asked, following } = org();
    const updates = [
      amount(following[0], 44, { IsActive: true }),
      amount(following[1], 44, { IsActive: true }),
      amount(following[1], 10, { UseStandardPrice: true, IsActive: true }),
    ];

    const given = await new PricesGivenBack(asked, true).settled('PricebookEntry', updates);

    const why = expect.stringContaining('UseStandardPrice') as string;
    expect(given).toEqual([
      { record: updates[0], leftOut: [] },
      { record: { Id: following[1], IsActive: true }, leftOut: [{ fields: ['UnitPrice'], why }] },
      {
        record: { Id: following[1], IsActive: true },
        leftOut: [{ fields: ['UnitPrice', 'UseStandardPrice'], why }],
      },
    ]);
  });

  it('asks the standard prices of fifty products at most together, a page holding those of each currency', async () => {
    const { target, asked, following } = org();
    const updates = Array.from({ length: 120 }, () => amount(following[0], 44));

    await new PricesGivenBack(asked, true).settled('PricebookEntry', updates);

    // The record of each price, then the standard prices, for each fifty; the book once.
    expect(target.asked).toHaveLength(7);
  });

  it('leaves every amount for the org to say where it is told a part of them, or the org does not answer', async () => {
    const { asked, following } = org();
    const updates = [amount(following[0], 10)];
    const whole = [{ record: updates[0], leftOut: [] }];

    expect(await new PricesGivenBack(asked, false).settled('PricebookEntry', updates)).toEqual(
      whole,
    );
    const closed: PricesOrg = {
      query: async () => {
        throw new Error('INSUFFICIENT_ACCESS');
      },
    };
    const silent = new PricesGivenBack(closed, true);
    expect(await silent.settled('PricebookEntry', updates)).toEqual(whole);
    expect(await silent.calls('PricebookEntry', updates, 200)).toEqual([updates]);
  });
});
