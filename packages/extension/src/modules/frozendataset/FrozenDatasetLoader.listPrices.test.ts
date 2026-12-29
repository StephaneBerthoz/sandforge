import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { FrozenDatasetLoader, type FrozenDatasetLoaderDeps } from './FrozenDatasetLoader.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import type { FrozenDmlWriter, FrozenLoadProgressEvent } from './loadTypes.js';
import type { FrozenDataset } from './types.js';

/*
 * An order's line loaded on a price: Salesforce refuses the line a list price
 * other than its price's, and gives a line sent without one that of its price.
 */

type Row = Record<string, unknown>;

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const STANDARD = '01sxx0000000STDAAA';
/** The product the load writes, by the first id the target gives: the held price names it. */
const PRODUCT = '01txx0000000001AAA';
const HELD_PRICE = '01uxx0000000900AAA';

const FIELDS: Readonly<Record<string, readonly string[]>> = {
  Pricebook2: ['Name'],
  Product2: ['Name'],
  PricebookEntry: ['Pricebook2Id', 'Product2Id', 'UnitPrice', 'IsActive'],
  Order: ['Name', 'Pricebook2Id'],
  OrderItem: ['OrderId', 'PricebookEntryId', 'Quantity', 'UnitPrice', 'ListPrice'],
};
const PREFIX: Readonly<Record<string, string>> = {
  Product2: '01t',
  PricebookEntry: '01u',
  Order: '801',
  OrderItem: '802',
};

/**
 * A target that holds a price of the product in the standard book, at
 * `heldAt` when given; and `product`, for a reload to find by its name. Of
 * several currencies, its price is in `heldIn`, and one sent without a
 * currency goes in in dollars.
 */
function pricedOrg(heldAt?: number, product?: string, heldIn?: string) {
  const price = {
    Id: HELD_PRICE,
    Pricebook2Id: STANDARD,
    Product2Id: product ?? PRODUCT,
    UnitPrice: heldAt,
    ...(heldIn === undefined ? {} : { CurrencyIsoCode: heldIn }),
  };
  /** A price as the target holds it once sent. */
  const priced = (row: Row): Row =>
    heldIn === undefined ? row : { CurrencyIsoCode: 'USD', ...row };
  const held: Record<string, Row[]> = {
    PricebookEntry: heldAt === undefined ? [] : [price],
    Product2: product === undefined ? [] : [{ Id: product, Name: 'Rack' }],
  };
  let next = 0;
  const refusalOf = (object: string, row: Row): string | undefined => {
    if (object === 'PricebookEntry') {
      const { Product2Id, CurrencyIsoCode } = priced(row);
      return held.PricebookEntry.some(
        (p) => p.Product2Id === Product2Id && p.CurrencyIsoCode === CurrencyIsoCode,
      )
        ? 'DUPLICATE_VALUE: This price definition already exists in this price book'
        : undefined;
    }
    if (object !== 'OrderItem') return undefined;
    const price = held.PricebookEntry.find((p) => p.Id === row.PricebookEntryId);
    if (!price) return 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';
    return row.ListPrice !== undefined && row.ListPrice !== price.UnitPrice
      ? 'FIELD_INTEGRITY_EXCEPTION: An Order Product must have the same List Price as the ' +
          'related Price Book Entry.: List Price [ListPrice]'
      : undefined;
  };
  const writer: FrozenDmlWriter = {
    insert: vi.fn(async (_org: string, object: string, rows: Row[]) =>
      rows.map((row) => {
        const refused = refusalOf(object, row);
        if (refused) return { success: false, errors: [refused] };
        const id = `${PREFIX[object]}xx${String(++next).padStart(10, '0')}AAA`;
        const stored = object === 'PricebookEntry' ? priced(row) : row;
        (held[object] ??= []).push({ ...stored, Id: id });
        return { id, success: true, errors: [] };
      }),
    ),
    update: vi.fn(async (_org: string, _object: string, rows: Row[]) =>
      rows.map((row) => ({ id: String(row.Id), success: true, errors: [] })),
    ),
    delete: vi.fn(async (_org: string, _object: string, ids: string[]) =>
      ids.map((id) => ({ id, success: true, errors: [] })),
    ),
  };
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-list-prices-'));
  tmpDirs.push(sasDir);
  const deps: FrozenDatasetLoaderDeps & { sasDir: string } = {
    orgAccess: {
      query: vi.fn(async (_org: string, soql: string) => {
        if (soql.includes('IsStandard = true')) return [{ Id: STANDARD }];
        if (/FROM Product2 WHERE/.test(soql)) return held.Product2;
        return /FROM PricebookEntry WHERE Pricebook2Id/.test(soql) ? held.PricebookEntry : [];
      }),
      describe: vi.fn(async (_org: string, name: string) => ({
        name,
        fields: [
          ...(FIELDS[name] ?? []),
          ...(name === 'PricebookEntry' && heldIn !== undefined ? ['CurrencyIsoCode'] : []),
        ].map((field) => ({
          name: field,
          type: 'string',
          createable: true,
          nillable: true,
          defaultedOnCreate: false,
        })),
      })),
      picklistValues: vi.fn(async () => []),
    },
    writer,
    guard: new ProductionGuard(),
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => null) },
    mappingStore: new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }),
    sasGuard: new SasPathGuard(repoRoot),
    config: { identityKeys: { Product2: ['Name'] } },
    sasDir,
  };
  return { deps, held };
}

