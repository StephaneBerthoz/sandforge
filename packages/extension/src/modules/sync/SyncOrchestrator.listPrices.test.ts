import { describe, expect, it } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

/*
 * An order and its line, synced into an org that already prices the product,
 * at 12 where the source prices it at 10. The target takes them as Salesforce
 * does: a book prices a product once, and the refusal names no price but the
 * writer finds it; an order's line is refused a list price other than its
 * price's, and sent without one is given it. A price that uses the standard one
 * is refused any other amount than its own.
 */

const BOOK = '01s000000000001AAA';
const STANDARD_BOOK = '01s000000000009AAA';
const WIDGET = '01t000000000001AAA';
const PRICE = '01u000000000001AAA';
const HELD_PRICE = '01u0000000000T1AAA';
const ORDER = '801000000000001AAA';
const LINE = '802000000000001AAA';

const field = (name: string, type = 'string', more: object = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  ...more,
});
const money = (name: string, more: object = {}) => field(name, 'currency', { scale: 2, ...more });

const DESCRIBES: Record<string, TargetWriteFields> = {
  PricebookEntry: targetWriteFieldsOf({
    name: 'PricebookEntry',
    fields: [
      field('Pricebook2Id', 'reference'),
      field('Product2Id', 'reference'),
      money('UnitPrice'),
      field('UseStandardPrice', 'boolean'),
    ],
  }),
  Order: targetWriteFieldsOf({
    name: 'Order',
    fields: [field('Name'), field('Pricebook2Id', 'reference')],
  }),
  OrderItem: targetWriteFieldsOf({
    name: 'OrderItem',
    fields: [
      field('OrderId', 'reference'),
      field('PricebookEntryId', 'reference'),
      field('Quantity', 'double'),
      money('UnitPrice'),
      money('ListPrice', { updateable: false }),
    ],
  }),
};

const SOURCE_ROWS: Record<string, Array<Record<string, unknown>>> = {
  PricebookEntry: [{ Id: PRICE, Pricebook2Id: BOOK, Product2Id: WIDGET, UnitPrice: 10 }],
  Order: [{ Id: ORDER, Name: 'Order', Pricebook2Id: BOOK }],
  OrderItem: [
    {
      Id: LINE,
      OrderId: ORDER,
      PricebookEntryId: PRICE,
      Quantity: 2,
      UnitPrice: 9,
      ListPrice: 10,
    },
  ],
};

/** The target org, which holds the product's price at `heldAt`, and its standard price, when given. */
function targetOrg(heldAt?: number, standard?: number) {
  const held = new Map<string, Record<string, unknown>>();
  if (heldAt !== undefined) {
    held.set(HELD_PRICE, { Pricebook2Id: BOOK, Product2Id: WIDGET, UnitPrice: heldAt });
  }
  const sent: Record<string, Array<Record<string, unknown>>> = {};
  let next = 100;
  const insert = async (
    object: string,
    records: Record<string, unknown>[],
  ): Promise<OperationOutcome[]> =>
    records.map((record) => {
      (sent[object] ??= []).push(record);
      const stored = { ...record };
      if (object === 'PricebookEntry') {
        const same = [...held].find(([, row]) => row['Product2Id'] === record['Product2Id']);
        if (same) {
          const refusal =
            'DUPLICATE_VALUE: This price definition already exists in this price book';
          return { success: false, errors: [refusal], existingId: same[0] };
        }
        if (record['UseStandardPrice'] === true && record['UnitPrice'] !== standard) {
          const refusal = 'FIELD_INTEGRITY_EXCEPTION: field integrity exception';
          return { success: false, errors: [refusal] };
        }
      }
      if (object === 'OrderItem') {
        const price = held.get(String(record['PricebookEntryId']));
        if (!price) return { success: false, errors: ['INVALID_CROSS_REFERENCE_KEY'] };
        const listed = record['ListPrice'];
        if (listed !== undefined && listed !== price['UnitPrice']) {
          return {
            success: false,
            errors: [
              'FIELD_INTEGRITY_EXCEPTION: An Order Product must have the same List Price as the ' +
                'related Price Book Entry.: List Price [ListPrice]',
            ],
          };
        }
        stored['ListPrice'] = price['UnitPrice'];
      }
      const id = `${object.slice(0, 3)}000000000${next++}AAA`;
      held.set(id, stored);
      return { success: true, errors: [], id };
    });
  /** What it answers of its catalog: its standard price book, and the standard price in it. */
  const records = async (soql: string): Promise<Array<Record<string, unknown>>> => {
    if (soql.includes('IsStandard')) return [{ Id: STANDARD_BOOK }];
    return standard !== undefined && soql.includes(STANDARD_BOOK)
      ? [{ Id: '01u0000000000S1AAA', Product2Id: WIDGET, UnitPrice: standard }]
      : [];
  };
  return { held, sent, insert, records };
}

