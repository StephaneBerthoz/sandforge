import { describe, expect, it, vi } from 'vitest';
import { CURRENCY_TYPES_SOQL } from '../../core/common/recordCurrencies.js';
import { currenciesPreviewed, type CloneCurrencyPreviewInput } from './cloneCurrencyPreview.js';

type Row = Record<string, unknown>;

const RETAIL = '01sS00000000002AAA';
const PARTNER = '012S00000000001AAA';

const orgOf = (...active: string[]) => ({
  query: async (soql: string): Promise<Row[]> =>
    soql === CURRENCY_TYPES_SOQL
      ? active.map((IsoCode) => ({
          IsoCode,
          ConversionRate: IsoCode === 'USD' ? 1 : 0.79,
          IsActive: true,
          IsCorporate: IsoCode === 'USD',
        }))
      : [],
});

const described = (...names: string[]) => ({
  fields: names.map((name) => ({
    name,
    type: name === 'Amount' || name === 'UnitPrice' ? 'currency' : 'string',
    createable: true,
  })),
});

const inputOf = (
  objects: CloneCurrencyPreviewInput['objects'],
  describes: Record<string, ReturnType<typeof described> & { recordTypeInfos?: unknown }>,
  said: Partial<CloneCurrencyPreviewInput> = {},
) => ({
  orgs: { source: orgOf('USD', 'GBP'), target: orgOf('USD') },
  objects,
  describes: {
    source: new Map(Object.entries(describes)),
    target: new Map(Object.entries(describes)),
  },
  countByCurrency: vi.fn(async () => new Map([['GBP', 2]])),
  columnsOf: vi.fn(async (): Promise<Row[]> => []),
  log: vi.fn(),
  ...said,
});

describe('currenciesPreviewed', () => {
  it('counts the objects the clone writes rows of, and says those in another currency', async () => {
    const input = inputOf(
      [
        { objectApiName: 'Opportunity', recordCount: 2 },
        { objectApiName: 'Account', recordCount: 0 },
      ],
      {
        Opportunity: described('CurrencyIsoCode', 'Amount'),
        Account: described('CurrencyIsoCode'),
      },
    );

    const said = await currenciesPreviewed(input);

    expect([...said.keys()]).toEqual(['Opportunity']);
    expect(said.get('Opportunity')?.currenciesReplaced).toEqual([
      expect.objectContaining({ from: 'GBP', to: 'USD', rows: 2, fields: ['Amount'] }),
    ]);
    // None is held back: the records are not asked their type.
    expect(input.countByCurrency).toHaveBeenCalledExactlyOnceWith('Opportunity', undefined);
  });

  it('leaves out of the count the records of a type the run holds back', async () => {
    const infos = (...names: string[]) =>
      names.map((developerName) => ({
        recordTypeId: PARTNER,
        developerName,
        name: developerName,
        available: true,
        active: true,
        master: false,
      }));
    const fields = described('CurrencyIsoCode', 'RecordTypeId');
    const input = inputOf(
      [{ objectApiName: 'Case', recordCount: 2, heldBack: { records: 1, why: ['…'] } }],
      {},
    );
    input.describes = {
      source: new Map([['Case', { ...fields, recordTypeInfos: infos('Partner') }]]),
      target: new Map([
        [
          'Case',
          {
            ...fields,
            recordTypeInfos: infos('Other').map((type) => ({
              ...type,
              recordTypeId: '012T00000000009AAA',
            })),
          },
        ],
      ]),
    };

    await currenciesPreviewed(input);

    const heldBack = vi.mocked(input.countByCurrency).mock.calls[0]?.[1] ?? (() => undefined);
    expect(heldBack(PARTNER)).toBe(true);
    expect(heldBack('012T00000000009AAA')).toBe(false);
  });

  it('reads the prices in such a currency, for those the source’s own price stands for', async () => {
    const price = (Id: string, CurrencyIsoCode: string, Product2Id = 'lamp'): Row => ({
      Id,
      Pricebook2Id: RETAIL,
      Product2Id,
      CurrencyIsoCode,
    });
    const input = inputOf(
      [{ objectApiName: 'PricebookEntry', recordCount: 3 }],
      {
        PricebookEntry: described('Pricebook2Id', 'Product2Id', 'UnitPrice', 'CurrencyIsoCode'),
      },
      {
        columnsOf: vi.fn(async () => [
          price('1', 'GBP'),
          price('2', 'USD'),
          price('3', 'GBP', 'bulb'),
        ]),
      },
    );

    const said = (await currenciesPreviewed(input)).get('PricebookEntry');

    // The selling model is asked of an org that has the field alone.
    expect(input.columnsOf).toHaveBeenCalledExactlyOnceWith('PricebookEntry', [
      'Id',
      'Pricebook2Id',
      'Product2Id',
      'CurrencyIsoCode',
    ]);
    expect(said?.currenciesReplaced).toEqual([expect.objectContaining({ from: 'GBP', rows: 1 })]);
    expect(said?.pricesSettled).toHaveLength(2);
  });

  it('says what the source would not count or read, and logs it', async () => {
    const refuses = async (): Promise<never> => {
      throw new Error('QUERY_TIMEOUT');
    };
    const objects = [{ objectApiName: 'PricebookEntry', recordCount: 3 }];
    const describes = { PricebookEntry: described('Product2Id', 'CurrencyIsoCode') };

    for (const said of [{ countByCurrency: refuses }, { columnsOf: refuses }]) {
      const input = inputOf(objects, describes, said);
      expect((await currenciesPreviewed(input)).get('PricebookEntry')).toEqual({
        currenciesUnread: 'QUERY_TIMEOUT',
      });
      expect(input.log).toHaveBeenCalledExactlyOnceWith(
        'PricebookEntry: its records could not be counted per currency: QUERY_TIMEOUT',
      );
    }
  });
});
