import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import { FrozenDatasetLoader, type FrozenDatasetLoaderDeps } from './FrozenDatasetLoader.js';
import { readCountingContract } from './CountingContract.js';
import type { FrozenDataset } from './types.js';
import type {
  FrozenDmlWriter,
  FrozenLoadConfig,
  FrozenLoadProgressEvent,
  TargetFieldDescribe,
} from './loadTypes.js';

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

type Row = Record<string, unknown>;

/** The key prefix of each object's ids, as an org gives them. */
const PREFIX: Readonly<Record<string, string>> = {
  Pricebook2: '01s',
  Product2: '01t',
  PricebookEntry: '01u',
  Opportunity: '006',
  OpportunityLineItem: '00k',
};

const STANDARD = '01sxx0000000STDAAA';

const FIELDS: Readonly<Record<string, readonly string[]>> = {
  Pricebook2: ['Name'],
  Product2: ['Name'],
  PricebookEntry: ['Pricebook2Id', 'Product2Id', 'UnitPrice', 'IsActive', 'ProductSellingModelId'],
  Opportunity: ['Name', 'Pricebook2Id'],
  OpportunityLineItem: ['OpportunityId', 'PricebookEntryId', 'Quantity', 'UnitPrice'],
};

function field(name: string): TargetFieldDescribe {
  return { name, type: 'string', createable: true, nillable: true, defaultedOnCreate: false };
}

/**
 * A target that takes one price per product in a price book — per currency
 * too when it holds several (`multi`) —, refuses the next as an org does, and
 * takes no opportunity line without its price.
 */
function pricedOrg(
  options: { multi?: boolean; code?: string; currencyFails?: boolean; held?: Row[] } = {},
) {
  const rows = new Map<string, Row[]>([['PricebookEntry', [...(options.held ?? [])]]]);
  let counter = 0;
  const rowsOf = (objectApiName: string): Row[] => {
    const list = rows.get(objectApiName) ?? [];
    rows.set(objectApiName, list);
    return list;
  };
  const refusalOf = (objectApiName: string, record: Row): string | undefined => {
    if (objectApiName === 'PricebookEntry') {
      const same = (field: string): ((row: Row) => boolean) => {
        return (row) => (row[field] ?? '') === (record[field] ?? '');
      };
      const keys = [
        'Pricebook2Id',
        'Product2Id',
        'ProductSellingModelId',
        ...(options.multi ? ['CurrencyIsoCode'] : []),
      ];
      return rowsOf(objectApiName).some((row) => keys.every((key) => same(key)(row)))
        ? 'DUPLICATE_VALUE: This price definition already exists in this price book'
        : undefined;
    }
    if (objectApiName === 'OpportunityLineItem' && record.PricebookEntryId === undefined) {
      return 'REQUIRED_FIELD_MISSING: Required fields are missing: [PricebookEntryId]';
    }
    return undefined;
  };
  const writer: FrozenDmlWriter = {
    insert: vi.fn(async (_org: string, objectApiName: string, records: Row[]) =>
      records.map((record) => {
        const refusal = refusalOf(objectApiName, record);
        if (refusal) return { success: false, errors: [refusal] };
        const id = `${PREFIX[objectApiName] ?? 'a0X'}xx${String(++counter).padStart(10, '0')}AAA`;
        rowsOf(objectApiName).push({ ...record, Id: id });
        return { id, success: true, errors: [] };
      }),
    ),
    update: vi.fn(async (_org: string, _object: string, records: Row[]) =>
      records.map((record) => ({ id: String(record.Id), success: true, errors: [] })),
    ),
    delete: vi.fn(async (_org: string, objectApiName: string, ids: string[]) =>
      ids.map((id) => {
        rows.set(
          objectApiName,
          rowsOf(objectApiName).filter((row) => row.Id !== id),
        );
        return { id, success: true, errors: [] };
      }),
    ),
  };
  const currency = vi.fn(async () => {
    if (options.currencyFails) throw new Error('INVALID_SESSION_ID: Session expired');
    return options.code;
  });
  return {
    writer,
    currency,
    rows: (objectApiName: string): Row[] => rowsOf(objectApiName).map((row) => ({ ...row })),
    deps(config: FrozenLoadConfig = {}): FrozenDatasetLoaderDeps & { sasDir: string } {
      const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-prices-'));
      tmpDirs.push(sasDir);
      return {
        orgAccess: {
          query: vi.fn(async (_org: string, soql: string) => {
            if (soql.includes('IsStandard = true')) return [{ Id: STANDARD }];
            const book = /FROM PricebookEntry WHERE Pricebook2Id = '(\w+)'/.exec(soql)?.[1];
            return book === undefined
              ? []
              : rowsOf('PricebookEntry').filter((row) => row.Pricebook2Id === book);
          }),
          describe: vi.fn(async (_org: string, objectApiName: string) => ({
            name: objectApiName,
            fields: [
              ...(FIELDS[objectApiName] ?? []),
              ...(options.multi ? ['CurrencyIsoCode'] : []),
            ].map(field),
          })),
          picklistValues: vi.fn(async () => []),
          currency,
        },
        writer,
        guard: new ProductionGuard(),
        mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
        recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => null) },
        mappingStore: new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }),
        sasGuard: new SasPathGuard(repoRoot),
        config,
        sasDir,
      };
    },
  };
}

