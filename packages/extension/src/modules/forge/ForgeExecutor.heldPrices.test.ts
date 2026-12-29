import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';

import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecutionSummary,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  InsertResult,
} from './ForgeExecutor.js';
import { finishedRunStatus } from './runResult.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An opportunity cloned a second time into the org that holds its products and
 * their prices. Run on a scratch org, the products were linked to the first
 * clone's by the code the org keeps unique; their prices were refused "This
 * price definition already exists in this price book", which names no price;
 * and every line then lacked the price it points at. The clone ended partial,
 * four failures counted, while the platform had given each line the right
 * price from its product. The target here does what that org did.
 */

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const OPPORTUNITY = id('006', 1);
const SOURCE_BOOK = id('01s', 1);
const TARGET_BOOK = id('01s', 2);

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
  Opportunity: [field('Id'), field('Name'), lookup('Pricebook2Id', 'Pricebook2', true)],
  Pricebook2: [field('Id'), field('Name'), field('IsStandard', { createable: false })],
  Product2: [field('Id'), field('Name'), field('Code__c', { unique: true })],
  PricebookEntry: [
    field('Id'),
    lookup('Pricebook2Id', 'Pricebook2', false),
    lookup('Product2Id', 'Product2', false),
    field('CurrencyIsoCode', { type: 'picklist' }),
    field('UnitPrice', { type: 'currency' }),
  ],
  OpportunityLineItem: [
    field('Id'),
    lookup('OpportunityId', 'Opportunity', false),
    lookup('PricebookEntryId', 'PricebookEntry', true),
    lookup('Product2Id', 'Product2', true),
    field('Quantity'),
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

const PREFIX: Record<string, string> = {
  Opportunity: '006',
  Product2: '01t',
  PricebookEntry: '01u',
  OpportunityLineItem: '00k',
  Order: '801',
  OrderItem: '802',
};

const ORDER = id('801', 1);

/** An opportunity of two products, each sold at a price of the standard price book. */
const SOURCE: Record<string, FakeRow[]> = {
  Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Pricebook2Id: SOURCE_BOOK }],
  Pricebook2: [{ Id: SOURCE_BOOK, Name: 'Standard Price Book', IsStandard: true }],
  Product2: [1, 2].map((n) => ({ Id: id('01t', n), Name: `Product ${n}`, Code__c: `C-${n}` })),
  PricebookEntry: [1, 2].map((n) => ({
    Id: id('01u', n),
    Pricebook2Id: SOURCE_BOOK,
    Product2Id: id('01t', n),
    CurrencyIsoCode: 'USD',
    UnitPrice: 100 * n,
  })),
  OpportunityLineItem: [1, 2].map((n) => ({
    Id: id('00k', n),
    OpportunityId: OPPORTUNITY,
    PricebookEntryId: id('01u', n),
    Product2Id: id('01t', n),
    Quantity: n,
  })),
  Order: [{ Id: ORDER, Name: 'Order', Pricebook2Id: SOURCE_BOOK }],
  OrderItem: [1, 2].map((n) => ({
    Id: id('802', n),
    OrderId: ORDER,
    PricebookEntryId: id('01u', n),
    Quantity: n,
    UnitPrice: 90 * n,
    ListPrice: 100 * n,
  })),
};

