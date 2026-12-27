import { describe, expect, it, vi } from 'vitest';
import { withCurrenciesRead, type CurrenciesOfARun } from './currencyRequests.js';

const RUN: CurrenciesOfARun = {
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  config: { fieldExclusions: {}, fieldMappings: {} },
};

const NAME = { name: 'Name', createable: true };
const CURRENCY = { name: 'CurrencyIsoCode', createable: true };

/** A describe answering the fields of both orgs, and the objects asked of each. */
function describes(target: Record<string, Array<{ name: string; createable: boolean }>>) {
  return vi.fn(async (orgId: string, objectApiName: string) =>
    orgId === 'src' ? [NAME, CURRENCY] : (target[objectApiName] ?? [NAME, CURRENCY]),
  );
}

const row = (code?: string) => ({ Name: 'Acme', ...(code ? { CurrencyIsoCode: code } : {}) });

describe('withCurrenciesRead', () => {
  it('marks the first object whose rows carry a currency the target takes, and asks no describe past it', async () => {
    const describe = describes({});

    const told = await withCurrenciesRead(
      [
        { objectApiName: 'Product2', rows: [row()] },
        { objectApiName: 'Account', rows: [row(), row('EUR')] },
        { objectApiName: 'Opportunity', rows: [row('EUR')] },
      ],
      RUN,
      describe,
    );

    expect(told.map((o) => [o.objectApiName, o.currencies])).toEqual([
      ['Product2', undefined],
      ['Account', true],
      ['Opportunity', undefined],
    ]);
    expect(describe.mock.calls).toEqual([['tgt', 'Account']]);
  });

  it('tells it of an object counted from the source’s describe, and of none that holds no row', async () => {
    const counted = [
      { objectApiName: 'Lead', rows: [], counted: { rows: 0 } },
      { objectApiName: 'Account', rows: [], counted: { rows: 12_000 } },
    ];

    const told = await withCurrenciesRead(counted, RUN, describes({}));
    expect(told.map((o) => o.currencies)).toEqual([undefined, true]);

    // A source of one currency has no such field.
    const oneCurrency = vi.fn(async () => [NAME]);
    expect(await withCurrenciesRead(counted, RUN, oneCurrency)).toEqual(counted);
    expect(oneCurrency.mock.calls).toEqual([['src', 'Account']]);
  });

  it('marks none into a target of one currency, nor one whose currency the target gives', async () => {
    const objects = [
      { objectApiName: 'Account', rows: [row('EUR')] },
      { objectApiName: 'OrderItem', rows: [row('EUR')] },
    ];
    const describe = describes({
      Account: [NAME],
      OrderItem: [NAME, { ...CURRENCY, createable: false }],
    });

    expect(await withCurrenciesRead(objects, RUN, describe)).toEqual(objects);
  });

  it('marks none the run writes no currency of: a quote, which takes its opportunity’s, the field excluded or renamed', async () => {
    const describe = describes({});
    const objects = ['Quote', 'Account', 'Opportunity'].map((objectApiName) => ({
      objectApiName,
      rows: [row('EUR')],
    }));

    const told = await withCurrenciesRead(
      objects,
      {
        ...RUN,
        config: {
          fieldExclusions: { Account: ['CurrencyIsoCode'] },
          fieldMappings: { Opportunity: { CurrencyIsoCode: 'Currency__c' } },
        },
      },
      describe,
    );

    expect(told).toEqual(objects);
    expect(describe).not.toHaveBeenCalled();
  });

  it('marks none once the run has read them, nor an object whose describe the org refuses', async () => {
    const objects = [{ objectApiName: 'Account', rows: [row('EUR')] }];
    const describe = describes({});

    const read = { ...RUN, currencies: Promise.resolve(undefined) };
    expect(await withCurrenciesRead(objects, read, describe)).toBe(objects);
    expect(describe).not.toHaveBeenCalled();

    const refused = vi.fn(async () => Promise.reject(new Error('INVALID_SESSION_ID')));
    expect(await withCurrenciesRead(objects, RUN, refused)).toEqual(objects);
  });
});
