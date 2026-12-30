import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';

import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import {
  AT_THE_TARGETS,
  FOLLOWED,
  FollowingPricesTarget,
  ORDER,
  followingPricesSource,
} from '../../test/followingPrices.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  InsertResult,
} from './ForgeExecutor.js';
import { finishedRunStatus } from './runResult.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An order cloned with its catalog into an org that holds part of it at
 * amounts of its own. Run on a real one, each price that uses the standard
 * price was refused at the amount read, "field integrity exception", and the
 * line sold at it with it, both counted written by the dry run.
 */

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  ...overrides,
});
const lookup = (name: string, to: string, nillable: boolean): FieldInfo =>
  field(name, { isReference: true, referenceTo: [to], nillable });

const FIELDS: Record<string, FieldInfo[]> = {
  Pricebook2: [field('Id'), field('Name'), field('IsStandard', { createable: false })],
  Product2: [field('Id'), field('Name'), field('Code__c', { unique: true })],
  PricebookEntry: [
    field('Id'),
    lookup('Pricebook2Id', 'Pricebook2', false),
    lookup('Product2Id', 'Product2', false),
    field('CurrencyIsoCode', { type: 'picklist' }),
    field('UnitPrice', { type: 'currency' }),
    field('UseStandardPrice', { type: 'boolean' }),
    field('IsActive', { type: 'boolean' }),
  ],
  Order: [field('Id'), field('Name'), lookup('Pricebook2Id', 'Pricebook2', true)],
  OrderItem: [
    field('Id'),
    lookup('OrderId', 'Order', false),
    lookup('PricebookEntryId', 'PricebookEntry', false),
    field('Quantity'),
    field('UnitPrice', { type: 'currency' }),
    field('ListPrice', { type: 'currency' }),
  ],
};

const node = (objectApiName: string, level: number): ForgeGraphNode => ({
  objectApiName,
  recordCount: 5,
  fieldCount: 4,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 3,
  estimatedSizeMB: 0,
  estimatedApiCalls: 1,
  batchStrategy: 'rest',
});

const edge = (parent: string, child: string, relationshipName: string): ForgeGraphEdge => ({
  sourceObject: parent,
  targetObject: child,
  relationshipName,
  type: 'lookup',
});

const GRAPH: ForgeGraph = {
  nodes: ['Order', 'Pricebook2', 'Product2', 'PricebookEntry', 'OrderItem'].map(node),
  edges: [
    edge('Pricebook2', 'Order', 'Pricebook2Id'),
    edge('Pricebook2', 'PricebookEntry', 'Pricebook2Id'),
    edge('Product2', 'PricebookEntry', 'Product2Id'),
    edge('Order', 'OrderItem', 'OrderItems'),
    edge('PricebookEntry', 'OrderItem', 'PricebookEntryId'),
  ],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** The clone of the order; `closed` is a target whose user may not read the amount of a price. */
async function cloneOrder({ dryRun = false, closed = false } = {}) {
  const source = followingPricesSource();
  const target = new FollowingPricesTarget();
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [field('Id')]),
    queryRecords: vi.fn(async (org: string, soql: string): Promise<FakeRow[]> => {
      if (org !== 'src') {
        if (closed && soql.includes('UnitPrice')) throw new Error('INSUFFICIENT_ACCESS');
        return target.query(soql);
      }
      try {
        return selectRows(source, soql);
      } catch {
        return [];
      }
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      rows.map((row): InsertResult => {
        const answer = target.create(object, row);
        return 'id' in answer
          ? { id: answer.id, success: true, errors: [] }
          : { id: '', success: false, errors: [answer.refused] };
      }),
    ),
    updateRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
      rows.map((row) => ({ id: String(row.Id), success: true, errors: [] })),
    ),
  } satisfies ForgeExecutorDeps;
  const events: ForgeProgressEvent[] = [];
  const summary = await new ForgeExecutor(deps).execute(
    GRAPH,
    'src',
    'tgt',
    (event) => events.push(event),
    { rootRecordId: ORDER, rootObjectApiName: 'Order', dryRun },
  );
  const saidOf = (object: string) =>
    events.filter((e) => e.objectName === object).map((e) => e.message);
  return { summary, target, deps, saidOf };
}

describe('ForgeExecutor, an order whose prices use the standard price, into an org that has its own', () => {
  it('writes each at the amount the target holds that price at, says how many, and writes the lines sold at them', async () => {
    const { summary, target, saidOf } = await cloneOrder();

    expect(target.followed()).toEqual(FOLLOWED);
    expect(summary.errors).toEqual([]);
    expect(finishedRunStatus(summary)).toBe('success');
    expect(target.lines()).toEqual([
      [11, 77],
      [21, 20],
      [31, 33],
      [41, 48],
      [51, 50],
    ]);
    expect(summary.pricesAtStandard).toBe(AT_THE_TARGETS);
    expect(saidOf('PricebookEntry').at(-1)).toContain(
      `, ${AT_THE_TARGETS} price(s) that use the standard price (UseStandardPrice) go in at the ` +
        'amount the target org holds it at',
    );
  });

  it('counts the same in a dry run, which writes nothing', async () => {
    const { summary, deps, saidOf } = await cloneOrder({ dryRun: true });
    const real = await cloneOrder();

    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(summary.wouldInsertCount).toBe(real.summary.successCount);
    expect(summary.pricesAtStandard).toBe(AT_THE_TARGETS);
    expect(summary.listPricesLeftOut).toBe(real.summary.listPricesLeftOut);
    expect(saidOf('PricebookEntry').at(-1)).toContain(`${AT_THE_TARGETS} price(s) that use the`);
  });

  it.each([false, true])(
    'sends them at the amount read where the target would not say its own, and says why (dry run: %s)',
    async (dryRun) => {
      const { summary, saidOf } = await cloneOrder({ dryRun, closed: true });

      expect(summary.pricesAtStandard).toBeUndefined();
      expect(saidOf('PricebookEntry').join(' ')).toMatch(
        /standard prices the target holds could not be read.*INSUFFICIENT_ACCESS/,
      );
      if (!dryRun) expect(JSON.stringify(summary.errors)).toContain('FIELD_INTEGRITY_EXCEPTION');
    },
  );
});