const node = (objectApiName: string, level: number): ForgeGraphNode => ({
  objectApiName,
  recordCount: 2,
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
  nodes: ['Opportunity', 'Pricebook2', 'Product2', 'PricebookEntry', 'OpportunityLineItem'].map(
    node,
  ),
  edges: [
    edge('Pricebook2', 'Opportunity', 'Pricebook2Id'),
    edge('Pricebook2', 'PricebookEntry', 'Pricebook2Id'),
    edge('Product2', 'PricebookEntry', 'Product2Id'),
    edge('Opportunity', 'OpportunityLineItem', 'OpportunityLineItems'),
    edge('PricebookEntry', 'OpportunityLineItem', 'PricebookEntryId'),
    edge('Product2', 'OpportunityLineItem', 'Product2Id'),
  ],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const ORDER_GRAPH: ForgeGraph = {
  ...GRAPH,
  nodes: ['Order', 'Pricebook2', 'Product2', 'PricebookEntry', 'OrderItem'].map(node),
  edges: [
    edge('Pricebook2', 'Order', 'Pricebook2Id'),
    edge('Pricebook2', 'PricebookEntry', 'Pricebook2Id'),
    edge('Product2', 'PricebookEntry', 'Product2Id'),
    edge('Order', 'OrderItem', 'OrderItems'),
    edge('PricebookEntry', 'OrderItem', 'PricebookEntryId'),
  ],
};

/**
 * The target: it keeps a product's code unique and names the one it holds, and
 * keeps one price per product, price book and currency, naming none. A price
 * sent without its currency goes in in dollars. The source, of `oneCurrency`,
 * has no field for it.
 */
function target(oneCurrency = false) {
  const held: Record<string, FakeRow[]> = {
    Pricebook2: [{ Id: TARGET_BOOK, Name: 'Standard Price Book', IsStandard: true }],
  };
  let next = 900;
  const refusal = (object: string, row: Record<string, unknown>): string | undefined => {
    if (object === 'Product2') {
      const same = held.Product2?.find((product) => product.Code__c === row.Code__c);
      return same
        ? `DUPLICATE_VALUE: duplicate value found: Code__c duplicates value on record with id: ${same.Id}`
        : undefined;
    }
    if (object === 'OrderItem') {
      const price = held.PricebookEntry?.find((p) => p.Id === row.PricebookEntryId);
      if (!price) return 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';
      return row.ListPrice !== undefined && row.ListPrice !== price.UnitPrice
        ? 'FIELD_INTEGRITY_EXCEPTION: An Order Product must have the same List Price as the ' +
            'related Price Book Entry.: List Price [ListPrice]'
        : undefined;
    }
    if (object !== 'PricebookEntry') return undefined;
    const key = ['Pricebook2Id', 'Product2Id', 'CurrencyIsoCode'];
    const sent = { CurrencyIsoCode: 'USD', ...row } as Record<string, unknown>;
    return held.PricebookEntry?.some((price) => key.every((name) => price[name] === sent[name]))
      ? 'DUPLICATE_VALUE: This price definition already exists in this price book'
      : undefined;
  };
  const deps = {
    describeFields: vi.fn(async (org: string, object: string) =>
      (FIELDS[object] ?? [field('Id')]).filter(
        ({ name }) => org !== 'src' || !oneCurrency || name !== 'CurrencyIsoCode',
      ),
    ),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      try {
        return selectRows(org === 'src' ? SOURCE : held, soql);
      } catch {
        return [];
      }
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      rows.map((row): InsertResult => {
        const refused = refusal(object, row);
        if (refused !== undefined) return { id: '', success: false, errors: [refused] };
        const newId = id(PREFIX[object] ?? '000', ++next);
        const given: FakeRow = object === 'PricebookEntry' ? { CurrencyIsoCode: 'USD' } : {};
        (held[object] ??= []).push({ ...given, ...(row as FakeRow), Id: newId });
        return { id: newId, success: true, errors: [] };
      }),
    ),
    updateRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      rows.map((row) => {
        Object.assign(held[object]?.find((r) => r.Id === row.Id) ?? {}, row);
        return { id: String(row.Id), success: true, errors: [] };
      }),
    ),
  } satisfies ForgeExecutorDeps;
  return { deps, held };
}