/** A price of the product in the custom book, or in `book`. */
function price(currency: string, amount: number, over: Row = {}): Row {
  return {
    Pricebook2Id: 'Pricebook2-000002',
    Product2Id: 'Product2-000001',
    UnitPrice: amount,
    IsActive: true,
    CurrencyIsoCode: currency,
    ...over,
  };
}

/** The dataset of an org of several currencies: a product priced in each, an opportunity line on each price. */
function pricedDataset(prices: Record<string, Row>): FrozenDataset {
  const custom = Object.entries(prices).filter(
    ([, fields]) => fields.Pricebook2Id === 'Pricebook2-000002',
  );
  const objects: Record<string, Record<string, Row>> = {
    Pricebook2: {
      'Pricebook2-000001': { Name: 'Standard' },
      'Pricebook2-000002': { Name: 'Resellers' },
    },
    Product2: { 'Product2-000001': { Name: 'Rack' } },
    PricebookEntry: prices,
    Opportunity: { 'Opportunity-000001': { Name: 'Deal', Pricebook2Id: 'Pricebook2-000002' } },
    OpportunityLineItem: Object.fromEntries(
      custom.map(([referenceId], i) => [
        `OpportunityLineItem-00000${i + 1}`,
        {
          OpportunityId: 'Opportunity-000001',
          PricebookEntryId: referenceId,
          Quantity: 1,
          UnitPrice: 10,
        },
      ]),
    ),
  };
  return {
    datasetVersion: '1.0.0',
    objects: Object.entries(objects).map(([objectApiName, records]) => ({
      objectApiName,
      records: Object.entries(records).map(([referenceId, fields]) => ({ referenceId, fields })),
    })),
    recordTypes: {},
    personContactSidecar: [],
    standardPricebook: 'Pricebook2-000001',
  };
}

const STANDARD_BOOK = { Pricebook2Id: 'Pricebook2-000001' };

/** The product priced in EUR then in USD, in the standard book and in the custom one. */
const twoCurrencies = () =>
  pricedDataset({
    'PricebookEntry-000001': price('EUR', 9, STANDARD_BOOK),
    'PricebookEntry-000002': price('USD', 10, STANDARD_BOOK),
    'PricebookEntry-000003': price('EUR', 7),
    'PricebookEntry-000004': price('USD', 8),
  });

function optionsFor(deps: { sasDir: string }, dataset: FrozenDataset) {
  return { orgId: '00D-target', orgTier: 'development' as const, dataset, sasDir: deps.sasDir };
}

describe('a dataset whose prices the target holds already', () => {
  it('has each line sold at them linked to them, the refusal naming none', async () => {
    // The standard price and the one of the custom book, as another load or a
    // colleague made them: the target refuses the dataset's, and names neither.
    const heldBy = (book: string, id: string): Row => ({
      Id: id,
      Pricebook2Id: book,
      Product2Id: '01txx0000000002AAA',
      UnitPrice: 5,
    });
    const held = [
      heldBy(STANDARD, '01uxx0000000801AAA'),
      heldBy('01sxx0000000001AAA', '01uxx0000000802AAA'),
    ];
    const org = pricedOrg({ held });
    const deps = org.deps();
    const dataset = pricedDataset({
      'PricebookEntry-000001': price('EUR', 9, STANDARD_BOOK),
      'PricebookEntry-000002': price('EUR', 7),
    });

    const report = await new FrozenDatasetLoader(deps).load(optionsFor(deps, dataset));

    expect(org.rows('PricebookEntry').map((row) => row.Id)).toEqual(held.map((row) => row.Id));
    expect(org.rows('OpportunityLineItem').map((row) => row.PricebookEntryId)).toEqual([
      '01uxx0000000802AAA',
    ]);
    expect(report.status).toBe('completed');
    expect(report.perObject.find((o) => o.objectApiName === 'PricebookEntry')).toMatchObject({
      inserted: 0,
      reused: 2,
      skippedDuplicates: [],
      failed: [],
    });
    // Linked, not created: the removal of the load leaves them.
    const [last] = await deps.mappingStore.previousLoads();
    expect(last.mapping.get('PricebookEntry-000002')).toBe('01uxx0000000802AAA');
    expect(last.created?.some((c) => c.objectApiName === 'PricebookEntry')).toBe(false);
  });
});

