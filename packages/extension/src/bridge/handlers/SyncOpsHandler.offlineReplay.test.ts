/**
 * A Sync run the network cut once it had written: through the real
 * orchestrator, writer and offline queue, over a source of two accounts and a
 * contact whose read the network cuts, and a sandbox target. Queued, the run
 * was replayed whole once the org answered again, and its accounts inserted
 * twice.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';
import { SyncOpsHandler } from './SyncOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { OfflineManager } from '../../core/connection/OfflineManager.js';
import { SyncOrchestrator } from '../../modules/sync/SyncOrchestrator.js';
import type { SyncOrchestratorDeps } from '../../modules/sync/SyncOrchestrator.js';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { answeringDeliverability } from '../../test/deliverabilityOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** An in-memory config store, enough for the audit trail and the history. */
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

/** Two sandboxes, the offline queue on, and no retry of a failed read. */
function createDeps(offlineManager: OfflineManager): HandlerDeps {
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
      offlineManager,
    } as unknown as HandlerDeps['infraServices'],
    robustness: {
      ...DEFAULT_ROBUSTNESS_CONFIG,
      retry: { ...DEFAULT_ROBUSTNESS_CONFIG.retry, maxRetries: 0 },
    },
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

const FIELDS: Record<string, Array<Record<string, unknown>>> = {
  Account: [
    { name: 'Id', type: 'id', createable: false, updateable: false },
    { name: 'Name', type: 'string', createable: true, updateable: true },
  ],
  Contact: [
    { name: 'Id', type: 'id', createable: false, updateable: false },
    { name: 'LastName', type: 'string', createable: true, updateable: true },
  ],
};

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** Two accounts and a contact in the source, the contact's read cut by the network, or refused with `refusal`. */
function mockOrgs(refusal?: Error) {
  const accounts = ['Acme', 'Globex'].map((Name, n) => ({
    attributes: { type: 'Account' },
    Id: fakeId('001', n + 1),
    Name,
  }));
  const created: string[] = [];
  const create = vi.fn(async (batch: Array<Record<string, unknown>>) =>
    batch.map((row, n) => {
      created.push(String(row.Name ?? row.LastName));
      return { id: fakeId('001', 900 + created.length + n), success: true, errors: [] };
    }),
  );
  vi.mocked(getJsforceConnection).mockImplementation(
    async (orgId: string) =>
      ({
        query: vi.fn(async (soql: string) => {
          if (soql.startsWith('SELECT COUNT()')) {
            return { done: true, totalSize: soql.includes('IsPersonAccount') ? 0 : 2 };
          }
          if (orgId === 'src-org' && /^SELECT Id, Name\b.* FROM Account/.test(soql)) {
            return { done: true, totalSize: accounts.length, records: accounts };
          }
          if (orgId === 'src-org' && /^SELECT Id, LastName\b.* FROM Contact/.test(soql)) {
            throw refusal ?? Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
          }
          return { done: true, totalSize: 0, records: [] };
        }),
        queryMore: vi.fn(),
        describe: vi.fn(async (name: string) => ({ name, fields: FIELDS[name] ?? [] })),
        sobject: vi.fn(() => ({ create, upsert: vi.fn(), update: vi.fn(), destroy: vi.fn() })),
        request: vi.fn(
          answeringDeliverability('withheld', async () =>
            orgId === 'tgt-org' ? { DataStorageMB: { Max: 500, Remaining: 400 } } : {},
          ).request,
        ),
        limitInfo: undefined,
      }) as never,
  );
  return { created };
}

const object = (objectApiName: string, insertOrder: number): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  batchSize: 200,
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  insertOrder,
});

function config(): SyncConfig {
  return {
    id: 'cfg-cut',
    name: 'accounts and contacts',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [object('Account', 0), object('Contact', 1)],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

describe('a Sync run the network cut once it had written', () => {
  let dir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-offline-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is not queued for a replay, which would write its first objects again', async () => {
    const store = memoryConfigStore();
    const offlineManager = new OfflineManager(store);
    const deps = { ...createDeps(offlineManager), configStore: store };
    const handler = new SyncOpsHandler(deps);
    handler.setTargetAutomation(QUIET_TARGET);
    handler.setRunCreations(nodeSyncRunCreations(dir));
    const { created } = mockOrgs();

    await handler.handle(
      inboundRequest({
        id: 'run-cut',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: config() },
      } as BaseMessage),
    );
    await vi.waitFor(() =>
      expect(
        vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.some(([m]) => (m as BaseMessage).type === 'operation:failed'),
      ).toBe(true),
    );

    expect(created).toEqual(['Acme', 'Globex']);
    expect(offlineManager.getQueueSize()).toBe(0);
    const failed = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: { error?: string } })
      .find((m) => m.type === 'operation:failed');
    expect(failed?.payload.error).toContain(
      'It is not run again by itself once the org answers: some of its records may already be in ' +
        'the target.',
    );
    // The page settles its run on this one, and words it in its language.
    const error = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .find((m) => m.type === 'sync:error');
    expect(error?.correlationId).toBe('run-cut');
    expect(error?.payload).toMatchObject({ message: 'read ECONNRESET', wroteBeforeCut: true });
  });

  /** Run the configuration, its last object read answered `refusal`, and return what the page is sent of it. */
  async function errorOfRun(refusal: Error, of: SyncConfig = config()) {
    const store = memoryConfigStore();
    const deps = { ...createDeps(new OfflineManager(store)), configStore: store };
    const handler = new SyncOpsHandler(deps);
    handler.setTargetAutomation(QUIET_TARGET);
    handler.setRunCreations(nodeSyncRunCreations(dir));
    mockOrgs(refusal);
    await handler.handle(
      inboundRequest({
        id: 'run-refused',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: of },
      } as BaseMessage),
    );
    const sent = (): Array<BaseMessage & { payload: Record<string, unknown> }> =>
      vi.mocked(deps.broker.postToWebview).mock.calls.map(([m]) => m as never);
    await vi.waitFor(() => expect(sent().map(({ type }) => type)).toContain('operation:failed'));
    return sent().find(({ type }) => type === 'sync:error')?.payload;
  }
  const spent = () =>
    Object.assign(new Error('TotalRequests Limit exceeded.'), {
      errorCode: 'REQUEST_LIMIT_EXCEEDED',
    });

  it('sends the page what it had written by then, object by object, and the run its removal reads, when the org refuses its last object', async () => {
    const payload = await errorOfRun(spent());

    expect(payload).not.toHaveProperty('wroteBeforeCut');
    expect(payload).toMatchObject({
      message: expect.stringContaining('TotalRequests Limit exceeded.'),
      result: {
        operationId: 'run-refused',
        status: 'failure',
        totalSuccess: 2,
        objectResults: [
          { objectApiName: 'Account', success: 2, failed: 0 },
          { objectApiName: 'Contact', success: 0, failed: 1 },
        ],
        created: { runId: 'run-refused' },
      },
    });
  });

  it('sends the page no result of a run the org refused before its first write', async () => {
    const payload = await errorOfRun(spent(), {
      ...config(),
      objects: [object('Contact', 0), object('Account', 1)],
    });

    expect(payload?.message).toContain('TotalRequests Limit exceeded.');
    expect(payload).not.toHaveProperty('result');
  });
});
