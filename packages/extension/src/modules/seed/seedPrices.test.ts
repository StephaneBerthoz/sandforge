import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { SeedTemplate } from '@sandforge/shared';
import { FOLLOWED, FollowingPricesTarget } from '../../test/followingPrices.js';
import { SeedOrchestrator, type SeedOrchestratorDependencies } from './SeedOrchestrator.js';
import { SeedPrices, pricesWritten, seedPricesNotes, seedPricesOf } from './seedPrices.js';

type Row = Record<string, unknown>;

const entry = (objectApiName: string, insertOrder: number, recordCount: number) => ({
  objectApiName,
  recordCount,
  fieldRules: [],
  excludedFields: [],
  insertOrder,
  batchSize: 200,
});

/** A seed of the rows given, entry after entry, into `target`. */
async function seed(
  target: FollowingPricesTarget,
  entries: Array<[string, Row[]]>,
  standardPrices: SeedPrices,
) {
  const insert = vi.fn(async (_org: string, object: string, rows: Row[]) => {
    const answers = rows.map((row) => target.create(object, row));
    return {
      successIds: answers.flatMap((answer) => ('id' in answer ? [answer.id] : [])),
      errors: answers.flatMap((answer) => ('refused' in answer ? [answer.refused] : [])),
      rows: answers.map((answer) =>
        'refused' in answer ? { error: answer.refused } : { id: answer.id },
      ),
    };
  });
  let entered = 0;
  const deps = {
    validator: { validate: () => ({ valid: true, errors: [], warnings: [] }) },
    planBuilder: {
      build: () => ({
        objects: [],
        totalRecords: 0,
        estimatedApiCalls: 0,
        estimatedDuration: 0,
        grappeRecommended: false,
      }),
    },
    fieldMapper: { mapFields: async () => entries[entered++][1].map((row) => ({ ...row })) },
    referenceLinker: { resolveInsertOrder: (objects: SeedTemplate['objects']) => objects },
    insert,
    standardPrices,
    generateId: () => 'op-1',
    now: () => '2026-01-15T10:00:00Z',
  } as unknown as SeedOrchestratorDependencies;
  const template = {
    id: 'tpl',
    name: 'Prices',
    description: '',
    version: 1,
    strategy: 'faker',
    objects: entries.map(([object, rows], at) => entry(object, at, rows.length)),
    tags: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  } as SeedTemplate;
  return new SeedOrchestrator(deps).execute(template, 'org-1');
}

/** The target with a partners' price book and a product it has no price of. */
function catalog() {
  const target = new FollowingPricesTarget();
  const made = (object: string, row: Row): string => {
    const answer = target.create(object, row);
    if ('refused' in answer) throw new Error(answer.refused);
    return answer.id;
  };
  const partners = made('Pricebook2', { Name: 'Partners' });
  made('Product2', { Name: 'MADE', Code__c: 'MADE' });
  const products = target.held.Product2.map(({ Id, Name }) => ({ id: Id, name: String(Name) }));
  const price = (Product2Id: unknown, over: Row = {}): Row => ({
    Pricebook2Id: partners,
    Product2Id,
    UnitPrice: 20,
    UseStandardPrice: true,
    ...over,
  });
  const standardOfTheNew = price(products.find(({ name }) => name === 'MADE')?.id, {
    Pricebook2Id: target.standardBook,
    UseStandardPrice: false,
  });
  return { target, products, price, standardOfTheNew };
}

const asking = (target: FollowingPricesTarget) => ({
  query: async (soql: string) =>
    soql.includes('FROM User') ? [{ DefaultCurrencyIsoCode: 'USD' }] : target.query(soql),
  fields: async () => new Set(['Product2Id', 'UnitPrice', 'CurrencyIsoCode']),
  runningUser: async () => '005000000000001AAA',
});