describe('a dataset priced in several currencies, loaded into a target of one', () => {
  it('keeps one price per product of each book, in the currency of the target, and every line keeps a price', async () => {
    // The target took the first price of a book and product and refused the
    // others as duplicates: the lines naming one of those went out without
    // their price, and were refused in turn.
    const org = pricedOrg({ code: 'USD' });
    const deps = org.deps();
    const dataset = twoCurrencies();
    const progress: FrozenLoadProgressEvent[] = [];

    const report = await new FrozenDatasetLoader(deps).load({
      ...optionsFor(deps, dataset),
      onProgress: (event) => progress.push(event),
    });

    expect(report.status).toBe('completed');
    expect(org.rows('PricebookEntry').map((row) => [row.Pricebook2Id, row.UnitPrice])).toEqual([
      [STANDARD, 10],
      [org.rows('Pricebook2')[0].Id, 8],
    ]);
    const custom = org.rows('PricebookEntry')[1].Id;
    expect(org.rows('OpportunityLineItem').map((row) => row.PricebookEntryId)).toEqual([
      custom,
      custom,
    ]);
    const note =
      '2 not sent: the target has one currency, and a price book of it takes one price per ' +
      'product — EUR left out for USD, and the 1 record(s) naming one written with the price kept';
    expect(report.pricesStoodFor).toEqual([
      { objectApiName: 'PricebookEntry', count: 2, note, leftOutIn: ['EUR'], keptIn: ['USD'] },
    ]);
    expect(
      progress.find((e) => e.objectName === 'PricebookEntry' && e.status === 'done')?.message,
    ).toBe(`PricebookEntry: 2 inserted, 0 reused, 0 duplicates skipped, 0 failed, ${note}`);
    // Counted out of what the verification expects, and named in no mapping.
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.PricebookEntry).toMatchObject({
      fromFiles: 4,
      excluded: 2,
      expected: 2,
      exclusionReasons: { 'price-stood-for': 2 },
    });
    const [last] = await deps.mappingStore.previousLoads();
    expect(last.mapping.has('PricebookEntry-000003')).toBe(false);
  });

  it('says it in the dry run, which counts the prices left out as not sent', async () => {
    const org = pricedOrg({ code: 'USD' });
    const deps = org.deps();

    const plan = await new FrozenDatasetLoader(deps).planLoad(optionsFor(deps, twoCurrencies()));

    expect(plan.perObject.find((o) => o.objectApiName === 'PricebookEntry')).toMatchObject({
      fromFiles: 4,
      toInsert: 2,
      notSent: 2,
    });
    expect(plan.pricesStoodFor).toEqual([
      {
        objectApiName: 'PricebookEntry',
        count: 2,
        note:
          '2 would not be sent: the target has one currency, and a price book of it takes one ' +
          'price per product — EUR left out for USD, and the 1 record(s) naming one would be ' +
          'written with the price kept',
        leftOutIn: ['EUR'],
        keptIn: ['USD'],
      },
    ]);
    expect(org.writer.insert).not.toHaveBeenCalled();
  });

  it('keeps the first live price when the target does not say its currency', async () => {
    const org = pricedOrg({ currencyFails: true });
    const deps = org.deps();
    const dataset = pricedDataset({
      'PricebookEntry-000001': price('GBP', 5, { IsActive: false }),
      'PricebookEntry-000002': price('EUR', 7),
      'PricebookEntry-000003': price('USD', 8),
    });

    const report = await new FrozenDatasetLoader(deps).load(optionsFor(deps, dataset));

    expect(report.status).toBe('completed');
    expect(org.rows('PricebookEntry').map((row) => row.UnitPrice)).toEqual([7]);
    expect(org.rows('OpportunityLineItem')).toHaveLength(3);
    expect(report.pricesStoodFor?.[0].note).toContain('GBP, USD left out for EUR');
  });

  it('says a price kept in another currency goes in at its amount', async () => {
    const org = pricedOrg({ code: 'USD' });
    const deps = org.deps();
    const dataset = pricedDataset({
      'PricebookEntry-000001': price('EUR', 7),
      'PricebookEntry-000002': price('GBP', 6),
    });

    const report = await new FrozenDatasetLoader(deps).load(optionsFor(deps, dataset));

    expect(report.pricesStoodFor?.[0].note).toMatch(
      /GBP left out for EUR, whose amounts go in as USD, and the 1 record\(s\) naming one /,
    );
  });

  it('leaves a target of several currencies every price, and asks nothing', async () => {
    const org = pricedOrg({ multi: true });
    const deps = org.deps();

    const report = await new FrozenDatasetLoader(deps).load(optionsFor(deps, twoCurrencies()));

    expect(report.status).toBe('completed');
    expect(org.rows('PricebookEntry')).toHaveLength(4);
    expect(report.pricesStoodFor).toBeUndefined();
    expect(org.currency).not.toHaveBeenCalled();
  });
});