/** An order of one line, whose list price is the 10 its product was then priced at. */
function dataset(pricedAt = 10): FrozenDataset {
  const objects: Record<string, Row> = {
    Pricebook2: { Name: 'Standard' },
    Product2: { Name: 'Rack' },
    PricebookEntry: {
      Pricebook2Id: 'Pricebook2-000001',
      Product2Id: 'Product2-000001',
      UnitPrice: pricedAt,
      IsActive: true,
    },
    Order: { Name: 'Order', Pricebook2Id: 'Pricebook2-000001' },
    OrderItem: {
      OrderId: 'Order-000001',
      PricebookEntryId: 'PricebookEntry-000001',
      Quantity: 2,
      UnitPrice: 9,
      ListPrice: 10,
    },
  };
  return {
    datasetVersion: '1.0.0',
    objects: Object.entries(objects).map(([objectApiName, fields]) => ({
      objectApiName,
      records: [{ referenceId: `${objectApiName}-000001`, fields }],
    })),
    recordTypes: {},
    personContactSidecar: [],
    standardPricebook: 'Pricebook2-000001',
  };
}

async function load(org: ReturnType<typeof pricedOrg>, of: FrozenDataset) {
  const events: FrozenLoadProgressEvent[] = [];
  const report = await new FrozenDatasetLoader(org.deps).load({
    orgId: '00D-target',
    orgTier: 'development',
    dataset: of,
    sasDir: org.deps.sasDir,
    onProgress: (event) => events.push(event),
  });
  const lines = report.perObject.find((o) => o.objectApiName === 'OrderItem');
  const said = events.find((e) => e.objectName === 'OrderItem' && e.status === 'done')?.message;
  return { report, lines, said };
}

describe('the list price of an order line a load writes', () => {
  it('is left to the price the target holds at another amount, and the line goes in', async () => {
    const org = pricedOrg(12);

    const { report, lines, said } = await load(org, dataset());

    expect(report.status).toBe('completed');
    expect(lines).toMatchObject({ inserted: 1, failed: [], listPricesLeftOut: 1 });
    expect(org.held.OrderItem).toEqual([
      expect.objectContaining({ PricebookEntryId: HELD_PRICE, UnitPrice: 9, Quantity: 2 }),
    ]);
    expect(org.held.OrderItem[0]).not.toHaveProperty('ListPrice');
    expect(said).toContain(', 1 order product(s) go in without the list price read');
  });

  it('is left to a price the load writes at another amount than the line was listed at', async () => {
    // A price changed since the order was made, or given a default.
    const org = pricedOrg();

    const { lines } = await load(org, dataset(99));

    expect(lines).toMatchObject({ inserted: 1, failed: [], listPricesLeftOut: 1 });
  });

  it('goes as read with a price the load writes at that amount', async () => {
    const org = pricedOrg();

    const { lines, said } = await load(org, dataset());

    expect(org.held.OrderItem).toEqual([expect.objectContaining({ ListPrice: 10 })]);
    expect(lines).toMatchObject({ inserted: 1, failed: [] });
    expect(lines).not.toHaveProperty('listPricesLeftOut');
    expect(said).not.toContain('list price');
  });
});

