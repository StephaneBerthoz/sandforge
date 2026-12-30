import { describe, expect, it, vi } from 'vitest';
import type { CloneObjectResult } from '@sandforge/shared';
import { orgCurrenciesOf, type RunCurrencies } from '../../core/common/recordCurrencies.js';
import { ClonePrices, linkPricesLeftOut, meetsAPricebook, previewedPrices } from './clonePrices.js';

type Row = Record<string, unknown>;

const STANDARD = '01sS00000000001AAA';
const RETAIL = '01sS00000000002AAA';
const THEIRS = '01sT00000000001AAA';
const LAMP = '01tS00000000001AAA';

const CURRENCIES: RunCurrencies = {
  source: orgCurrenciesOf([
    { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
    { IsoCode: 'GBP', ConversionRate: 0.79, IsActive: true },
  ])!,
  target: orgCurrenciesOf([
    { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
  ])!,
};

const book = (id: string) => vi.fn(async (): Promise<Row[]> => [{ Id: id }]);
const clonePrices = () => {
  const [source, target] = [book(STANDARD), book(THEIRS)];
  return { source, target, prices: new ClonePrices(source, target, async () => CURRENCIES) };
};

const price = (Id: string, Pricebook2Id: string, CurrencyIsoCode: string): Row => ({
  Id,
  Pricebook2Id,
  Product2Id: LAMP,
  CurrencyIsoCode,
});

const resultOf = (said: Partial<CloneObjectResult> = {}): CloneObjectResult => ({
  objectApiName: 'PricebookEntry',
  sourceCount: 0,
  insertedCount: 0,
  failedCount: 0,
  idMappings: [],
  errors: [],
  ...said,
});

/** A target that holds the lamp's standard price at 77, or refuses to say. */
const holding = (refused?: string) =>
  vi.fn(async (soql: string): Promise<Row[]> => {
    if (soql.includes('IsStandard = true')) return [{ Id: THEIRS }];
    if (refused !== undefined) throw new Error(refused);
    return [{ Id: 'held', Pricebook2Id: THEIRS, Product2Id: LAMP, UnitPrice: 77 }];
  });
const following = (): Row[] => [
  { Pricebook2Id: RETAIL, Product2Id: LAMP, UnitPrice: 10, UseStandardPrice: true },
  { Pricebook2Id: RETAIL, Product2Id: LAMP, UnitPrice: 11 },
];
const NAMES = new Set(['Pricebook2Id', 'Product2Id', 'UnitPrice', 'UseStandardPrice']);

describe('ClonePrices, a price that uses the standard one', () => {
  it('goes at the amount the target holds that one at, and is counted once written', async () => {
    const target = holding();
    const prices = new ClonePrices(book(STANDARD), target, async () => undefined);
    const rows = following();
    const refused = { success: false, errors: ['no'] };

    await prices.wroteWith('PricebookEntry', rows, NAMES, async () => ({
      outcomes: [refused, { success: true, id: '01uT00000000002AAA', errors: [] }],
    }));
    expect(prices.saidOf('PricebookEntry')).toEqual({});
    await prices.wroteWith('PricebookEntry', rows, NAMES, async () => ({
      outcomes: rows.map((_, n) => ({ success: true, id: `01uT0000000001${n}AAA`, errors: [] })),
    }));

    expect(rows.map((row) => row['UnitPrice'])).toEqual([77, 11]);
    expect(prices.saidOf('OrderItem')).toEqual({});
  });

  it('is refused with why the target would not say its own, no other row with it', async () => {
    const target = holding('INSUFFICIENT_ACCESS');
    const prices = new ClonePrices(book(STANDARD), target, async () => undefined);
    const rows = following();

    const { outcomes } = await prices.wroteWith('PricebookEntry', rows, NAMES, async () => ({
      outcomes: rows.map(() => ({ success: false, errors: ['field integrity exception'] })),
    }));

    expect(rows[0]['UnitPrice']).toBe(10);
    expect(outcomes[0].errors).toEqual([
      expect.stringMatching(/^field integrity exception .*INSUFFICIENT_ACCESS/),
    ]);
    expect(outcomes[1].errors).toEqual(['field integrity exception']);
  });

  it('asks nothing of rows that follow none', async () => {
    const target = holding();
    const prices = new ClonePrices(book(STANDARD), target, async () => undefined);

    await prices.wroteWith('PricebookEntry', [following()[1]], NAMES, async () => ({
      outcomes: [{ success: true, id: '01uT00000000001AAA', errors: [] }],
    }));

    expect(target).not.toHaveBeenCalled();
  });
});

describe('ClonePrices', () => {
  it('points the rows that name the source’s standard price book at the target’s, asking each org once', async () => {
    const { source, target, prices } = clonePrices();
    const read = [{ Pricebook2Id: STANDARD }, { Pricebook2Id: RETAIL }];
    const rows = read.map((row) => ({ ...row }));

    await prices.matchStandardBook('Opportunity', rows, read);
    await prices.matchStandardBook('Order', [{}], [{ Pricebook2Id: STANDARD }]);

    expect(rows).toEqual([{ Pricebook2Id: THEIRS }, { Pricebook2Id: RETAIL }]);
    expect(source).toHaveBeenCalledOnce();
    expect(target).toHaveBeenCalledOnce();
  });

  it('asks nothing for rows that name no price book', async () => {
    const { source, prices } = clonePrices();

    await prices.matchStandardBook('Account', [{}], [{ Id: '001000000000001AAA' }]);

    expect(source).not.toHaveBeenCalled();
  });

  it('links the standard price book when the clone reads it, and no other', async () => {
    const { prices } = clonePrices();

    expect(await prices.standardBookAmong([{ Id: RETAIL }, { Id: STANDARD }])).toEqual(
      new Map([[STANDARD, THEIRS]]),
    );
    expect(await prices.standardBookAmong([{ Id: RETAIL }])).toEqual(new Map());
  });

  it('puts the standard prices first and leaves out one the source’s own price stands for', async () => {
    const { prices } = clonePrices();
    const read = [
      price('retail-gbp', RETAIL, 'GBP'),
      price('retail-usd', RETAIL, 'USD'),
      price('standard-usd', STANDARD, 'USD'),
    ];

    const settled = await prices.settle('PricebookEntry', [{}, {}, {}], read);

    expect(settled?.order).toEqual([2, 1]);
    expect(settled?.standardFirst).toBe(1);
    expect([...(settled?.settled.standsFor ?? [])]).toEqual([['retail-gbp', 'retail-usd']]);
  });

  it('leaves out the price stood for though no org said its standard price book', async () => {
    const unread = vi.fn(async (): Promise<Row[]> => {
      throw new Error('INVALID_TYPE');
    });
    const prices = new ClonePrices(unread, unread, async () => CURRENCIES);

    const settled = await prices.settle(
      'PricebookEntry',
      [{}, {}],
      [price('retail-gbp', RETAIL, 'GBP'), price('retail-usd', RETAIL, 'USD')],
    );

    expect(settled).toMatchObject({ order: [1], standardFirst: 0 });
  });

  it('settles the prices alone', async () => {
    const { prices } = clonePrices();
    expect(await prices.settle('Product2', [{}], [{ Id: LAMP }])).toBeUndefined();
    expect(await prices.settle('PricebookEntry', [], [])).toBeUndefined();
  });
});

describe('linkPricesLeftOut', () => {
  const settledOf = async () => {
    const settled = await clonePrices().prices.settle(
      'PricebookEntry',
      [{}, {}],
      [price('gbp', RETAIL, 'GBP'), price('usd', RETAIL, 'USD')],
    );
    if (!settled) throw new Error('nothing settled');
    return settled;
  };

  it('links the price to the copy of the one it stands for, for the lines that name it', async () => {
    const result = resultOf({ insertedCount: 1 });
    const written = new Map([['usd', '01uT00000000001AAA']]);

    linkPricesLeftOut(result, await settledOf(), written);

    expect(written.get('gbp')).toBe('01uT00000000001AAA');
    expect(result).toMatchObject({
      linkedCount: 1,
      failedCount: 0,
      idMappings: [{ sourceId: 'gbp', targetId: '01uT00000000001AAA' }],
      pricesSettled: [{ from: 'GBP', to: 'USD', how: 'replaced', prices: 1 }],
    });
  });

  it('counts it failed with the one it stands for, which the target refused, and no longer replaced', async () => {
    const result = resultOf({
      failedCount: 1,
      errors: [{ sourceId: 'usd', message: 'STANDARD_PRICE_NOT_DEFINED' }],
    });

    linkPricesLeftOut(result, await settledOf(), new Map());

    expect(result.failedCount).toBe(2);
    expect(result.errors[1]).toEqual({
      sourceId: 'gbp',
      message: expect.stringContaining('which this run did not write') as string,
    });
    expect(result).not.toHaveProperty('pricesSettled');
  });

  it('says no failure of a price the clone was stopped before', async () => {
    const result = resultOf();

    linkPricesLeftOut(result, await settledOf(), new Map());

    expect(result).toMatchObject({ failedCount: 0, errors: [] });
  });
});

describe('previewedPrices', () => {
  it('says converted only the prices no other stands for', async () => {
    const { prices } = clonePrices();
    const read = [
      price('gbp', RETAIL, 'GBP'),
      price('usd', RETAIL, 'USD'),
      { ...price('alone', RETAIL, 'GBP'), Product2Id: 'other' },
    ];
    const counted = {
      objectApiName: 'PricebookEntry',
      from: 'GBP',
      to: 'USD',
      chosenBy: 'corporate' as const,
      rows: 2,
      fields: ['UnitPrice'],
    };

    const said = previewedPrices(
      [counted],
      await prices.settle(
        'PricebookEntry',
        read.map(() => ({})),
        read,
      ),
    );

    expect(said.currenciesReplaced).toEqual([{ ...counted, rows: 1 }]);
    expect(said.pricesSettled).toEqual([
      expect.objectContaining({ how: 'replaced', prices: 1 }),
      expect.objectContaining({ how: 'converted', prices: 1 }),
    ]);
    expect(previewedPrices([counted], undefined)).toEqual({});
  });
});

describe('meetsAPricebook', () => {
  it('tells the objects whose write reads the standard price books', () => {
    const naming = { fields: [{ name: 'Pricebook2Id' }] };
    expect(meetsAPricebook('Pricebook2', { fields: [] })).toBe(true);
    expect(meetsAPricebook('Opportunity', naming)).toBe(true);
    expect(meetsAPricebook('Account', { fields: [{ name: 'Name' }] })).toBe(false);
  });
});
