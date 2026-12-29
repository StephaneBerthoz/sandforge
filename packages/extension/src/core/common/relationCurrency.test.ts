import { describe, expect, it, vi } from 'vitest';
import { relationsGiven, type DirectRelation } from './directRelations.js';
import { currencyOfNewRelations, madeWithIt } from './relationCurrency.js';

const USER = '005000000000001AAA';
const FIELDS = ['CurrencyIsoCode', 'IsActive', 'Roles'];

/** A target of several currencies, whose user writes in dollars. */
const target = () => ({
  runningUser: vi.fn(async () => USER as string | undefined),
  query: vi.fn(async (soql: string): Promise<Array<Record<string, unknown>>> => {
    expect(soql).toBe(`SELECT DefaultCurrencyIsoCode FROM User WHERE Id = '${USER}'`);
    return [{ DefaultCurrencyIsoCode: 'USD' }];
  }),
});

describe('the currency the platform makes a relation in', () => {
  it('is that of the user who writes the contact', async () => {
    expect(await currencyOfNewRelations({ fields: FIELDS, ...target() })).toBe('USD');
  });

  it('is not asked where no relation carries one', async () => {
    const org = target();

    expect(await currencyOfNewRelations({ fields: ['Roles'], ...org })).toBeUndefined();
    expect([org.runningUser, org.query].map((ask) => ask.mock.calls)).toEqual([[], []]);
  });

  it('is not known where the target says neither who writes nor in which', async () => {
    const org = target();
    const asked = (more: object) => currencyOfNewRelations({ fields: FIELDS, ...org, ...more });

    expect(await asked({ runningUser: undefined })).toBeUndefined();
    expect(await asked({ runningUser: async () => undefined })).toBeUndefined();
    expect(await asked({ query: async () => [] })).toBeUndefined();
    expect(
      await asked({
        query: async () => {
          throw new Error("INVALID_FIELD: No such column 'DefaultCurrencyIsoCode'");
        },
      }),
    ).toBeUndefined();
  });
});

describe('what a simulation says an update gives a relation not made yet', () => {
  const rows = [
    { CurrencyIsoCode: 'USD', IsActive: true, Roles: null },
    { CurrencyIsoCode: 'USD', IsActive: false, Roles: null },
    { CurrencyIsoCode: 'EUR', IsActive: true, Roles: null },
  ].map((payload, at) => ({ at, payload }));
  const given = (more: Partial<DirectRelation>) =>
    relationsGiven(
      rows,
      new Map(rows.map(({ at }) => [at, { ofItsContact: true, ...more }])),
      FIELDS,
    ).updates;

  it('leaves out the currency it is made in, and names one that differs', () => {
    expect(given({ currency: 'USD' })).toEqual([{ IsActive: false }, { CurrencyIsoCode: 'EUR' }]);
  });

  it('names none where the one it is made in is not known: it holds one', () => {
    expect(given({})).toEqual([{ IsActive: false }]);
    expect(madeWithIt('CurrencyIsoCode', 'EUR', undefined)).toBe(true);
    expect(madeWithIt('Roles', 'Evaluator', undefined)).toBe(false);
  });
});
