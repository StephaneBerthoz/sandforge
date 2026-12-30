import { describe, expect, it, vi } from 'vitest';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { pricesUpdatedBy } from './pricesUpdated.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

const field = (name: string, type = 'string', more: object = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  filterable: true,
  queryable: true,
  ...more,
});
const TARGET = targetWriteFieldsOf({
  name: 'PricebookEntry',
  fields: [field('Ref__c'), field('Rank__c', 'double', { precision: 18, scale: 0 })],
});
const [ONE, TWO, THREE] = [1, 2, 3].map((n) => `01u00000000000${n}AAA`);

/** A target that answers `rows` to whatever it is asked. */
const target = (rows: Record<string, unknown>[] = []) => vi.fn<SoqlQuery>(async () => rows);
const upsertOn = (externalIdField: string) => ({ operation: 'upsert' as const, externalIdField });

describe('the record each price a write is to update', () => {
  it('is the one of its id, and asks nothing', async () => {
    const query = target();
    const [updated, unnamed] = [{ Id: ONE, UnitPrice: 12 }, { UnitPrice: 9 }];

    const ids = await pricesUpdatedBy(
      { operation: 'update', externalIdField: 'Id' },
      TARGET,
      query,
    )([updated, unnamed]);

    expect([...ids]).toEqual([[updated, ONE]]);
    expect(query).not.toHaveBeenCalled();
  });

  it('is the one that holds its key, whatever its case, each key asked once', async () => {
    const query = target([
      { Id: ONE, Ref__c: 'p-1' },
      { Id: TWO, Ref__c: "O'Hara" },
    ]);
    const prices = [
      { Ref__c: 'P-1', UnitPrice: 12 },
      { Ref__c: 'P-1', UnitPrice: 13 },
      { Ref__c: "O'Hara", UnitPrice: 9 },
      { Ref__c: 'P-9', UnitPrice: 9 },
      { Ref__c: null, UnitPrice: 9 },
    ];

    const ids = await pricesUpdatedBy(upsertOn('Ref__c'), TARGET, query)(prices);

    expect(prices.map((price) => ids.get(price))).toEqual([ONE, ONE, TWO, undefined, undefined]);
    expect(query.mock.calls.map(([soql]) => soql)).toEqual([
      "SELECT Id, Ref__c FROM PricebookEntry WHERE Ref__c IN ('P-1', 'O\\'Hara', 'P-9')",
    ]);
  });

  it('is told of a key that is a number as the target compares it', async () => {
    const query = target([{ Id: THREE, Rank__c: 7 }]);
    const price = { Rank__c: '7.0', UnitPrice: 12 };

    const ids = await pricesUpdatedBy(upsertOn('Rank__c'), TARGET, query)([price]);

    expect(ids.get(price)).toBe(THREE);
  });

  it('is none where two hold the key, which the target refuses', async () => {
    const query = target([
      { Id: ONE, Ref__c: 'P-1' },
      { Id: TWO, Ref__c: 'P-1' },
      { Id: THREE, Ref__c: 'P-1' },
    ]);

    const ids = await pricesUpdatedBy(upsertOn('Ref__c'), TARGET, query)([{ Ref__c: 'P-1' }]);

    expect(ids.size).toBe(0);
  });

  it('is the one a simulation found of a price matched on fields, which the run writes by its id', async () => {
    const query = target();
    const [matched, other] = [{ UnitPrice: 12 }, { UnitPrice: 9 }];

    const ids = await pricesUpdatedBy(
      { operation: 'upsert' },
      TARGET,
      query,
      new Map([[matched, TWO]]),
    )([matched, other]);

    expect([...ids]).toEqual([[matched, TWO]]);
    expect(query).not.toHaveBeenCalled();
  });

  it('is none of a new price, and none by a key the target says no type of', async () => {
    const query = target([{ Id: ONE, Ref__c: 'P-1' }]);
    const price = { Ref__c: 'P-1', UnitPrice: 12 };
    const asked = [
      pricesUpdatedBy({ operation: 'insert' }, TARGET, query),
      pricesUpdatedBy(upsertOn('Other__c'), TARGET, query),
      pricesUpdatedBy(upsertOn('Ref__c'), null, query),
      pricesUpdatedBy(upsertOn('Ref__c'), TARGET, undefined),
    ];

    for (const updated of asked) expect((await updated([price])).size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });
});
