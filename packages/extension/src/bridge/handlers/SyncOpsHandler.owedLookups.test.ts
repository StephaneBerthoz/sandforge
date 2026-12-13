/**
 * The update a Sync run of the panel sets the lookups an earlier run left
 * owed with (`owedLookups`), through the real `SyncOpsHandler`, the writer it
 * builds and the `DataSync` it hands the run: asked to send each row once,
 * the handler's writer never sends again a row the target could not lock.
 * Sent again after the lock's wait, a pause or a hand edit meanwhile, the
 * lookup went over a value set by hand. The harness is the delta runs'
 * (`SyncOpsHandler.delta.test.ts`), the engine standing in for the run.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, SyncConfig, SyncExecutionResult } from '@sandforge/shared';
import { SyncOpsHandler } from './SyncOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { SyncOrchestrator } from '../../modules/sync/SyncOrchestrator.js';
import type { SyncOrchestratorDeps } from '../../modules/sync/SyncOrchestrator.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** An in-memory config store, enough for the configurations, the audit trail and the history. */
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

function createDeps(orgType = 'Sandbox'): HandlerDeps {
  let id = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: {
      getOrg: vi.fn(() => ({ orgType })),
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
      syncOrchestrator: (d: SyncOrchestratorDeps) => probe.engine(d),
    } as unknown as HandlerDeps['services'],
    nextId: () => `out-${++id}`,
  };
}

/** A saved delta configuration of one Account upsert on an External ID. */
function deltaConfig(extra: Partial<SyncConfig> = {}): SyncConfig {
  return {
    id: 'cfg-delta',
    name: 'delta',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'delta',
    propagateDeletes: true,
    objects: [
      {
        objectApiName: 'Account',
        operation: 'upsert',
        externalIdField: 'Ext_Id__c',
        batchSize: 200,
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        insertOrder: 0,
        where: "Type = 'Customer'",
      },
    ],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...extra,
  };
}

const ACCOUNT_FIELDS = [
  { name: 'Id', type: 'id', createable: false, updateable: false },
  { name: 'Name', type: 'string', createable: true, updateable: true },
  { name: 'Ext_Id__c', type: 'string', createable: true, updateable: true },
  { name: 'Type', type: 'picklist', createable: true, updateable: true },
];

interface SourceRow {
  Id: string;
  Name: string;
  Ext_Id__c: string;
  Type: string;
  SystemModstamp: string;
  IsDeleted?: boolean;
}

/**
 * The two orgs: every query each is asked, with whether it read the recycle
 * bin, and the writes the target took.
 */
function mockOrgs(source: SourceRow[]) {
  const asked: Record<string, Array<{ soql: string; scanAll: boolean }>> = {
    'src-org': [],
    'tgt-org': [],
  };
  const target = new Map<string, Record<string, unknown>>();
  let next = 1;
  const upsert = vi.fn(async (batch: Array<Record<string, unknown>>, field: string) =>
    batch.map((record) => {
      const held = [...target.values()].find((r) => r[field] === record[field]);
      if (held) {
        Object.assign(held, record);
        return { id: held.Id, success: true, errors: [], created: false };
      }
      const id = `001T${next++}`;
      target.set(id, { ...record, Id: id });
      return { id, success: true, errors: [], created: true };
    }),
  );
  const destroy = vi.fn(async (ids: string[]) =>
    ids.map((id) => {
      target.delete(id);
      return { id, success: true, errors: [] };
    }),
  );
  /** The bound a statement reads from, as the records' ISO stamps compare. */
  const boundOf = (soql: string): string | undefined => {
    const bound = /SystemModstamp > (\S+)/.exec(soql)?.[1];
    return bound ? new Date(bound).toISOString() : undefined;
  };
  vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
    const query = vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
      const scanAll = options?.scanAll === true;
      asked[orgId].push({ soql, scanAll });
      // Who the run reads the source as: a user with View All Data.
      if (soql.includes('FROM UserPermissionAccess')) {
        return { done: true, records: [{ PermissionsViewAllData: true }] };
      }
      if (orgId === 'tgt-org') {
        const keys = [...soql.matchAll(/'([^']+)'/g)].map((m) => m[1]);
        return {
          done: true,
          records: [...target.values()].filter((r) => keys.includes(String(r.Ext_Id__c))),
        };
      }
      if (soql.startsWith('SELECT SystemModstamp')) {
        const latest = source
          .filter((r) => !r.IsDeleted)
          .map((r) => r.SystemModstamp)
          .sort()
          .at(-1);
        // As the org writes it.
        return {
          done: true,
          records: latest ? [{ SystemModstamp: latest.replace('Z', '+0000') }] : [],
        };
      }
      const bound = boundOf(soql);
      const rows = source
        .filter((r) => (scanAll ? r.IsDeleted === true : !r.IsDeleted))
        .filter((r) => !bound || r.SystemModstamp > bound)
        .filter((r) => !soql.includes("Type = 'Customer'") || r.Type === 'Customer');
      // What the run counts before its first write: the rows its read
      // returns; the org holds no person account.
      if (soql.startsWith('SELECT COUNT()')) {
        return {
          done: true,
          totalSize: soql.includes('IsPersonAccount') ? 0 : rows.length,
          records: [],
        };
      }
      if (soql.startsWith('SELECT Ext_Id__c FROM Account WHERE Ext_Id__c IN')) {
        const keys = [...soql.matchAll(/'([^']+)'/g)].map((m) => m[1]);
        return {
          done: true,
          records: source.filter((r) => !r.IsDeleted && keys.includes(r.Ext_Id__c)),
        };
      }
      return { done: true, records: rows.map((r) => ({ attributes: { type: 'Account' }, ...r })) };
    });
    return {
      query,
      queryMore: vi.fn(),
      describe: vi.fn(async () => ({ fields: ACCOUNT_FIELDS })),
      sobject: vi.fn(() => ({ upsert, destroy, create: vi.fn(), update: probe.update })),
      // The limits the run's gate reads: room for every record.
      request: vi.fn(async () => ({ DataStorageMB: { Max: 5, Remaining: 4 } })),
      limitInfo: undefined,
    } as never;
  });
  /** What the source was asked beside the counts the run's gate takes. */
  const reads = (orgId: string): Array<{ soql: string; scanAll: boolean }> =>
    asked[orgId].filter(
      (q) => !q.soql.startsWith('SELECT COUNT()') && !q.soql.includes('FROM UserPermissionAccess'),
    );
  return { asked, reads, target, upsert, destroy };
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

