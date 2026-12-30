import { describe, expect, it, vi } from 'vitest';
import type { ConflictStrategy } from '@sandforge/shared';
import { FollowingPricesTarget, type Answer } from '../../test/followingPrices.js';
import { DataSync, type OperationOutcome } from '../sync/DataSync.js';
import { targetWriteFieldsOf } from '../sync/targetWriteFields.js';
import type { ChangeEvent } from './changeEvent.js';
import {
  OwnWriteLedger,
  RealtimeApplier,
  type DescribedField,
  type HeldChange,
  type TargetWrite,
} from './RealtimeApplier.js';

/*
 * The prices a session writes, against an org that holds one that uses the
 * standard price to that amount. An update event carries the fields that
 * changed alone: the new amount, and not that the price uses the standard one.
 */

const COMMIT = Date.parse('2026-09-23T10:00:00.000Z');
const BEFORE = '2026-09-23T09:00:00.000+0000';
const AFTER = '2026-09-23T11:00:00.000+0000';

const field = (name: string, type: string, more: object = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  filterable: true,
  queryable: true,
  ...more,
});
const FIELDS = [
  field('Id', 'id', { createable: false, updateable: false }),
  field('Ref__c', 'string', { externalId: true, idLookup: true, unique: true }),
  field('Pricebook2Id', 'reference', { updateable: false, referenceTo: ['Pricebook2'] }),
  field('Product2Id', 'reference', { updateable: false, referenceTo: ['Product2'] }),
  field('CurrencyIsoCode', 'picklist', { updateable: false }),
  field('UnitPrice', 'currency', { scale: 2 }),
  field('UseStandardPrice', 'boolean'),
  field('LastModifiedDate', 'datetime', { createable: false, updateable: false }),
];

/** The standard price of a product, one of a custom book that uses it, and one that does not. */
function catalog(modified = BEFORE) {
  const target = new FollowingPricesTarget();
  const [standard] = target.held.PricebookEntry;
  const priced = (n: number, Pricebook2Id: string, UseStandardPrice: boolean, UnitPrice = 77) => ({
    ...standard,
    Id: `01u00000000080${n}AAA`,
    Ref__c: `P-${n}`,
    Pricebook2Id,
    UseStandardPrice,
    UnitPrice,
    LastModifiedDate: modified,
  });
  const rows = [
    priced(1, target.standardBook, false),
    priced(2, '01s000000000999AAA', true),
    priced(3, '01s000000000998AAA', false, 60),
  ];
  target.held.PricebookEntry = rows;
  return { target, standard: rows[0], follower: rows[1], own: rows[2] };
}

const answered = (said: Answer): OperationOutcome =>
  'id' in said
    ? { success: true, errors: [], id: said.id }
    : { success: false, errors: [said.refused] };

/** A session of the prices, and the calls its writer sent. */
function session(
  target: FollowingPricesTarget,
  { keyField = 'Id', strategy = 'source_wins' as ConflictStrategy } = {},
) {
  const calls: Array<Record<string, unknown>[]> = [];
  const unused = async (): Promise<OperationOutcome[]> => [];
  const query = async (soql: string) => target.query(soql);
  const updated = (object: string, records: Record<string, unknown>[]): OperationOutcome[] =>
    records.map((record) => answered(target.update(object, record)));
  const dataSync = new DataSync({
    insert: unused,
    delete: unused,
    update: async (object, records) => {
      calls.push(records.map((record) => ({ ...record })));
      return updated(object, records);
    },
    upsert: async (object, key, records) => {
      calls.push(records.map((record) => ({ ...record })));
      return updated(
        object,
        records.map(({ [key]: value, ...fields }) => ({
          ...fields,
          Id: target.held[object].find((row) => row[key] === value)?.['Id'],
        })),
      );
    },
    describeTargetFields: async (name) => targetWriteFieldsOf({ name, fields: FIELDS }),
    refusalReads: { records: query },
  });
  const write = vi.fn<TargetWrite>(async (config, records, _points, leaves) =>
    dataSync.write(config, records, undefined, leaves),
  );
  const applier = new RealtimeApplier(
    {
      objectApiName: 'PricebookEntry',
      keyField,
      keySource: keyField,
      fieldMappings: [],
      addOnFields: [],
      transformRules: [],
      applyDeletes: false,
    },
    {
      // The two orgs hold the prices under the same ids.
      source: { query, describe: async () => ({ fields: FIELDS as DescribedField[] }) },
      target: { query, describe: async () => ({ fields: FIELDS as DescribedField[] }) },
      write,
      conflictStrategy: strategy,
      ownWrites: new OwnWriteLedger(),
    },
  );
  return { applier, write, calls };
}

