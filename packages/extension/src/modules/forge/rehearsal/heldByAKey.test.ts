import { describe, expect, it, vi } from 'vitest';

import type { RowVerdict } from './compositeCalls.js';
import { foundByTheirKey, leaveTheListPriceOfLinkedPrices } from './heldByAKey.js';
import type { RehearsedRow } from './RehearsalWriter.js';
import type { LinkedTo } from './rehearsalSample.js';

const PRODUCT = '01tDg0000000001AAA';
const BOOK = '01sDg0000000001AAA';
const PRICE = '01uDg0000000001AAA';
const MODEL = '0jPDg0000000001AAA';

const UNNAMED: RowVerdict = {
  passed: false,
  errors: [
    {
      statusCode: 'DUPLICATE_VALUE',
      message: 'This price definition already exists in this price book',
      fields: [],
    },
  ],
  heldUnnamed: true,
};

/** Rows of a run in the order it creates them, each under the placeholder `row-<seq>`. */
function rowsOf(...made: Array<[objectApiName: string, fields: Record<string, unknown>]>) {
  const rows: RehearsedRow[] = made.map(([objectApiName, fields], seq) => ({
    seq,
    objectApiName,
    fields,
    placeholderId: `row-${seq}`,
  }));
  return {
    rows,
    rowOfSeq: (seq: number) => rows[seq],
    rowNamed: (value: unknown) => rows.find(({ placeholderId }) => placeholderId === value),
  };
}

const linksOf = (verdicts: ReadonlyMap<number, RowVerdict>): Array<string | undefined> =>
  [...verdicts.values()].map((verdict) => (verdict.passed ? 'passed' : verdict.linkedTo));

describe('foundByTheirKey', () => {
  it('links a price to the one the target holds of the product its own was linked to', async () => {
    const run = rowsOf(
      ['Product2', { Name: 'Held' }],
      ['PricebookEntry', { Product2Id: 'row-0', Pricebook2Id: BOOK, UnitPrice: 12 }],
    );
    const query = vi.fn(async (_soql: string) => [{ Id: PRICE, Product2Id: PRODUCT }]);

    const settled = await foundByTheirKey(new Map([[1, UNNAMED]]), {
      ...run,
      linked: new Map<number, LinkedTo>([[0, { id: PRODUCT }]]),
      query,
    });

    expect(linksOf(settled)).toEqual([PRICE]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('links a selling model to the one of the same terms', async () => {
    const terms = { SellingModelType: 'TermDefined', PricingTerm: 1, PricingTermUnit: 'Months' };
    const query = vi.fn(async (_soql: string) => [{ Id: MODEL }]);

    const settled = await foundByTheirKey(new Map([[0, UNNAMED]]), {
      ...rowsOf(['ProductSellingModel', terms]),
      linked: new Map(),
      query,
    });

    expect(linksOf(settled)).toEqual([MODEL]);
  });

  it('links the second of two prices of one product in one book to the first, asking the target nothing', async () => {
    const price = { Product2Id: 'row-0', Pricebook2Id: BOOK };
    const query = vi.fn(async (_soql: string) => []);

    const settled = await foundByTheirKey(
      new Map<number, RowVerdict>([
        [0, { passed: true }],
        [1, { passed: true }],
        [2, UNNAMED],
      ]),
      {
        ...rowsOf(
          ['Product2', { Name: 'New' }],
          ['PricebookEntry', { ...price, UnitPrice: 12 }],
          ['PricebookEntry', { ...price, UnitPrice: 10 }],
        ),
        linked: new Map(),
        query,
      },
    );

    expect(linksOf(settled)).toEqual(['passed', 'passed', 'row-1']);
    expect(query).not.toHaveBeenCalled();
  });

  it('asks for the selling model and the currency the target has fields for, and no other', async () => {
    const query = vi.fn(async (_soql: string) => [
      { Id: PRICE, Product2Id: PRODUCT, CurrencyIsoCode: 'EUR' },
    ]);

    await foundByTheirKey(new Map([[0, UNNAMED]]), {
      ...rowsOf(['PricebookEntry', { Product2Id: PRODUCT, Pricebook2Id: BOOK }]),
      linked: new Map(),
      query,
      targetFields: async () => [{ name: 'Id' }, { name: 'CurrencyIsoCode' }],
    });

    expect(query.mock.calls[0]?.[0]).toContain('SELECT Id, Product2Id, CurrencyIsoCode FROM');
  });

  it('leaves refused a row whose key finds none, one of another object, and all when the target does not say', async () => {
    const run = rowsOf(
      ['PricebookEntry', { Product2Id: PRODUCT, Pricebook2Id: BOOK }],
      ['Account', { Name: 'Double' }],
    );
    const verdicts = new Map([
      [0, UNNAMED],
      [1, UNNAMED],
    ]);
    for (const query of [
      async () => [],
      async () => {
        throw new Error('INVALID_FIELD');
      },
    ]) {
      const settled = await foundByTheirKey(verdicts, { ...run, linked: new Map(), query });
      expect(linksOf(settled)).toEqual([undefined, undefined]);
    }
  });
});

describe('leaveTheListPriceOfLinkedPrices', () => {
  it('takes it out under a price the target holds, or one the run writes at another amount', () => {
    const line = (price: string) => ({ PricebookEntryId: price, ListPrice: 12 });
    const { rows, rowOfSeq } = rowsOf(
      ['PricebookEntry', { UnitPrice: 12 }],
      ['PricebookEntry', { UnitPrice: 10 }],
      ['OrderItem', line('held')],
      ['OrderItem', line('double of 0')],
      ['OrderItem', line('double of 1')],
      ['OrderItem', line('its own')],
      ['QuoteLineItem', line('held')],
    );
    const links: Record<string, LinkedTo> = {
      held: { id: PRICE },
      'double of 0': { seq: 0 },
      'double of 1': { seq: 1 },
    };

    leaveTheListPriceOfLinkedPrices(rows, (price) => links[String(price)], rowOfSeq);

    expect(rows.slice(2).map(({ fields }) => fields['ListPrice'])).toEqual([
      undefined,
      12,
      undefined,
      12,
      12,
    ]);
  });
});