async function clone(
  deps: ForgeExecutorDeps,
): Promise<{ summary: ExecutionSummary; events: ForgeProgressEvent[] }> {
  const events: ForgeProgressEvent[] = [];
  const summary = await new ForgeExecutor(deps).execute(
    GRAPH,
    'src',
    'tgt',
    (event) => events.push(event),
    { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
  );
  return { summary, events };
}

describe('ForgeExecutor, an opportunity cloned again into the org that holds its prices', () => {
  it('links the prices the org refuses without naming them, and its lines go with their price', async () => {
    const { deps, held } = target();
    const first = await clone(deps);
    expect(finishedRunStatus(first.summary)).toBe('success');
    const prices = (held.PricebookEntry ?? []).map((price) => price.Id);
    expect(prices).toHaveLength(2);

    const again = await clone(deps);

    expect(again.summary.errors).toEqual([]);
    expect(finishedRunStatus(again.summary)).toBe('success');
    // The run's lines are at the prices the org held, and no price is written over.
    expect(held.PricebookEntry).toHaveLength(2);
    expect(held.OpportunityLineItem?.slice(2).map((line) => line.PricebookEntryId)).toEqual(prices);
    expect(deps.updateRecords.mock.calls.map(([, object]) => object)).not.toContain(
      'PricebookEntry',
    );
    // Said linked, and none of the run's: a removal of it leaves them.
    expect(again.summary.existingRecords).toContainEqual(
      expect.objectContaining({ objectApiName: 'PricebookEntry', linked: 2, unidentified: 0 }),
    );
    expect(again.summary.createdByObject?.map((entry) => entry.objectApiName)).not.toContain(
      'PricebookEntry',
    );
  });
});

describe('ForgeExecutor, an order cloned into an org that prices one of its products otherwise', () => {
  /** The clone of the order, into an org that holds the first product at 120 where the source sells it at 100. */
  async function cloneOrder(dryRun = false, { heldIn = 'USD', oneCurrency = false } = {}) {
    const { deps, held } = target(oneCurrency);
    held.Product2 = [{ Id: id('01t', 801), Name: 'Product 1', Code__c: 'C-1' }];
    held.PricebookEntry = [
      {
        Id: id('01u', 801),
        Pricebook2Id: TARGET_BOOK,
        Product2Id: id('01t', 801),
        CurrencyIsoCode: heldIn,
        UnitPrice: 120,
      },
    ];
    const events: ForgeProgressEvent[] = [];
    const summary = await new ForgeExecutor(deps).execute(
      ORDER_GRAPH,
      'src',
      'tgt',
      (event) => events.push(event),
      { rootRecordId: ORDER, rootObjectApiName: 'Order', dryRun },
    );
    const said = events.filter((e) => e.objectName === 'OrderItem').map((e) => e.message);
    return { summary, held, deps, said };
  }

  it('writes the line of that product without its list price, the other as read, and says so', async () => {
    const { summary, held, said } = await cloneOrder();

    expect(summary.errors).toEqual([]);
    expect(finishedRunStatus(summary)).toBe('success');
    const [linked, made] = held.OrderItem ?? [];
    expect(linked).toMatchObject({ PricebookEntryId: id('01u', 801), UnitPrice: 90, Quantity: 1 });
    expect(linked).not.toHaveProperty('ListPrice');
    expect(made).toMatchObject({ UnitPrice: 180, ListPrice: 200 });
    expect(summary.listPricesLeftOut).toBe(1);
    expect(said.at(-1)).toContain(', 1 order product(s) go in without the list price read');
  });

  it('counts that price linked in a dry run, not among the records to insert, its line with it', async () => {
    const { summary, held, deps } = await cloneOrder(true);

    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(held.PricebookEntry).toHaveLength(1);
    expect(summary.existingRecords).toContainEqual(
      expect.objectContaining({ objectApiName: 'PricebookEntry', linked: 1, unidentified: 0 }),
    );
    // One product, one price, the order and its two lines, as the run creates them.
    const real = await cloneOrder();
    expect(summary.wouldInsertCount).toBe(real.summary.successCount);
    expect(summary.listPricesLeftOut).toBe(1);
  });

  it('keeps in a dry run the list price of each line whose price the run would write, at its own amount', async () => {
    const { summary } = await cloneOrder(true, { heldIn: 'EUR' });

    expect(summary.wouldInsertCount).toBe(6);
    expect(summary.listPricesLeftOut).toBeUndefined();
  });

  it('counts to insert a price read without a currency, which the org gives another than its own', async () => {
    // Of an org of one currency, a price names none: the org holds one of the
    // product in euros, and takes this one in dollars.
    const told = { heldIn: 'EUR', oneCurrency: true };
    const { summary } = await cloneOrder(true, told);
    const real = await cloneOrder(false, told);

    expect(real.held.PricebookEntry?.map((price) => price.CurrencyIsoCode)).toEqual([
      'EUR',
      'USD',
      'USD',
    ]);
    expect(finishedRunStatus(real.summary)).toBe('success');
    expect(summary.wouldInsertCount).toBe(real.summary.successCount);
    expect(summary.existingRecords ?? []).not.toContainEqual(
      expect.objectContaining({ objectApiName: 'PricebookEntry' }),
    );
    expect(summary.listPricesLeftOut).toBeUndefined();
  });
});