describe('the prices of a template that use the standard price', () => {
  it('go in at the amount the org holds it at, or the run wrote it at', async () => {
    const { target, products, price, standardOfTheNew } = catalog();

    const result = await seed(
      target,
      [
        ['PricebookEntry', [standardOfTheNew]],
        ['PricebookEntry', products.map(({ id }) => price(id))],
      ],
      new SeedPrices(asking(target)),
    );

    expect(target.followed()).toEqual(FOLLOWED);
    expect(result.objectResults).toMatchObject([
      { objectApiName: 'PricebookEntry', recordsCreated: 6, recordsFailed: 0 },
    ]);
    expect(result.objectResults[0].notes).toEqual([
      expect.stringMatching(/^4 price\(s\) that use the standard price \(UseStandardPrice\)/),
    ]);
  });

  it('go at the amount of the template where the org will not say its own, the result saying why', async () => {
    const { target, products, price } = catalog();

    const result = await seed(
      target,
      [['PricebookEntry', products.slice(0, 1).map(({ id }) => price(id))]],
      new SeedPrices({
        query: async () => {
          throw new Error('INSUFFICIENT_ACCESS');
        },
      }),
    );

    expect(result.objectResults[0]).toMatchObject({ recordsCreated: 0, recordsFailed: 1 });
    expect(result.objectResults[0].notes).toEqual([expect.stringContaining('INSUFFICIENT_ACCESS')]);
  });

  it('are given, of a dry run, the amount of the price the run would write, and asked by no planned id', async () => {
    const { target, products, price } = catalog();
    const prices = new SeedPrices(asking(target), true);
    const ofTheRun = [
      price('dry-1', { Pricebook2Id: target.standardBook, UseStandardPrice: false, UnitPrice: 12 }),
    ];
    const followers = [price('dry-1'), price(products[0].id)];

    await prices.take('PricebookEntry', ofTheRun);
    const { taken } = await prices.take('PricebookEntry', followers);

    expect(followers.map((row) => row.UnitPrice)).toEqual([12, 77]);
    expect(taken.size).toBe(2);
    for (const soql of target.asked) expect(soql).not.toContain('dry-');
  });
});

describe('pricesWritten', () => {
  const rows: Row[] = [{ UnitPrice: 1 }, { UnitPrice: 2 }, { UnitPrice: 3 }];
  const given = { taken: new Set<object>(rows.slice(0, 2)) };

  it('counts the prices given an amount that went in, slice after slice', () => {
    const once = pricesWritten(undefined, given, rows, {
      successIds: ['a', 'c'],
      rows: [{ id: 'a' }, {}, { id: 'c' }],
    });

    expect(once).toEqual({ atStandard: 1 });
    expect(
      pricesWritten(once, given, rows, { successIds: ['a', 'b', 'c'], rows: undefined }),
    ).toEqual({ atStandard: 3 });
    // Of a write that does not answer for each row, no more than it created.
    expect(pricesWritten(undefined, given, rows, { successIds: ['a'] })).toEqual({ atStandard: 1 });
  });

  it('leaves what was said as it is where none was given one', () => {
    const none = { taken: new Set<object>() };

    expect(pricesWritten(undefined, none, rows, { successIds: ['a'] })).toBeUndefined();
    expect(seedPricesNotes(undefined)).toEqual([]);
  });
});

describe('seedPricesOf', () => {
  it('asks the org its prices, its fields and its user, once a price follows the standard one', async () => {
    const { target, products, price } = catalog();
    const identity = vi.fn(async () => ({ user_id: '005000000000001AAA' }));
    const describePrices = vi.fn(async () => ({ fields: [{ name: 'CurrencyIsoCode' }] }));
    const conn = {
      query: async (soql: string) => {
        const records = await asking(target).query(soql);
        return { done: true, totalSize: records.length, records };
      },
      sobject: () => ({ describe: describePrices }),
      identity,
    } as unknown as Connection;
    const twice = products.find(({ name }) => name === 'TWICE')?.id;
    const rows = [price(twice)];

    await seedPricesOf(conn).take('PricebookEntry', [price(twice, { UseStandardPrice: false })]);
    expect([describePrices, identity].map((asked) => asked.mock.calls.length)).toEqual([0, 0]);
    await seedPricesOf(conn).take('PricebookEntry', rows);

    expect(rows[0].UnitPrice).toBe(48);
  });
});
