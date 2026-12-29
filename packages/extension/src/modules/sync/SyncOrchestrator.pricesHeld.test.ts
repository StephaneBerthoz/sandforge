import { describe, expect, it } from 'vitest';
import type { SyncConfig, SyncObjectConfig, SyncWriteCheck } from '@sandforge/shared';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import type { SyncCountedWrite, SyncWriteGate } from './SyncRunGate.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

/*
 * Two products matched on their external id, their prices and an order of one
 * of them, synced into an org that prices the first already, at 77 where the
 * source has 10: its price is refused as a duplicate, and linked.
 */

const SOURCE_BOOK = '01s000000000001AAA';
const TARGET_BOOK = '01sT00000000001AAA';
const HELD_PRODUCT = '01tT00000000001AAA';
const HELD_PRICE = '01uT00000000001AAA';
const [WIDGET, GADGET] = ['01t000000000001AAA', '01t000000000002AAA'];
const [WIDGET_PRICE, GADGET_PRICE] = ['01u000000000001AAA', '01u000000000002AAA'];

const field = (name: string, type = 'string', more: object = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  filterable: true,
  queryable: true,
  ...more,
});
const lookup = (name: string, to: string) => field(name, 'reference', { referenceTo: [to] });
const key = field('Ref__c', 'string', { externalId: true, idLookup: true, unique: true });

const DESCRIBES: Record<string, TargetWriteFields> = Object.fromEntries(
  Object.entries({
    Product2: [field('Name'), key],
    PricebookEntry: [
      lookup('Pricebook2Id', 'Pricebook2'),
      lookup('Product2Id', 'Product2'),
      field('UnitPrice', 'currency', { scale: 2 }),
      key,
    ],
    Order: [field('Name'), lookup('Pricebook2Id', 'Pricebook2')],
    OrderItem: [
      lookup('OrderId', 'Order'),
      lookup('PricebookEntryId', 'PricebookEntry'),
      field('Quantity', 'double'),
      field('UnitPrice', 'currency', { scale: 2 }),
      field('ListPrice', 'currency', { scale: 2, updateable: false }),
    ],
  }).map(([name, fields]) => [name, targetWriteFieldsOf({ name, fields })]),
);

const SOURCE_ROWS: Record<string, Array<Record<string, unknown>>> = {
  Product2: [
    { Id: WIDGET, Name: 'Widget', Ref__c: 'W' },
    { Id: GADGET, Name: 'Gadget', Ref__c: 'G' },
  ],
  PricebookEntry: [
    {
      Id: WIDGET_PRICE,
      Pricebook2Id: SOURCE_BOOK,
      Product2Id: WIDGET,
      UnitPrice: 10,
      Ref__c: 'PW',
    },
    { Id: GADGET_PRICE, Pricebook2Id: SOURCE_BOOK, Product2Id: GADGET, UnitPrice: 5, Ref__c: 'PG' },
  ],
  Order: [{ Id: '801000000000001AAA', Name: 'Order', Pricebook2Id: SOURCE_BOOK }],
  OrderItem: [
    {
      Id: '802000000000001AAA',
      OrderId: '801000000000001AAA',
      PricebookEntryId: WIDGET_PRICE,
      Quantity: 1,
      UnitPrice: 12,
      ListPrice: 10,
    },
  ],
};

/** The describes of a target of several currencies. */
const OF_SEVERAL_CURRENCIES: Record<string, TargetWriteFields> = {
  ...DESCRIBES,
  PricebookEntry: targetWriteFieldsOf({
    name: 'PricebookEntry',
    fields: [
      lookup('Pricebook2Id', 'Pricebook2'),
      lookup('Product2Id', 'Product2'),
      field('UnitPrice', 'currency', { scale: 2 }),
      field('CurrencyIsoCode', 'picklist'),
      key,
    ],
  }),
};

/**
 * The target: one product it matches, priced; every statement it is asked,
 * kept. Of several currencies, it prices the product in `pricedIn` and gives
 * a price sent without a currency its own, the dollar.
 */