let replayId = 0;
const repriced = (
  row: Readonly<Record<string, unknown>>,
  values: Record<string, unknown>,
): ChangeEvent => ({
  channel: '/data/PricebookEntryChangeEvent',
  replayId: ++replayId,
  objectApiName: 'PricebookEntry',
  changeType: 'UPDATE',
  recordIds: [String(row['Id'])],
  commitTimestamp: COMMIT,
  commitUser: '005000000000001AAA',
  transactionKey: 'txn',
  changeOrigin: '',
  changedFieldNames: Object.keys(values),
  values,
});

describe('RealtimeApplier — the amount of a price that uses the standard one', () => {
  it.each([
    ['Id', 'source_wins'],
    ['Ref__c', 'source_wins'],
    ['Ref__c', 'target_wins'],
  ] as const)(
    'follows the standard price changed in the same batch, found by %s under %s',
    async (keyField, strategy) => {
      const { target, standard, follower, own } = catalog();
      const { applier, calls, write } = session(target, { keyField, strategy });

      const { results } = await applier.apply([
        repriced(follower, { UnitPrice: 12 }),
        repriced(standard, { UnitPrice: 12 }),
        repriced(own, { UnitPrice: 9 }),
      ]);

      expect(results.map(({ outcome }) => outcome)).toEqual(['applied', 'applied', 'applied']);
      expect(calls.map((records) => records.map((record) => record['UnitPrice']))).toEqual([
        [12, 9],
        [12],
      ]);
      expect(target.held.PricebookEntry.map((row) => row['UnitPrice'])).toEqual([12, 12, 9]);
      // The source's own amount: none was given another.
      const answers = await Promise.all(write.mock.results.map(({ value }) => value));
      expect(answers.some((answer) => 'pricesAtStandard' in answer)).toBe(false);
    },
  );

  it.each([
    ['Id', 'source_wins'],
    ['Ref__c', 'source_wins'],
    ['Ref__c', 'target_wins'],
  ] as const)(
    'is the one the target holds that price at where it alone changed, found by %s under %s',
    async (keyField, strategy) => {
      const { target, follower } = catalog();
      const { applier, calls, write } = session(target, { keyField, strategy });

      const { results } = await applier.apply([repriced(follower, { UnitPrice: 12 })]);

      expect(results.map(({ outcome }) => outcome)).toEqual(['applied']);
      expect(calls.map((records) => records.map((record) => record['UnitPrice']))).toEqual([[77]]);
      const [answer] = await Promise.all(write.mock.results.map(({ value }) => value));
      expect(answer).toMatchObject({ pricesAtStandard: 1 });
    },
  );

  it('is its own where the change stops it from using that one', async () => {
    const { target, follower } = catalog();
    const { applier } = session(target);

    const { results } = await applier.apply([
      repriced(follower, { UnitPrice: 12, UseStandardPrice: false }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(target.followed()).toEqual({});
    expect(target.held.PricebookEntry[1]).toMatchObject({ UnitPrice: 12 });
  });

  it('is that one too of a change held for a decision, once decided', async () => {
    const { target, follower } = catalog(AFTER);
    const { applier } = session(target, { strategy: 'manual' });
    const { held } = await applier.apply([repriced(follower, { UnitPrice: 12 })]);
    const [change]: HeldChange[] = held;

    const decided = await applier.resolve(change, 'source_wins');

    // The page shows the fields the change sets, and no other.
    expect(change).toMatchObject({ record: { UnitPrice: 12 }, targetValues: { UnitPrice: 77 } });
    expect(change.targetValues).not.toHaveProperty('UseStandardPrice');
    expect(decided).toMatchObject({ success: true, left: { values: { UnitPrice: 77 } } });
    expect(target.followed()).toEqual({ HELD: 77 });
  });

  it('leaves the prices of the first call written where the second is never answered', async () => {
    const { target, standard, follower, own } = catalog();
    const { applier, write } = session(target);
    const goes = write.getMockImplementation()!;
    write.mockImplementationOnce(goes).mockRejectedValueOnce(new Error('ECONNRESET'));

    const { results, written } = await applier.apply([
      repriced(follower, { UnitPrice: 12 }),
      repriced(standard, { UnitPrice: 12 }),
      repriced(own, { UnitPrice: 9 }),
    ]);

    expect(results).toEqual([
      { outcome: 'failed', error: 'ECONNRESET' },
      { outcome: 'applied' },
      { outcome: 'applied' },
    ]);
    expect(written.map(({ recordId }) => recordId)).toEqual([standard['Id'], own['Id']]);
  });
});