describe('what a reload is said to write of the prices the target holds', () => {
  /** The id a product of the target has, which the reload finds by its name. */
  const RACK = '01txx0000000500AAA';

  const planOf = (org: ReturnType<typeof pricedOrg>, of = dataset()) =>
    new FrozenDatasetLoader(org.deps).planLoad({
      orgId: '00D-target',
      orgTier: 'development',
      dataset: of,
      sasDir: org.deps.sasDir,
      reload: true,
    });
  const reload = (org: ReturnType<typeof pricedOrg>, maxRecords?: number) =>
    new FrozenDatasetLoader(org.deps).load({
      orgId: '00D-target',
      orgTier: 'development',
      dataset: dataset(),
      sasDir: org.deps.sasDir,
      reload: true,
      ...(maxRecords === undefined ? {} : { maxRecords }),
    });

  it('counts such a price found, not to insert, as the load links it, and its line without its list price', async () => {
    // Run for real, the preview said "PricebookEntry: 1 to insert" of a load that inserted none.
    const plan = await planOf(pricedOrg(77, RACK));

    const counted = Object.fromEntries(plan.perObject.map((o) => [o.objectApiName, o]));
    expect(counted.PricebookEntry).toMatchObject({ toInsert: 0, reusedFromCatalog: 1 });
    expect(counted.OrderItem).toMatchObject({ toInsert: 1, listPricesLeftOut: 1 });
    const report = await reload(pricedOrg(77, RACK));
    const loaded = Object.fromEntries(report.perObject.map((o) => [o.objectApiName, o]));
    expect(loaded.PricebookEntry).toMatchObject({ inserted: 0, reused: 1 });
    expect(loaded.OrderItem).toMatchObject({ inserted: 1, listPricesLeftOut: 1 });
  });

  it('holds the load to a bound that counts what it writes', async () => {
    // An order and its line: the product, its price and its book are the target's.
    await expect(reload(pricedOrg(77, RACK), 2)).resolves.toMatchObject({ status: 'completed' });
    await expect(reload(pricedOrg(77, RACK), 1)).rejects.toThrow(/2 record/);
  });

  it('counts to insert a price the dataset holds without a currency, the target pricing the product in another', async () => {
    // Extracted from an org of one currency, it names none: the target takes
    // it in dollars, beside its own in euros.
    const org = pricedOrg(77, RACK, 'EUR');
    const plan = await planOf(org);

    const counted = Object.fromEntries(plan.perObject.map((o) => [o.objectApiName, o]));
    expect(counted.PricebookEntry).toMatchObject({ toInsert: 1, reusedFromCatalog: 0 });
    expect(counted.OrderItem).not.toHaveProperty('listPricesLeftOut');
    const report = await reload(org);
    const loaded = Object.fromEntries(report.perObject.map((o) => [o.objectApiName, o]));
    expect(loaded.PricebookEntry).toMatchObject({ inserted: 1, reused: 0 });
    expect(org.held.PricebookEntry.map((p) => p.CurrencyIsoCode)).toEqual(['EUR', 'USD']);
    // A price, an order and its line.
    await expect(reload(pricedOrg(77, RACK, 'EUR'), 2)).rejects.toThrow(/3 record/);
  });

  it('counts to insert the price of a product the target prices nothing of', async () => {
    const plan = await planOf(pricedOrg(undefined, RACK));

    const counted = Object.fromEntries(plan.perObject.map((o) => [o.objectApiName, o]));
    expect(counted.PricebookEntry).toMatchObject({ toInsert: 1, reusedFromCatalog: 0 });
    expect(counted.OrderItem).toMatchObject({ toInsert: 1 });
    expect(counted.OrderItem).not.toHaveProperty('listPricesLeftOut');
  });
});
