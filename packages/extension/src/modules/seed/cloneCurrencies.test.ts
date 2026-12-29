import { describe, expect, it, vi } from 'vitest';
import {
  CURRENCY_SETTINGS_SOQL,
  CURRENCY_TYPES_SOQL,
  DATED_RATES_SOQL,
} from '../../core/common/recordCurrencies.js';
import {
  CloneCurrencies,
  currencyReadFor,
  currencyReadsOf,
  holdsACurrency,
  type CloneCurrencyObject,
  type CurrencyDescribed,
} from './cloneCurrencies.js';

type Row = Record<string, unknown>;

const type = (IsoCode: string, ConversionRate: number, said: Row = {}): Row => ({
  IsoCode,
  ConversionRate,
  IsActive: true,
  IsCorporate: IsoCode === 'USD',
  ...said,
});

/** An org's reads: its currencies, and its dated rates when it applies them. */
function orgOf(types: Row[] | undefined, dated: Row[] = []) {
  const asked: string[] = [];
  return {
    asked,
    query: async (soql: string): Promise<Row[]> => {
      asked.push(soql);
      if (soql === CURRENCY_TYPES_SOQL) {
        if (!types) throw new Error("sObject type 'CurrencyType' is not supported.");
        return types;
      }
      return soql === DATED_RATES_SOQL ? dated : [];
    },
    settings: async (soql: string): Promise<Row[]> => {
      asked.push(soql);
      expect(soql).toBe(CURRENCY_SETTINGS_SOQL);
      return [{ Metadata: { enableCurrencyEffectiveDates: dated.length > 0 } }];
    },
  };
}

const source = (dated?: Row[]) =>
  orgOf([type('USD', 1), type('EUR', 0.92), type('GBP', 0.79)], dated);
const target = () => orgOf([type('USD', 1), type('EUR', 0.9)]);

const described = (
  ...fields: Array<[name: string, type: string, more?: Row]>
): CurrencyDescribed => ({
  fields: fields.map(([name, kind, more]) => ({ name, type: kind, createable: true, ...more })),
});

const DEALS = described(
  ['CurrencyIsoCode', 'picklist'],
  ['Amount', 'currency', { scale: 2 }],
  ['ExpectedRevenue', 'currency', { scale: 2, createable: false }],
);
const LINES = described(
  ['CurrencyIsoCode', 'picklist', { createable: false }],
  ['OpportunityId', 'reference', { referenceTo: ['Opportunity'] }],
  ['UnitPrice', 'currency', { scale: 2 }],
  ['TotalPrice', 'currency', { scale: 2 }],
);

describe('CloneCurrencies.convert', () => {
  it('puts a row in the target’s corporate currency and its amounts into it, and leaves one the target holds', async () => {
    const currencies = new CloneCurrencies(source(), target());
    const read = [
      { Id: '006000000000001AAA', CurrencyIsoCode: 'GBP', Amount: 5000.55 },
      { Id: '006000000000002AAA', CurrencyIsoCode: 'EUR', Amount: 100 },
    ];
    const rows = read.map(({ CurrencyIsoCode, Amount }) => ({ CurrencyIsoCode, Amount }));

    await currencies.convert('Opportunity', DEALS, rows, read);

    expect(rows).toEqual([
      { CurrencyIsoCode: 'USD', Amount: 6329.81 },
      { CurrencyIsoCode: 'EUR', Amount: 100 },
    ]);
    expect(currencies.replacedOf('Opportunity')).toEqual([
      expect.objectContaining({ from: 'GBP', to: 'USD', rows: 1, fields: ['Amount'] }),
    ]);
  });

  it('converts a row whose currency is its parent’s as its parent was, and leaves one whose parent kept its own', async () => {
    const currencies = new CloneCurrencies(source(), target());
    const deal = { Id: '006000000000001AAA', CurrencyIsoCode: 'GBP', Amount: 79 };
    const read = [
      { Id: '00k000000000001AAA', OpportunityId: deal.Id, CurrencyIsoCode: 'GBP', UnitPrice: 79 },
      { Id: '00k000000000002AAA', OpportunityId: 'other', CurrencyIsoCode: 'EUR', UnitPrice: 50 },
    ];
    const rows = read.map(({ UnitPrice }) => ({ UnitPrice }));

    await currencies.convert('Opportunity', DEALS, [{ ...deal }], [deal]);
    await currencies.convert('OpportunityLineItem', LINES, rows, read);

    expect(rows).toEqual([{ UnitPrice: 100 }, { UnitPrice: 50 }]);
    expect(currencies.replacedOf('OpportunityLineItem')).toEqual([
      expect.objectContaining({ chosenBy: 'parent', rows: 1, fields: ['UnitPrice'] }),
    ]);
  });

  it('converts an opportunity at the rates of its close date where the source applies dated ones', async () => {
    const dated = [
      {
        IsoCode: 'GBP',
        ConversionRate: 0.5,
        StartDate: '2026-01-01',
        NextStartDate: '2026-07-01',
      },
    ];
    const currencies = new CloneCurrencies(source(dated), target());
    const deal = { Id: '1', CurrencyIsoCode: 'GBP', Amount: 100, CloseDate: '2026-03-31' };
    const row: Row = { CurrencyIsoCode: 'GBP', Amount: 100 };

    await currencies.convert('Opportunity', DEALS, [row], [deal]);

    expect(row).toEqual({ CurrencyIsoCode: 'USD', Amount: 200 });
    expect(currencies.replacedOf('Opportunity')[0]).toMatchObject({ datedBy: 'CloseDate' });
  });

  it('says none of the rows it is told not to count', async () => {
    const currencies = new CloneCurrencies(source(), target());
    const row: Row = { CurrencyIsoCode: 'GBP' };

    await currencies.convert('Opportunity', DEALS, [row], [{ ...row }], false);

    expect(row).toEqual({ CurrencyIsoCode: 'USD' });
    expect(currencies.replacedOf('Opportunity')).toEqual([]);
  });

  it('asks each org once, and neither for rows with no currency', async () => {
    const [from, to] = [source(), target()];
    const currencies = new CloneCurrencies(from, to);

    await currencies.convert('Contact', described(['LastName', 'string']), [{}], [{}]);
    await currencies.convert('Opportunity', DEALS, [{ Amount: 1 }], [{ Amount: 1 }]);
    expect([...from.asked, ...to.asked]).toEqual([]);

    const row = { CurrencyIsoCode: 'GBP' };
    await currencies.convert('Opportunity', DEALS, [{ ...row }], [row]);
    await currencies.convert('Opportunity', DEALS, [{ ...row }], [row]);
    expect(from.asked).toEqual([CURRENCY_TYPES_SOQL, CURRENCY_SETTINGS_SOQL]);
    expect(to.asked).toEqual([CURRENCY_TYPES_SOQL, CURRENCY_SETTINGS_SOQL]);
    expect(currencies.replacedOf('Opportunity')[0]).toMatchObject({ rows: 2 });
  });

  it('leaves the rows as read when an org will not say its currencies', async () => {
    const currencies = new CloneCurrencies(source(), orgOf(undefined));
    const row = { CurrencyIsoCode: 'GBP', Amount: 79 };

    await currencies.convert('Opportunity', DEALS, [row], [{ ...row }]);

    expect(row).toEqual({ CurrencyIsoCode: 'GBP', Amount: 79 });
  });
});