function targetOrg(refusal?: string, pricedIn?: string) {
  const held: Record<string, Array<Record<string, unknown>>> = {
    Product2: [{ Id: HELD_PRODUCT, Name: 'Widget', Ref__c: 'W' }],
    PricebookEntry: [
      {
        Id: HELD_PRICE,
        Pricebook2Id: TARGET_BOOK,
        Product2Id: HELD_PRODUCT,
        UnitPrice: 77,
        ...(pricedIn === undefined ? {} : { CurrencyIsoCode: pricedIn }),
      },
    ],
  };
  const asked: string[] = [];
  let next = 100;
  const create = (object: string, sent: Record<string, unknown>): OperationOutcome => {
    const record =
      object === 'PricebookEntry' && pricedIn !== undefined
        ? { CurrencyIsoCode: 'USD', ...sent }
        : sent;
    if (object === 'PricebookEntry') {
      const same = (held[object] ?? []).find(
        (row) =>
          row.Product2Id === record.Product2Id && row.CurrencyIsoCode === record.CurrencyIsoCode,
      );
      if (same) {
        const errors = ['DUPLICATE_VALUE: This price definition already exists in this price book'];
        return { success: false, errors, existingId: String(same.Id) };
      }
    }
    const twin = (held[object] ?? []).find((row) => row.Ref__c && row.Ref__c === record.Ref__c);
    if (twin) {
      const errors = [`DUPLICATE_VALUE: Ref__c duplicates value on record with id: ${twin.Id}`];
      return { success: false, errors, existingId: String(twin.Id) };
    }
    const id = `${object.slice(0, 3)}T0000000${next++}AAA`;
    (held[object] ??= []).push({ ...record, Id: id });
    return { success: true, errors: [], id, created: true };
  };
  return {
    asked,
    held,
    insert: async (object: string, records: Record<string, unknown>[]) =>
      records.map((record) => create(object, record)),
    upsert: async (object: string, _key: string, records: Record<string, unknown>[]) =>
      records.map((record): OperationOutcome => {
        const found = (held[object] ?? []).find((row) => row.Ref__c === record.Ref__c);
        if (!found) return create(object, record);
        Object.assign(found, record);
        return { success: true, errors: [], id: String(found.Id), created: false };
      }),
    queryTargetRows: async (soql: string) => {
      asked.push(soql);
      const [, object] = / FROM (\w+)/.exec(soql) ?? [];
      if (object === 'PricebookEntry' && refusal !== undefined) throw new Error(refusal);
      return (held[object] ?? [])
        .filter((row) =>
          [...soql.matchAll(/(\w+) (?:=|IN) \(?('[^)]*'|'[^']*')\)?/g)].every(([, name, values]) =>
            values.includes(`'${String(row[name])}'`),
          ),
        )
        .map((row) => ({ ...row }));
    },
    findInTarget: async (
      _org: string,
      { objectApiName }: SyncObjectConfig,
      name: string,
      keys: ReadonlyArray<string | number | boolean>,
    ) =>
      new Map(
        (held[objectApiName] ?? []).flatMap((row) =>
          keys.includes(row[name] as string) ? [[String(row[name]).toLowerCase(), 1] as const] : [],
        ),
      ),
  };
}

const objectConfig = (
  objectApiName: string,
  operation: SyncObjectConfig['operation'],
  insertOrder: number,
): SyncObjectConfig => ({
  objectApiName,
  operation,
  ...(operation === 'upsert' ? { externalIdField: 'Ref__c' } : {}),
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
});

const CONFIG: SyncConfig = {
  id: 'config-prices-held',
  name: 'Products, prices and an order',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [
    objectConfig('Product2', 'upsert', 0),
    objectConfig('PricebookEntry', 'upsert', 1),
    objectConfig('Order', 'insert', 2),
    objectConfig('OrderItem', 'insert', 3),
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

/** A gate that lets the run write, and keeps what it was handed to count. */
function countingGate() {
  const counted: SyncCountedWrite[] = [];
  const check = (write: SyncCountedWrite): SyncWriteCheck => {
    counted.push(write);
    const objects = write.objects
      .filter((object) => object.rows > 0)
      .map(({ objectApiName, rows }) => ({ objectApiName, rows }));
    return {
      objects,
      total: objects.reduce((sum, object) => sum + object.rows, 0),
      alreadyCopied: write.alreadyCopied,
      ...(write.pricesLinked !== undefined ? { pricesLinked: write.pricesLinked } : {}),
      storage: { verdict: 'fits', estimateMB: 0 },
      emails: [],
      verdict: 'writes',
    };
  };
  const gate: SyncWriteGate = {
    measure: async (write) => check(write),
    hold: async (write) => ({ check: check(write), answer: { go: true, asked: false } }),
  };
  return { counted, gate };
}

function orchestrator(
  target: ReturnType<typeof targetOrg>,
  deps: Partial<SyncOrchestratorDeps> = {},
  describes = DESCRIBES,
) {
  const unused = async (): Promise<OperationOutcome[]> => [];
  const describeTargetFields = async (object: string) => describes[object];
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: target.insert,
      update: unused,
      upsert: target.upsert,
      delete: unused,
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) =>
      SOURCE_ROWS[objectApiName].map((row) => ({ ...row })),
    countSource: async (_org: string, { objectApiName }: SyncObjectConfig) =>
      SOURCE_ROWS[objectApiName].length,
    queryTarget: async () => [],
    findInTarget: target.findInTarget,
    queryTargetRows: target.queryTargetRows,
    describeTargetFields,
    standardPricebooks: async () => ({ source: SOURCE_BOOK, target: TARGET_BOOK }),
    ...deps,
  } as SyncOrchestratorDeps);
}

const rowsOf = (write: SyncCountedWrite | undefined) =>
  Object.fromEntries(
    (write?.objects ?? []).map(({ objectApiName, rows }) => [objectApiName, rows]),
  );

describe('SyncOrchestrator — the prices the target holds already', () => {
  it('simulates them linked, not inserted, and the line on one of them without its list price', async () => {
    const { gate } = countingGate();

    const simulation = await orchestrator(targetOrg(), { writeGate: gate }).simulate(CONFIG);

    const [, prices, , lines] = simulation.objects;
    expect(prices).toMatchObject({ read: 2, insert: 1, skipped: 1, refused: 0, pricesLinked: 1 });
    expect(prices.notes).toEqual([
      expect.stringContaining('1 price(s) of a product the target already prices in that price'),
    ]);
    expect(lines).toMatchObject({ insert: 1, listPricesLeftOut: 1 });
    // 2 products, 1 price, the order and its line.
    expect(simulation.writeCheck).toMatchObject({ total: 5, pricesLinked: 1 });
    expect(simulation.writeCheck).not.toHaveProperty('notWritten');
  });

  it('has the gate of a run count what the run writes, the price it links said apart', async () => {
    const { counted, gate } = countingGate();

    const result = await orchestrator(targetOrg(), { writeGate: gate }).execute(CONFIG);

    expect(rowsOf(counted[0])).toEqual({ Product2: 2, PricebookEntry: 1, Order: 1, OrderItem: 1 });
    expect(counted[0]?.pricesLinked).toBe(1);
    expect(result.status).toBe('success');
    expect(result.objectResults[1]).toMatchObject({
      success: 1,
      skipped: 1,
      linkedToExisting: { records: 1 },
    });
    expect(result.objectResults.reduce((sum, { success }) => sum + success, 0)).toBe(5);
  });

  it('counts them to create, and says why, where the target would not be asked for its prices', async () => {
    const { counted, gate } = countingGate();

    const simulation = await orchestrator(targetOrg('INSUFFICIENT_ACCESS'), {
      writeGate: gate,
    }).simulate(CONFIG);

    expect(counted[0]?.pricesLinked).toBeUndefined();
    expect(simulation.objects[1]).toMatchObject({ insert: 2, skipped: 0 });
    expect(simulation.objects[1].notes.join(' ')).toMatch(
      /prices the target holds already could not be read.*INSUFFICIENT_ACCESS/,
    );
  });

  it('follows a product an insert would link to the one that holds its unique value', async () => {
    const config = {
      ...CONFIG,
      objects: CONFIG.objects.map((object) => ({ ...object, operation: 'insert' as const })),
    };

    const simulation = await orchestrator(targetOrg()).simulate(config);
    const result = await orchestrator(targetOrg()).execute(config);

    expect(simulation.objects[1]).toMatchObject({ insert: 1, pricesLinked: 1 });
    expect(result.objectResults[1]).toMatchObject({
      success: 1,
      linkedToExisting: { records: 1 },
    });
  });

  it('counts to create a price read without a currency, in a target that prices the product in another', async () => {
    // Read of an org of one currency, a price names none, and goes in the one
    // the target gives it: announced linked to the price in euros, it went in
    // in dollars beside it, past the bound the run was given.
    const target = targetOrg(undefined, 'EUR');
    const { counted, gate } = countingGate();

    const simulation = await orchestrator(
      targetOrg(undefined, 'EUR'),
      { writeGate: gate },
      OF_SEVERAL_CURRENCIES,
    ).simulate(CONFIG);
    const result = await orchestrator(target, { writeGate: gate }, OF_SEVERAL_CURRENCIES).execute(
      CONFIG,
    );

    expect(result.objectResults[1]).toMatchObject({ success: 2, skipped: 0 });
    expect(target.held.PricebookEntry.map((row) => row.CurrencyIsoCode)).toEqual([
      'EUR',
      'USD',
      'USD',
    ]);
    expect(simulation.objects[1]).toMatchObject({ insert: 2, skipped: 0 });
    expect(simulation.objects[1]).not.toHaveProperty('pricesLinked');
    // The gate of the simulation, then of the run.
    expect(counted.map((write) => rowsOf(write).PricebookEntry)).toEqual([2, 2]);
    expect(counted.map((write) => write.pricesLinked ?? 0)).toEqual([0, 0]);
  });

  it('links a price that names its currency to the one the target holds in it, and no other', async () => {
    const prices = SOURCE_ROWS.PricebookEntry.map((row) => ({ ...row, CurrencyIsoCode: 'EUR' }));
    for (const [pricedIn, insert, pricesLinked] of [
      ['EUR', 1, 1],
      ['USD', 2, undefined],
    ] as const) {
      const simulation = await orchestrator(
        targetOrg(undefined, pricedIn),
        {
          querySource: async (_org, { objectApiName }) =>
            objectApiName === 'PricebookEntry' ? prices : SOURCE_ROWS[objectApiName],
        },
        OF_SEVERAL_CURRENCIES,
      ).simulate(CONFIG);

      expect(simulation.objects[1].insert).toBe(insert);
      expect(simulation.objects[1].pricesLinked).toBe(pricesLinked);
    }
  });

  it('asks the target nothing of the prices of products the run creates', async () => {
    const target = targetOrg();
    target.held.Product2 = [];
    const { counted, gate } = countingGate();
    const config = {
      ...CONFIG,
      objects: CONFIG.objects.map((object) => ({ ...object, operation: 'insert' as const })),
    };

    await orchestrator(target, { writeGate: gate }).simulate(config);

    expect(rowsOf(counted[0]).PricebookEntry).toBe(2);
    expect(target.asked.filter((soql) => soql.includes('FROM PricebookEntry'))).toEqual([]);
  });

  it('counts every price of a configuration that changes what it sends, and simulates it linked', async () => {
    const { counted, gate } = countingGate();
    const config = {
      ...CONFIG,
      objects: CONFIG.objects.map((object) =>
        object.objectApiName === 'PricebookEntry'
          ? { ...object, addOnFields: [{ fieldApiName: 'UseStandardPrice', value: 'false' }] }
          : object,
      ),
    } as SyncConfig;

    const simulation = await orchestrator(targetOrg(), { writeGate: gate }).simulate(config);

    expect(rowsOf(counted[0]).PricebookEntry).toBe(2);
    expect(simulation.objects[1]).toMatchObject({ insert: 1, pricesLinked: 1 });
    expect(simulation.writeCheck).toMatchObject({ total: 5, pricesLinked: 1 });
  });
});
