/**
 * What a Sync run says of itself while it writes, through the real
 * orchestrator, writer and gate: the object under way, its place among the
 * run's, and how many of its records went.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, OperationProgress, SyncConfig } from '@sandforge/shared';
import { SyncOpsHandler } from './SyncOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { SyncOrchestrator } from '../../modules/sync/SyncOrchestrator.js';
import type { SyncOrchestratorDeps } from '../../modules/sync/SyncOrchestrator.js';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { answeringDeliverability } from '../../test/deliverabilityOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** An in-memory config store, enough for the audit trail. */
function memoryConfigStore(): HandlerDeps['configStore'] {
  const data = new Map<string, { value: unknown; category: string }>();
  return {
    get: (key: string) => data.get(key)?.value,
    set: (key: string, value: unknown, category = 'default') => {
      data.set(key, { value: JSON.parse(JSON.stringify(value)), category });
    },
    delete: (key: string) => data.delete(key),
    has: (key: string) => data.has(key),
    getByCategory: (category: string) =>
      Object.fromEntries(
        [...data].filter(([, e]) => e.category === category).map(([k, e]) => [k, e.value]),
      ),
    getAllKeys: () => [...data.keys()],
    clearCategory: vi.fn(),
    clearAll: vi.fn(),
    initialize: vi.fn(),
  } as unknown as HandlerDeps['configStore'];
}

/** Two sandboxes, and every setting at its default. */
function createDeps(): HandlerDeps {
  let id = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: {
      getOrg: vi.fn(() => ({ orgType: 'Sandbox' })),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: memoryConfigStore(),
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    infraServices: {
      productionGuard: new ProductionGuard(),
    } as unknown as HandlerDeps['infraServices'],
    services: {
      getSandforgeSetting: (_key: string, fallback: unknown) => fallback,
      syncOrchestrator: (d: SyncOrchestratorDeps) => new SyncOrchestrator(d),
    } as unknown as HandlerDeps['services'],
    nextId: () => `out-${++id}`,
  };
}

/** A target whose automation runs nothing on the objects written. */
const QUIET_TARGET = {
  read: async () => ({
    objectsRead: [],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  }),
};

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The records the source holds, per object, with the field each is named by. */
const HELD: Record<string, { prefix: string; rows: number; field: string }> = {
  Account: { prefix: '001', rows: 2, field: 'Name' },
  Contact: { prefix: '003', rows: 5, field: 'LastName' },
};

/** Two sandboxes: a source that holds those records, a target that creates each it is sent. */
function mockOrgs(): void {
  vi.mocked(getJsforceConnection).mockImplementation(
    async (orgId: string) =>
      ({
        query: vi.fn(async (soql: string) => {
          const held = HELD[/ FROM (\w+)/.exec(soql)?.[1] ?? ''];
          if (orgId !== 'src-org' || !held) return { done: true, totalSize: 0, records: [] };
          if (soql.startsWith('SELECT COUNT()')) {
            return { done: true, totalSize: soql.includes('IsPersonAccount') ? 0 : held.rows };
          }
          const records = Array.from({ length: held.rows }, (_, n) => ({
            Id: fakeId(held.prefix, n + 1),
            [held.field]: `Doe ${n}`,
          }));
          return { done: true, totalSize: held.rows, records };
        }),
        queryMore: vi.fn(),
        describe: vi.fn(async (name: string) => ({
          name,
          fields: [
            { name: 'Id', type: 'id', createable: false, updateable: false },
            ...(HELD[name]
              ? [{ name: HELD[name].field, type: 'string', createable: true, updateable: true }]
              : []),
          ],
        })),
        sobject: vi.fn((name: string) => ({
          create: vi.fn(async (batch: unknown[]) =>
            batch.map((_, n) => ({
              id: fakeId(HELD[name].prefix, 900 + n),
              success: true,
              errors: [],
            })),
          ),
        })),
        request: vi.fn(
          answeringDeliverability('withheld', async () =>
            orgId === 'tgt-org' ? { DataStorageMB: { Max: 500, Remaining: 400 } } : {},
          ).request,
        ),
        limitInfo: undefined,
      }) as never,
  );
}

const CONFIG: SyncConfig = {
  id: 'cfg-progress',
  name: 'accounts and contacts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: ['Account', 'Contact'].map((objectApiName, insertOrder) => ({
    objectApiName,
    operation: 'insert' as const,
    batchSize: 200,
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    insertOrder,
  })),
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

describe('the progress of a Sync run from the panel', () => {
  let dir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-progress-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('names each object under way, its place, and how many of its records went, of those counted', async () => {
    // Under two hundred records an object goes in calls the run said nothing
    // of: a page that followed it had nothing to show until the end.
    mockOrgs();
    const deps = createDeps();
    const handler = new SyncOpsHandler(deps);
    handler.setTargetAutomation(QUIET_TARGET);
    handler.setRunCreations(nodeSyncRunCreations(dir));
    const messages = (): BaseMessage[] =>
      vi.mocked(deps.broker.postToWebview).mock.calls.map(([m]) => m as BaseMessage);

    await handler.handle(
      inboundRequest({
        id: 'run-1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: CONFIG },
      } as BaseMessage),
    );
    await vi.waitFor(() =>
      expect(messages().map(({ type }) => type)).toContain('sync:execute:response'),
    );

    const said = messages().filter((m): m is OperationProgress => m.type === 'operation:progress');
    expect(said.every(({ payload }) => payload.operationId === 'run-1')).toBe(true);
    expect(said.flatMap(({ payload }) => payload.object ?? [])).toEqual([
      { apiName: 'Account', at: 1, of: 2, sent: 0, rows: 2 },
      { apiName: 'Account', at: 1, of: 2, sent: 2, rows: 2 },
      { apiName: 'Contact', at: 2, of: 2, sent: 0, rows: 5 },
      { apiName: 'Contact', at: 2, of: 2, sent: 5, rows: 5 },
    ]);
    // The share the bar draws goes no further than the run said, then ends whole.
    expect(said.map(({ payload }) => payload.percentage)).toEqual([10, 10, 10, 10, 10, 100]);
  });
});