describe('CloneCurrencies.previewed', () => {
  const object = (
    objectApiName: string,
    describe: CurrencyDescribed,
    counts: Record<string, number> | Error,
  ): CloneCurrencyObject & { count: ReturnType<typeof vi.fn> } => ({
    objectApiName,
    source: describe,
    target: describe,
    count: vi.fn(async () => {
      if (counts instanceof Error) throw counts;
      return new Map(Object.entries(counts));
    }),
  });

  it('says of each object the rows it will write in another currency, those that follow their parent among them', async () => {
    const previewed = await new CloneCurrencies(source(), target()).previewed([
      object('Opportunity', DEALS, { GBP: 3, EUR: 2 }),
      object('OpportunityLineItem', LINES, { GBP: 7, EUR: 1 }),
    ]);

    expect(previewed.get('Opportunity')).toEqual({
      replaced: [
        {
          objectApiName: 'Opportunity',
          from: 'GBP',
          to: 'USD',
          chosenBy: 'corporate',
          rows: 3,
          // Not the amount the org computes.
          fields: ['Amount'],
        },
      ],
    });
    // One of the two prices a line takes one of.
    expect(previewed.get('OpportunityLineItem')).toEqual({
      replaced: [expect.objectContaining({ chosenBy: 'parent', rows: 7, fields: ['UnitPrice'] })],
    });
  });

  it('says nothing of a line whose record the clone does not write: the target refuses it anyway', async () => {
    const previewed = await new CloneCurrencies(source(), target()).previewed([
      object('OpportunityLineItem', LINES, { GBP: 7 }),
    ]);

    expect(previewed.size).toBe(0);
  });

  it('counts nothing when the target holds every currency of the source active', async () => {
    const deals = object('Opportunity', DEALS, { GBP: 3 });

    expect((await new CloneCurrencies(target(), source()).previewed([deals])).size).toBe(0);
    expect(deals.count).not.toHaveBeenCalled();
  });

  it('asks nothing of two orgs when no object has a currency in both', async () => {
    const [from, to] = [source(), target()];
    const contacts = {
      ...object('Contact', described(['CurrencyIsoCode', 'picklist']), { GBP: 1 }),
      target: described(['LastName', 'string']),
    };

    expect((await new CloneCurrencies(from, to).previewed([contacts])).size).toBe(0);
    expect([...from.asked, ...to.asked]).toEqual([]);
  });

  it('gives the org’s words for an object it would not count', async () => {
    const previewed = await new CloneCurrencies(source(), target()).previewed([
      object('Opportunity', DEALS, new Error('QUERY_TIMEOUT: too long')),
    ]);

    expect(previewed.get('Opportunity')).toEqual({ unread: 'QUERY_TIMEOUT: too long' });
  });
});

describe('what the clone reads for the currencies', () => {
  it('reads the currency of a row nobody gives one, and not twice that of another', () => {
    expect(currencyReadFor(LINES)).toEqual(['CurrencyIsoCode']);
    expect(currencyReadFor(DEALS)).toEqual([]);
    expect(currencyReadFor(described(['LastName', 'string']))).toEqual([]);
  });

  it('tells an object of an org of several currencies', () => {
    expect(holdsACurrency(LINES)).toBe(true);
    expect(holdsACurrency(described(['Amount', 'currency']))).toBe(false);
    expect(holdsACurrency(undefined)).toBe(false);
  });

  it('asks an org’s settings of its Tooling API, when its connection has one', async () => {
    const answers = (name: string) => ({ query: vi.fn(async () => ({ records: [{ name }] })) });

    const reads = currencyReadsOf({ ...answers('data'), tooling: answers('tooling') });
    expect(await reads.query('SELECT Id FROM Account')).toEqual([{ name: 'data' }]);
    expect(await reads.settings?.('SELECT Id FROM CurrencySettings')).toEqual([
      { name: 'tooling' },
    ]);
    expect(currencyReadsOf(answers('data'))).not.toHaveProperty('settings');
  });
});