const objectConfig = (objectApiName: string, insertOrder: number): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
});

const CONFIG: SyncConfig = {
  id: 'config-list-prices',
  name: 'Orders',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: ['PricebookEntry', 'Order', 'OrderItem'].map(objectConfig),
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function orchestrator(target: ReturnType<typeof targetOrg>, rows = SOURCE_ROWS) {
  const unused = async (): Promise<OperationOutcome[]> => [];
  const describeTargetFields = async (object: string) => DESCRIBES[object];
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: target.insert,
      update: unused,
      upsert: unused,
      delete: unused,
      describeTargetFields,
      refusalReads: { records: target.records },
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) => rows[objectApiName].map((row) => ({ ...row })),
    queryTarget: async () => [],
    findInTarget: async () => new Map(),
    describeTargetFields,
  });
}

describe('SyncOrchestrator — the list price of an order line', () => {
  it('writes the line without it on a price the target holds at another amount, and says so', async () => {
    // Run for real, the order went in without its line, refused for a list
    // price of 10 on a price of 12.
    const target = targetOrg(12);

    const result = await orchestrator(target).execute(CONFIG);

    expect(result.objectResults.map((r) => [r.objectApiName, r.success, r.failed])).toEqual([
      ['PricebookEntry', 0, 0],
      ['Order', 1, 0],
      ['OrderItem', 1, 0],
    ]);
    expect(result.status).toBe('success');
    expect(target.sent['OrderItem']).toEqual([
      expect.objectContaining({ PricebookEntryId: HELD_PRICE, UnitPrice: 9, Quantity: 2 }),
    ]);
    expect(target.sent['OrderItem'][0]).not.toHaveProperty('ListPrice');
    expect(result.objectResults[2]).toMatchObject({ errors: [], listPricesLeftOut: 1 });
  });

  it('writes the line as read on a price the run writes', async () => {
    const target = targetOrg();

    const result = await orchestrator(target).execute(CONFIG);

    expect(target.sent['OrderItem']).toEqual([
      expect.objectContaining({ ListPrice: 10, UnitPrice: 9, Quantity: 2 }),
    ]);
    expect(result.objectResults[2].success).toBe(1);
    expect(result.objectResults[2]).not.toHaveProperty('listPricesLeftOut');
  });

  it('writes the line without it on a price the run writes at the standard price, 77 there and 10 here', async () => {
    const target = targetOrg(undefined, 77);
    const [price] = SOURCE_ROWS['PricebookEntry'];

    const result = await orchestrator(target, {
      ...SOURCE_ROWS,
      PricebookEntry: [{ ...price, UseStandardPrice: true }],
    }).execute(CONFIG);

    expect(result.status).toBe('success');
    expect(result.objectResults[0]).toMatchObject({ success: 1, errors: [], pricesAtStandard: 1 });
    expect(result.objectResults[2]).toMatchObject({ success: 1, errors: [], listPricesLeftOut: 1 });
    expect(target.sent['OrderItem'][0]).not.toHaveProperty('ListPrice');
    expect([...target.held.values()].at(-1)).toMatchObject({ UnitPrice: 9, ListPrice: 77 });
  });

  it('says nothing of it in the simulation of an org that holds no price', async () => {
    const simulated = await orchestrator(targetOrg()).simulate(CONFIG);

    expect(simulated.objects[2]).toMatchObject({ insert: 1 });
    expect(simulated.objects[2]).not.toHaveProperty('listPricesLeftOut');
  });
});