/** Every message the handler posted, of one type. */
function posted(
  deps: HandlerDeps,
  type: string,
): Array<BaseMessage & { payload: Record<string, unknown>; correlationId?: string }> {
  return vi
    .mocked(deps.broker.postToWebview)
    .mock.calls.map(
      ([m]) => m as BaseMessage & { payload: Record<string, unknown>; correlationId?: string },
    )
    .filter((m) => m.type === type);
}

function run(handler: SyncOpsHandler, id: string, config: SyncConfig): Promise<boolean> {
  return handler.handle(
    inboundRequest({
      id,
      type: 'sync:execute',
      timestamp: Date.now(),
      payload: { config },
    } as BaseMessage),
  );
}

/** The source: three customers stamped this morning by the org. */
function sourceRows(): SourceRow[] {
  return [
    {
      Id: '001S1',
      Name: 'Acme',
      Ext_Id__c: 'K-1',
      Type: 'Customer',
      SystemModstamp: '2026-10-13T08:00:00.000Z',
    },
    {
      Id: '001S2',
      Name: 'Globex',
      Ext_Id__c: 'K-2',
      Type: 'Customer',
      SystemModstamp: '2026-10-13T08:30:00.000Z',
    },
    {
      Id: '001S3',
      Name: 'Initech',
      Ext_Id__c: 'K-3',
      Type: 'Customer',
      SystemModstamp: '2026-10-13T09:00:00.000Z',
    },
  ];
}

import { SyncRunLinks } from '../../modules/sync/syncRowPreparation.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = fakeId('001', 901);
const PARENT = fakeId('003', 1);
const COPY = fakeId('003', 901);

/** The target's update, which could not lock its row the first time; and the engine's run. */
const probe = {
  calls: [] as number[],
  lockFirst: true,
  run: async (_deps: SyncOrchestratorDeps, _config: SyncConfig): Promise<SyncExecutionResult> => {
    throw new Error('no run set');
  },
  engine: (deps: SyncOrchestratorDeps): SyncOrchestrator =>
    ({ execute: (config: SyncConfig) => probe.run(deps, config) }) as unknown as SyncOrchestrator,
  update: async (batch: Array<Record<string, unknown>>) => {
    probe.calls.push(batch.length);
    if (probe.lockFirst) {
      probe.lockFirst = false;
      return batch.map(() => ({
        success: false,
        errors: [
          {
            statusCode: 'UNABLE_TO_LOCK_ROW',
            message: 'unable to obtain exclusive access to this record',
          },
        ],
      }));
    }
    return batch.map((row) => ({ id: row.Id, success: true, errors: [] }));
  },
};

describe('sync:execute — the update that sets the lookups an earlier run left owed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
  });

  it('sends a row asked once a single time through the panel’s writer, where an ordinary update sends it again after a lock', async () => {
    const deps = createDeps();
    const handler = new SyncOpsHandler(deps);
    handler.setTargetAutomation(QUIET_TARGET);
    new SyncConfigStore(deps.configStore).save(deltaConfig());
    mockOrgs(sourceRows());
    const seen: Record<
      string,
      {
        calls: number[];
        answer: Awaited<ReturnType<SyncOrchestratorDeps['dataSync']['setLookups']>>;
      }
    > = {};
    probe.run = async (engineDeps, config) => {
      const links = new SyncRunLinks(new Map([[PARENT.slice(0, 15), COPY]]));
      for (const [label, options] of [
        ['once', { sendOnce: true }],
        ['ordinary', undefined],
      ] as const) {
        probe.calls.length = 0;
        probe.lockFirst = true;
        const answer = await engineDeps.dataSync.setLookups(
          { objectApiName: 'Account', batchSize: 200 },
          [{ id: ACCOUNT, field: 'Primary_Contact__c', parent: PARENT }],
          links,
          false,
          options,
        );
        seen[label] = { calls: [...probe.calls], answer };
      }
      return {
        configId: config.id,
        operationId: 'op-owed',
        status: 'success',
        objectResults: [],
        totalProcessed: 0,
        totalSuccess: 0,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: new Date().toISOString(),
      };
    };

    await run(handler, 'run-owed', deltaConfig());

    expect(posted(deps, 'sync:error')).toEqual([]);
    // Once: the lock answered, never sent again, kept owed with the org's words.
    expect(seen.once.calls).toEqual([1]);
    expect(seen.once.answer.set).toBeUndefined();
    expect(seen.once.answer.leftOut).toEqual([
      expect.objectContaining({
        reason: 'notSet',
        refusal: expect.stringContaining('UNABLE_TO_LOCK_ROW'),
      }),
    ]);
    // Ordinary: the locked row sent again, and set.
    expect(seen.ordinary.calls).toEqual([1, 1]);
    expect(seen.ordinary.answer.set).toEqual({ records: 1, fields: ['Primary_Contact__c'] });
  }, 120_000);
});
