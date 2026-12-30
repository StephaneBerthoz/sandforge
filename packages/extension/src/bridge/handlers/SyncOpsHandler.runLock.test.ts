/**
 * A start of a saved configuration while another run of it goes on, through
 * the real `SyncOpsHandler` and `SyncOrchestrator`: a schedule falling due as
 * the page runs it, or a second window. Both read the same pairs and created
 * the same new records twice in the target, each saying success.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage, SyncConfig, SyncSimulationResult } from '@sandforge/shared';
import { SyncOpsHandler } from './SyncOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { SyncOrchestrator } from '../../modules/sync/SyncOrchestrator.js';
import type { SyncOrchestratorDeps } from '../../modules/sync/SyncOrchestrator.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { syncRunLockFileOf, syncRunLockIn } from '../../modules/sync/syncRunLock.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** What the tests read of a lock file. */
interface LockFile {
  ranFrom: string;
}

/** The target's Organization Id, which the panel knows it by. */
const TARGET_ID = '00D000000000002AAA';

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

const CONFIG: SyncConfig = {
  id: 'cfg-contacts',
  name: 'Contacts to QA',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [
    {
      objectApiName: 'Account',
      operation: 'insert',
      batchSize: 200,
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      insertOrder: 0,
    },
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

describe('a start of a saved configuration while another run of it goes on', () => {
  let dir: string;
  let deps: HandlerDeps;
  let handler: SyncOpsHandler;
  let create: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-run-lock-'));
    create = vi.fn();
    vi.mocked(getJsforceConnection).mockImplementation(
      async () =>
        ({
          query: vi.fn(async () => ({ done: true, totalSize: 0, records: [] })),
          queryMore: vi.fn(),
          describe: vi.fn(async () => ({
            fields: [{ name: 'Name', type: 'string', createable: true, updateable: true }],
          })),
          sobject: vi.fn(() => ({ create, update: vi.fn(), upsert: vi.fn(), destroy: vi.fn() })),
          request: vi.fn(async () => ({ DataStorageMB: { Max: 5, Remaining: 4 } })),
          limitInfo: undefined,
        }) as never,
    );
    let id = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn(() => ({ orgType: 'Sandbox', orgId: TARGET_ID })),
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
    handler = new SyncOpsHandler(deps);
    handler.setRunCreations(nodeSyncRunCreations(dir));
    new SyncConfigStore(deps.configStore).save(CONFIG);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** The other run: another window's, or the page's, holding the lock until it is let go. */
  function otherRun(): () => void {
    const taken = syncRunLockIn({
      storagePath: dir,
      ranFrom: 'editor',
      target: TARGET_ID,
      isSaved: () => true,
      log: () => undefined,
    })(CONFIG);
    if (taken === undefined || !('release' in taken)) throw new Error('the lock was not taken');
    return taken.release;
  }

  it('answers a schedule under the code it records as skipped, writes nothing, and is recorded as stopped', async () => {
    const release = otherRun();

    const result = await handler.executeScheduled(CONFIG);

    release();
    expect(result).toMatchObject({
      status: 'failure',
      refusedCode: 'SYNC_ALREADY_RUNNING',
      error: expect.stringContaining('"Contacts to QA" is already running into this org'),
    });
    expect(create).not.toHaveBeenCalled();
    expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
      expect.objectContaining({
        action: 'sync_execute',
        outcome: 'stopped',
        details: expect.objectContaining({ code: 'SYNC_ALREADY_RUNNING' }),
      }),
    ]);
  });

  it('says a run a pipeline of the command line makes runs there', async () => {
    const lockFile = syncRunLockFileOf(dir, CONFIG.id, TARGET_ID);
    const seen: string[] = [];
    deps.services = {
      ...deps.services,
      runsFrom: 'commandLine',
      syncOrchestrator: (d: SyncOrchestratorDeps) => {
        const taken = d.runLock?.(CONFIG);
        seen.push(String((JSON.parse(readFileSync(lockFile, 'utf8')) as LockFile).ranFrom));
        if (taken !== undefined && 'release' in taken) taken.release();
        return new SyncOrchestrator(d);
      },
    } as unknown as HandlerDeps['services'];

    await handler.executeScheduled(CONFIG, 'pipeline');

    expect(seen).toEqual(['commandLine']);
  });

  it('says it beside a simulation, which goes on all the same', async () => {
    const simulate = async (id: string) => {
      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(
        inboundRequest({
          id,
          type: 'sync:simulate',
          timestamp: Date.now(),
          payload: { config: CONFIG },
        } as BaseMessage),
      );
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload?: SyncSimulationResult })
        .find((m) => m.type === 'sync:simulate:response')?.payload;
    };
    const release = otherRun();

    expect(await simulate('page-1')).toMatchObject({
      runningNow: { startedAt: expect.stringMatching(/^\d{4}-/), from: 'editor' },
      objects: [expect.objectContaining({ objectApiName: 'Account' })],
    });
    release();

    const after = await simulate('page-2');
    expect(after?.objects).toHaveLength(1);
    expect(after?.runningNow).toBeUndefined();
  });

  it('keeps the Organization Ids its orgs answer with, not those they were registered with', async () => {
    const ANSWERS = '00D000000000009AAA';
    deps.sandboxRefreshes = {
      organizationIdOf: () => ANSWERS,
      refreshesOf: () => [],
    } as unknown as HandlerDeps['sandboxRefreshes'];
    const runs = nodeSyncRunCreations(dir);
    const kept = vi.spyOn(runs, 'recorder');
    handler.setRunCreations(runs);

    await handler.executeScheduled(CONFIG);

    expect(kept).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sourceOrgId: 'src-org',
        sourceOrganizationId: ANSWERS,
        targetOrgId: 'tgt-org',
        targetOrganizationId: ANSWERS,
      }),
    );
    // And is held off by a run into the org it answers as, whoever made it.
    const taken = syncRunLockIn({
      storagePath: dir,
      ranFrom: 'commandLine',
      target: ANSWERS,
      isSaved: () => true,
      log: () => undefined,
    })(CONFIG);
    if (taken === undefined || !('release' in taken)) throw new Error('the lock was not taken');
    const second = await handler.executeScheduled(CONFIG);
    taken.release();
    expect(second).toMatchObject({ refusedCode: 'SYNC_ALREADY_RUNNING' });
  });

  it('refuses a run from the page under its code, and runs once the other has ended', async () => {
    const run = async (id: string): Promise<string[]> => {
      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(
        inboundRequest({
          id,
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: CONFIG },
        } as BaseMessage),
      );
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload?: { code?: string } })
        .filter((m) => m.type === 'sync:error' || m.type === 'sync:execute:response')
        .map((m) => (m.type === 'sync:error' ? String(m.payload?.code) : m.type));
    };
    const release = otherRun();

    expect(await run('page-1')).toEqual(['SYNC_ALREADY_RUNNING']);
    release();

    expect(await run('page-2')).toEqual(['sync:execute:response']);
  });
});
