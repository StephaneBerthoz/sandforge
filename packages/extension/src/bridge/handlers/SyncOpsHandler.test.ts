import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SyncOpsHandler } from './SyncOpsHandler.js';
import { SENT_TWICE, SENT_TWICE_MESSAGE } from './sentTwice.js';
import { withTheWayOut } from './stoppedRunEnd.js';
import { ExecutionHandler } from './ExecutionHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { BaseMessage } from '@sandforge/shared';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ErrorResolver } from '../../modules/ai/ErrorResolver.js';
import type { AIProvider } from '../../modules/ai/ErrorResolver.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../modules/sync/DataSync.js', () => ({
  DataSync: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('../../modules/sync/ConflictResolver.js', () => ({
  ConflictResolver: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
// The field-type check reads which fields a write sends as read from the
// module itself: only the service the run is handed is stubbed.
vi.mock('../../modules/sync/FieldMapping.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/FieldMapping.js')>()),
  FieldMappingService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('../../modules/sync/TransformPipeline.js', () => ({
  TransformPipeline: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/BulkDataWriter.js')>()),
  BulkDataWriter: vi.fn(),
}));
vi.mock('../../modules/sync/SyncOrchestrator.js', () => ({
  SyncOrchestrator: vi.fn().mockImplementation(function () {
    return {
      execute: vi.fn().mockResolvedValue({ status: 'completed' }),
    };
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BulkDataWriter } from '../../modules/sync/BulkDataWriter.js';
import { DataSync } from '../../modules/sync/DataSync.js';
import type { DataSyncDeps } from '../../modules/sync/DataSync.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { OfflineManager } from '../../core/connection/OfflineManager.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { ProductionGuardOptions } from '../../core/precheck/ProductionGuard.js';
import { SyncHistoryStore } from '../../modules/sync/SyncHistoryStore.js';
import { SyncExecutionLogger } from '../../modules/sync/SyncExecutionLogger.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { describesNoField } from '../../core/metadata/describesNoField.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import type { SyncIdMapStore } from '../../modules/sync/SyncIdMap.js';
import { panelWayOut, type EarlierRuns } from '../../modules/sync/earlierRunOpen.js';
import type { TargetByKeyFn } from '../../modules/sync/targetByKey.js';
import type { SyncOrchestratorDeps } from '../../modules/sync/SyncOrchestrator.js';
import { LineageStore } from '../../modules/audit/lineage.js';
import {
  nodeSyncRunCreations,
  type SyncCreationRecorder,
  type SyncRunCreations,
} from '../../modules/sync/SyncRunCreations.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/** In-memory ConfigStore mock with real data tracking. */
function createMockConfigStoreWithData() {
  const data: Record<string, { value: string; category: string }> = {};

  return {
    get: vi.fn(function <T>(key: string): T | undefined {
      const entry = data[key];
      if (!entry) return undefined;
      return JSON.parse(entry.value) as T;
    }),
    set: vi.fn(function <T>(key: string, value: T, category: string): void {
      data[key] = { value: JSON.stringify(value), category };
    }),
    delete: vi.fn(function (key: string): boolean {
      if (!(key in data)) return false;
      delete data[key];
      return true;
    }),
    has: vi.fn(function (key: string): boolean {
      return key in data;
    }),
    getKeysByPrefix: vi.fn(function (prefix: string): string[] {
      return Object.keys(data).filter((k) => k.startsWith(prefix));
    }),
    getByCategory: vi.fn(function (category: string): Record<string, unknown> {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(data)) {
        if (entry.category === category) {
          result[key] = JSON.parse(entry.value);
        }
      }
      return result;
    }),
    getAllKeys: vi.fn(function (): string[] {
      return Object.keys(data);
    }),
    clearCategory: vi.fn(),
    clearAll: vi.fn(),
    initialize: vi.fn(),
  };
}

/**
 * Creates minimal mock deps for SyncOpsHandler tests.
 */
function createMockDeps(): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: createMockConfigStoreWithData() as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    // A run refuses to write without a Production Guard, and the extension
    // always injects one.
    infraServices: {
      productionGuard: new ProductionGuard(),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

/**
 * Minimal sync config that passes the `sync:execute` / `sync:config:save`
 * payload validation (mirrors the webview's shape).
 */
function validSyncConfig(): Record<string, unknown> {
  return {
    id: 'cfg-1',
    name: 'sync-from-ui',
    description: 'test',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [
      {
        objectApiName: 'Account',
        operation: 'insert',
        externalIdField: 'Ext_Id__c',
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
    createdAt: '2026-03-01T00:00:00Z',
    updatedAt: '2026-03-01T00:00:00Z',
  };
}

/**
 * Same shape as {@link validSyncConfig} but with an explicit per-object
 * operation list — used by the Production Guard tests, where the operation a
 * sync really performs is the whole point.
 */
function syncConfigWithObjects(
  objects: Array<{ objectApiName: string; operation: string }>,
): Record<string, unknown> {
  return {
    ...validSyncConfig(),
    objects: objects.map((o, index) => ({
      objectApiName: o.objectApiName,
      operation: o.operation,
      externalIdField: 'Ext_Id__c',
      batchSize: 200,
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      insertOrder: index,
    })),
  };
}

describe('SyncOpsHandler', () => {
  let handler: SyncOpsHandler;
  let deps: HandlerDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    // The describe cache is shared by the whole extension host, so one test's
    // Account describe would otherwise answer the next test's.
    clearDescribeCache();
    deps = createMockDeps();
    handler = new SyncOpsHandler(deps);
  });

  it('returns false for unhandled message types', async () => {
    const msg: InboundRequest = inboundRequest({
      id: '1',
      type: 'unknown:type',
      timestamp: Date.now(),
    });
    const result = await handler.handle(msg);
    expect(result).toBe(false);
  });

  it('returns true for handled message types and response includes correlationId', async () => {
    mockGetConn.mockResolvedValue({
      describeGlobal: vi.fn().mockResolvedValue({ sobjects: [] }),
      limitInfo: undefined,
    } as never);

    const msg: InboundRequest & { payload: { orgId: string } } = inboundRequest({
      id: 'req-sync-1',
      type: 'sync:describe-global',
      timestamp: Date.now(),
      payload: { orgId: 'org-1' },
    });
    const result = await handler.handle(msg);
    expect(result).toBe(true);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    expect(postToWebview).toHaveBeenCalled();

    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      correlationId?: string;
    };
    expect(response.type).toBe('sync:describe-global:response');
    expect(response.correlationId).toBe('req-sync-1');
  });

  describe('operationId cleanup in handleExecute', () => {
    it('calls performanceTracker.complete even when execute throws', async () => {
      const mockComplete = vi.fn();
      const mockStart = vi.fn();

      deps.infraServices = {
        performanceTracker: {
          start: mockStart,
          complete: mockComplete,
        } as unknown as HandlerDeps['infraServices'] extends undefined
          ? never
          : NonNullable<HandlerDeps['infraServices']>['performanceTracker'],
        productionGuard: new ProductionGuard(),
        offlineManager: undefined as unknown as NonNullable<
          HandlerDeps['infraServices']
        >['offlineManager'],
        piiDetector: undefined as unknown as NonNullable<
          HandlerDeps['infraServices']
        >['piiDetector'],
        backgroundRegistry: undefined as unknown as NonNullable<
          HandlerDeps['infraServices']
        >['backgroundRegistry'],
      };

      mockGetConn.mockRejectedValue(new Error('connection failed'));

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: '1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: {
          config: validSyncConfig(),
        },
      });

      await handler.handle(msg);

      // performanceTracker.start was called
      expect(mockStart).toHaveBeenCalledTimes(1);
      // performanceTracker.complete was called via finally block
      expect(mockComplete).toHaveBeenCalledTimes(1);
      // The operationId passed to complete matches the one passed to start
      expect(mockComplete.mock.calls[0][0]).toBe(mockStart.mock.calls[0][0]);
    });

    it('calls performanceTracker.complete on success path via finally', async () => {
      const mockComplete = vi.fn();
      const mockStart = vi.fn();

      deps.infraServices = {
        performanceTracker: {
          start: mockStart,
          complete: mockComplete,
        } as unknown as NonNullable<HandlerDeps['infraServices']>['performanceTracker'],
        productionGuard: new ProductionGuard(),
        offlineManager: undefined as unknown as NonNullable<
          HandlerDeps['infraServices']
        >['offlineManager'],
        piiDetector: undefined as unknown as NonNullable<
          HandlerDeps['infraServices']
        >['piiDetector'],
        backgroundRegistry: undefined as unknown as NonNullable<
          HandlerDeps['infraServices']
        >['backgroundRegistry'],
      };

      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        // Both orgs are described before the run to compare field types.
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn().mockReturnValue({
          create: vi.fn().mockResolvedValue([]),
          upsert: vi.fn().mockResolvedValue([]),
          update: vi.fn().mockResolvedValue([]),
          destroy: vi.fn().mockResolvedValue([]),
        }),
        limitInfo: undefined,
      } as never);

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: '1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: {
          config: validSyncConfig(),
        },
      });

      await handler.handle(msg);

      // complete is called exactly once (in finally, not duplicated)
      expect(mockComplete).toHaveBeenCalledTimes(1);
    });
  });

  describe('sync:error channel', () => {
    /** Extracts all messages posted to the webview. */
    function postedMessages(): Array<
      BaseMessage & { payload: { message?: string; error?: string; code?: string } }
    > {
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      return postToWebview.mock.calls.map((c) => c[0]);
    }

    it('says a run sent twice in a sentence, under its code, and with no internal id', async () => {
      mockGetConn.mockRejectedValue(new Error('connection failed'));
      const msg = inboundRequest({
        id: 'run-1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });
      await handler.handle(msg);
      vi.mocked(deps.broker.postToWebview).mockClear();

      await handler.handle(msg);

      const said = postedMessages();
      expect(said.find(({ type }) => type === 'sync:error')?.payload).toEqual({
        message: SENT_TWICE_MESSAGE,
        code: SENT_TWICE,
        retryable: false,
      });
      expect(said.find(({ type }) => type === 'operation:failed')?.payload.error).toBe(
        SENT_TWICE_MESSAGE,
      );
    });

    it('emits sync:error with the real message exactly once when executeSync fails', async () => {
      mockGetConn.mockRejectedValue(new Error('connection failed'));

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: '1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });

      await handler.handle(msg);

      const posted = postedMessages();
      const syncErrors = posted.filter((m) => m.type === 'sync:error');
      expect(syncErrors).toHaveLength(1);
      expect(syncErrors[0].payload.message).toBe('connection failed');
      // The operation:failed lifecycle message is preserved alongside.
      const opFailed = posted.filter((m) => m.type === 'operation:failed');
      expect(opFailed).toHaveLength(1);
      expect(opFailed[0].payload.error).toBe('connection failed');
    });

    it('emits sync:error exactly once on pre-flight failure (production guard blocked)', async () => {
      deps.infraServices = {
        performanceTracker: { start: vi.fn(), complete: vi.fn() },
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: false,
            blockedReason: 'prod org write blocked',
            impactSummary: 'writes to production',
          }),
          confirmIfNeeded: vi.fn(),
        },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: '1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });

      await handler.handle(msg);

      const posted = postedMessages();
      const syncErrors = posted.filter((m) => m.type === 'sync:error');
      expect(syncErrors).toHaveLength(1);
      expect(syncErrors[0].payload.message).toContain('prod org write blocked');
      // The code the page says it by, in the interface language.
      expect(syncErrors[0].payload).toMatchObject({ code: 'GUARD_BLOCKED' });
      expect(posted.filter((m) => m.type === 'operation:failed')).toHaveLength(1);
    });

    it('correlates sync:error to the request that caused it', async () => {
      // The whole point of the correlationId: `useMessageResponse` can only
      // drop a stale or foreign error when the error names its request. An
      // uncorrelated `sync:error` is adopted by whatever sync request happens
      // to be in flight — a minutes-long execute reported as failed because an
      // unrelated describe blew up.
      mockGetConn.mockRejectedValue(new Error('connection failed'));

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'req-execute-42',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });

      await handler.handle(msg);

      const syncErrors = postedMessages().filter((m) => m.type === 'sync:error');
      expect(syncErrors).toHaveLength(1);
      expect(syncErrors[0].correlationId).toBe('req-execute-42');
    });

    it('gives a scheduled run a correlationId that matches no webview request', async () => {
      // A scheduled tick answers nobody. Its error still carries the synthetic
      // run id, so the webview matches it against nothing and drops it —
      // the opposite of an uncorrelated error, which every in-flight sync
      // request would try to claim.
      mockGetConn.mockRejectedValue(new Error('connection failed'));

      await handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
      );

      const syncErrors = postedMessages().filter((m) => m.type === 'sync:error');
      expect(syncErrors).toHaveLength(1);
      expect(syncErrors[0].correlationId).toMatch(/^sync:schedule:/);
    });

    it('scheduled executions still convert failure to a failure-status result and emit sync:error once', async () => {
      mockGetConn.mockRejectedValue(new Error('connection failed'));

      const result = await handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
      );

      expect(result.status).toBe('failure');
      const posted = postedMessages();
      expect(posted.filter((m) => m.type === 'sync:error')).toHaveLength(1);
      expect(posted.filter((m) => m.type === 'operation:failed')).toHaveLength(1);
    });

    it('tells the model which module and object a failed sync was on', async () => {
      // The prompt is all the model sees: an org error with no run behind it
      // gets an answer that fits any sync.
      const provider = vi.fn<AIProvider>(function () {
        return Promise.resolve(
          JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 }),
        );
      });
      deps.errorResolver = new ErrorResolver(provider);
      deps.broker = {
        postToWebview: vi.fn(),
        panelCount: 1,
        showFixSuggestion: vi.fn(),
      } as unknown as HandlerDeps['broker'];
      mockGetConn.mockRejectedValue(new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd'));

      await handler.handle(
        inboundRequest({
          id: '1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        }),
      );
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));

      const [prompt] = provider.mock.calls[0];
      expect(prompt).toContain('Module: sync');
      expect(prompt).toContain('Operation: sync:execute');
      expect(prompt).toContain('Target object: Account');
      expect(prompt).toContain('Batch size: 200');
    });

    it('names the objects of a run that failed before it reached the org', async () => {
      // The pre-flight failure happens before any connection, so the context
      // can only come from the configuration the run was started with.
      const provider = vi.fn<AIProvider>(function () {
        return Promise.resolve(
          JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 }),
        );
      });
      deps.errorResolver = new ErrorResolver(provider);
      deps.broker = {
        postToWebview: vi.fn(),
        panelCount: 1,
        showFixSuggestion: vi.fn(),
      } as unknown as HandlerDeps['broker'];
      deps.infraServices = {
        performanceTracker: { start: vi.fn(), complete: vi.fn() },
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: 'upsert 1 object',
          }),
          // The confirmation is a host dialog: when it fails the run ends
          // before a connection is ever opened.
          confirmIfNeeded: vi
            .fn()
            .mockRejectedValue(new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd')),
        },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(
        inboundRequest({
          id: 'req-sync-preflight',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        }),
      );
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));

      expect(mockGetConn).not.toHaveBeenCalled();
      const [prompt] = provider.mock.calls[0];
      expect(prompt).toContain('Module: sync');
      expect(prompt).toContain('Operation: sync:execute');
      expect(prompt).toContain('Target object: Account');
      expect(prompt).toContain('Batch size: 200');
    });
  });

  describe('robustness integration', () => {
    it('wraps describe-global with TimeoutManager', async () => {
      const describeGlobalFn = vi.fn().mockResolvedValue({
        sobjects: [
          {
            name: 'Account',
            label: 'Account',
            createable: true,
            queryable: true,
          },
        ],
      });
      mockGetConn.mockResolvedValue({
        describeGlobal: describeGlobalFn,
        limitInfo: undefined,
      } as never);

      const msg: InboundRequest & { payload: { orgId: string } } = inboundRequest({
        id: 'req-timeout-sync',
        type: 'sync:describe-global',
        timestamp: Date.now(),
        payload: { orgId: 'org-1' },
      });

      await handler.handle(msg);

      // describeGlobal was called (wrapped by TimeoutManager)
      expect(describeGlobalFn).toHaveBeenCalledTimes(1);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { objects: string[] };
      };
      expect(response.type).toBe('sync:describe-global:response');
      expect(response.payload.objects).toContain('Account');
    });

    it('wraps describe-fields with TimeoutManager', async () => {
      const sourceDescribeFn = vi.fn().mockResolvedValue({
        fields: [{ name: 'Name', label: 'Name', type: 'string', createable: true }],
      });
      const targetDescribeFn = vi.fn().mockResolvedValue({
        fields: [{ name: 'Name', label: 'Name', type: 'string', createable: true }],
      });
      mockGetConn.mockImplementation(async (orgId: string) => {
        if (orgId === 'src-org') {
          return { describe: sourceDescribeFn, limitInfo: undefined } as never;
        }
        return { describe: targetDescribeFn, limitInfo: undefined } as never;
      });

      const msg: InboundRequest & {
        payload: {
          sourceOrgId: string;
          targetOrgId: string;
          objectApiName: string;
        };
      } = inboundRequest({
        id: 'req-fields-timeout',
        type: 'sync:describe-fields',
        timestamp: Date.now(),
        payload: {
          sourceOrgId: 'src-org',
          targetOrgId: 'tgt-org',
          objectApiName: 'Account',
        },
      });

      await handler.handle(msg);

      expect(sourceDescribeFn).toHaveBeenCalledTimes(1);
      expect(targetDescribeFn).toHaveBeenCalledTimes(1);
    });

    /**
     * Hold a describe open and report the timeout the handler gave up after.
     * The handler catches the TimeoutError and answers `sync:error`, so the
     * message is read rather than the rejection.
     */
    async function timeoutAfter(advanceMs: number): Promise<string | undefined> {
      mockGetConn.mockResolvedValue({
        describeGlobal: vi.fn().mockImplementation(function () {
          return new Promise(() => {
            /* never resolves -- a hung API call */
          });
        }),
        limitInfo: undefined,
      } as never);

      vi.useFakeTimers();
      try {
        void handler.handle(
          inboundRequest({
            id: 'req-timeout-sync',
            type: 'sync:describe-global',
            timestamp: Date.now(),
            payload: { orgId: 'org-1' },
          }),
        );
        await vi.advanceTimersByTimeAsync(advanceMs);
      } finally {
        vi.useRealTimers();
      }

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const error = postToWebview.mock.calls
        .map((c) => c[0] as BaseMessage & { payload?: { message?: string } })
        .find((m) => m.type === 'sync:error');
      return error?.payload?.message;
    }

    it('gives up on a hung describe after the injected timeout', async () => {
      deps.robustness = {
        ...DEFAULT_ROBUSTNESS_CONFIG,
        timeouts: { ...DEFAULT_ROBUSTNESS_CONFIG.timeouts, describeGlobal: 5000 },
      };

      expect(await timeoutAfter(5000)).toContain('timed out after 5000ms');
    });

    it('falls back to the default timeout when no robustness config is injected', async () => {
      const timeout = DEFAULT_ROBUSTNESS_CONFIG.timeouts.describeGlobal;

      expect(await timeoutAfter(timeout)).toContain(`timed out after ${timeout}ms`);
    });
  });

  describe('sync:config CRUD handlers', () => {
    it('handles sync:config:save and responds with success', async () => {
      const config = validSyncConfig();

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'req-save',
        type: 'sync:config:save',
        timestamp: Date.now(),
        payload: { config },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        correlationId?: string;
        payload: { success: boolean; id: string };
      };
      expect(response.type).toBe('sync:config:save:response');
      expect(response.correlationId).toBe('req-save');
      expect(response.payload.success).toBe(true);
      expect(response.payload.id).toBe('cfg-1');
    });

    it('refuses a file imported with a key no run reads, naming the one that was meant, and saves nothing', async () => {
      const config = validSyncConfig();
      const file = JSON.parse(JSON.stringify(config)) as {
        objects: Array<Record<string, unknown>>;
      };
      file.objects[0]!['externalId'] = 'Ext_Id__c';

      await handler.handle(
        inboundRequest({
          id: 'req-save-file',
          type: 'sync:config:save',
          timestamp: Date.now(),
          payload: { config, file },
        } as BaseMessage & { payload: Record<string, unknown> }),
      );

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0]![0] as BaseMessage & {
        payload: {
          message: string;
          code: string;
          issues: Array<{ path: string; message: string }>;
        };
      };
      expect(response.type).toBe('sync:error');
      expect(response.payload.message).toContain('"externalId" is not a key');
      // Each with where it is, under the code the page says them for in its own language.
      expect(response.payload.code).toBe('INVALID_PAYLOAD');
      expect(response.payload.issues).toEqual([
        {
          path: 'objects.0.externalId',
          message: expect.stringContaining('Account: "externalId" is not a key') as string,
        },
      ]);
      expect(response.payload.message).toContain('Write externalIdField in its place');
      expect(response.payload.message).toMatch(/The file was not imported\.$/);
      expect(deps.configStore.set).not.toHaveBeenCalled();
    });

    it.each([
      ['sync:config:save', true, 'The file was not imported.'],
      ['sync:config:save', false, 'The configuration was not saved.'],
      ['sync:simulate', false, 'Nothing was simulated.'],
      ['sync:write-order', false, 'Nothing was simulated.'],
      ['sync:execute', false, 'The sync was not started.'],
    ])(
      'says of a configuration refused what was not done of it, %s with a file %s',
      async (type, fromFile, undone) => {
        const config = { ...validSyncConfig(), mode: 'incremental' };
        await handler.handle(
          inboundRequest({
            id: 'req-refused',
            type,
            timestamp: Date.now(),
            payload: {
              config,
              configId: 'cfg-1',
              ...(fromFile ? { file: JSON.parse(JSON.stringify(config)) } : {}),
            },
          } as BaseMessage & { payload: Record<string, unknown> }),
        );

        const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
        const { payload } = postToWebview.mock.calls[0]![0] as {
          payload: { code: string; message: string; issues: Array<{ path: string }> };
        };
        const said =
          'Sync runs a full or a delta sync only: mode "incremental" is not implemented. ' +
          'Set mode to "full" or "delta".';
        expect(payload.code).toBe('INVALID_PAYLOAD');
        expect(payload.message).toBe(`Invalid payload — config.mode: ${said} ${undone}`);
        // The page words the same reason, which it finds under the code.
        expect(payload.issues).toMatchObject([{ path: 'config.mode' }]);
      },
    );

    it.each([
      ['direction', 'target_to_source'],
      ['mode', 'incremental'],
      ['conflictStrategy', 'manual'],
    ])('refuses to save a configuration whose %s the sync cannot run', async (field, value) => {
      // A saved configuration is what a schedule runs unattended, so it has to
      // pass the same boundary as a run started by hand — otherwise the refusal
      // only lands weeks later, on the first tick, with nobody watching.
      const config = { ...validSyncConfig(), [field]: value };

      const result = await handler.handle(
        inboundRequest({
          id: 'req-save-refused',
          type: 'sync:config:save',
          timestamp: Date.now(),
          payload: { config },
        } as BaseMessage & { payload: { config: Record<string, unknown> } }),
      );
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { code: string };
      };
      expect(response.type).toBe('sync:error');
      expect(response.payload.code).toBe('INVALID_PAYLOAD');
      // Nothing reached the store, so the schedule builder, which offers only
      // what sync:config:list returns, has nothing to build a schedule on.
      expect(deps.configStore.set).not.toHaveBeenCalled();
      postToWebview.mockClear();
      await handler.handle(
        inboundRequest({ id: 'req-list-after-refusal', type: 'sync:config:list', timestamp: 1 }),
      );
      const list = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { configs: unknown[] };
      };
      expect(list.type).toBe('sync:config:list:response');
      expect(list.payload.configs).toEqual([]);
    });

    it('handles sync:config:list and responds with summaries', async () => {
      // Save a config first
      const config = {
        ...validSyncConfig(),
        id: 'cfg-list',
        name: 'List Config',
      };
      await handler.handle(
        inboundRequest({
          id: 'save-1',
          type: 'sync:config:save',
          timestamp: Date.now(),
          payload: { config },
        } as BaseMessage & { payload: { config: Record<string, unknown> } }),
      );

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      postToWebview.mockClear();

      const msg: InboundRequest = inboundRequest({
        id: 'req-list',
        type: 'sync:config:list',
        timestamp: Date.now(),
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { configs: Array<{ id: string; name: string }> };
      };
      expect(response.type).toBe('sync:config:list:response');
      expect(response.payload.configs).toHaveLength(1);
      expect(response.payload.configs[0].id).toBe('cfg-list');
      expect(response.payload.configs[0].name).toBe('List Config');
    });

    describe('the name a configuration is saved under', () => {
      /** Save `config`, and the answer the page is sent. */
      async function save(
        id: string,
        config: Record<string, unknown>,
      ): Promise<{ type: string; payload: { success: boolean; id: string; code?: string } }> {
        const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
        postToWebview.mockClear();
        await handler.handle(
          inboundRequest({
            id,
            type: 'sync:config:save',
            timestamp: Date.now(),
            payload: { config },
          } as BaseMessage & { payload: { config: Record<string, unknown> } }),
        );
        return postToWebview.mock.calls[0][0] as {
          type: string;
          payload: { success: boolean; id: string; code?: string };
        };
      }

      /** The saved configurations, by id and name, as the list answers them. */
      async function listed(): Promise<Array<{ id: string; name: string }>> {
        const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
        postToWebview.mockClear();
        await handler.handle(
          inboundRequest({ id: 'req-list-names', type: 'sync:config:list', timestamp: 1 }),
        );
        const answer = postToWebview.mock.calls[0][0] as {
          payload: { configs: Array<{ id: string; name: string }> };
        };
        return answer.payload.configs
          .map(({ id, name }) => ({ id, name }))
          .sort((a, b) => (a.id < b.id ? -1 : 1));
      }

      it('refuses a new configuration a name another saved one has, and stores nothing', async () => {
        // The wizard named every configuration after its pair of orgs; only
        // Migration's save refused a name already taken.
        await save('save-first', {
          ...validSyncConfig(),
          id: 'cfg-a',
          name: 'DevSandbox → QASandbox',
        });

        const answer = await save('save-second', {
          ...validSyncConfig(),
          id: 'cfg-b',
          name: '  devsandbox → QASANDBOX ',
        });

        expect(answer.type).toBe('sync:config:save:response');
        expect(answer.payload).toEqual({ success: false, id: 'cfg-b', code: 'DUPLICATE_NAME' });
        expect(await listed()).toEqual([{ id: 'cfg-a', name: 'DevSandbox → QASandbox' }]);
      });

      it('saves a new configuration under a name no other has', async () => {
        await save('save-first', {
          ...validSyncConfig(),
          id: 'cfg-a',
          name: 'DevSandbox → QASandbox',
        });

        const answer = await save('save-second', {
          ...validSyncConfig(),
          id: 'cfg-b',
          name: 'DevSandbox → QASandbox (2)',
        });

        expect(answer.payload).toEqual({ success: true, id: 'cfg-b' });
        expect(await listed()).toEqual([
          { id: 'cfg-a', name: 'DevSandbox → QASandbox' },
          { id: 'cfg-b', name: 'DevSandbox → QASandbox (2)' },
        ]);
      });

      it('saves a configuration again under its own name, and refuses renaming it to another’s', async () => {
        await save('save-a', { ...validSyncConfig(), id: 'cfg-a', name: 'Nightly accounts' });
        await save('save-b', { ...validSyncConfig(), id: 'cfg-b', name: 'Nightly contacts' });

        const again = await save('save-a-again', {
          ...validSyncConfig(),
          id: 'cfg-a',
          name: 'Nightly accounts',
          mode: 'full',
        });
        expect(again.payload).toEqual({ success: true, id: 'cfg-a' });

        const renamed = await save('save-a-renamed', {
          ...validSyncConfig(),
          id: 'cfg-a',
          name: 'nightly contacts',
        });
        expect(renamed.payload).toEqual({ success: false, id: 'cfg-a', code: 'DUPLICATE_NAME' });
        expect(await listed()).toEqual([
          { id: 'cfg-a', name: 'Nightly accounts' },
          { id: 'cfg-b', name: 'Nightly contacts' },
        ]);
      });

      it('gives a configuration sent without an id a new one, which its answer names, as a Seed template is given one', async () => {
        // Saved as sent, it answered success without an id and was kept under
        // `sync:config:undefined`, where the next one without an id replaced
        // it; and without its dates, the list could not sort it.
        const noId: Record<string, unknown> = validSyncConfig();
        delete noId.id;
        delete noId.createdAt;
        delete noId.updatedAt;
        await save('save-a', { ...validSyncConfig(), id: 'cfg-a', name: 'Nightly accounts' });

        const first = await save('save-no-id-1', { ...noId, name: 'From a script' });
        const second = await save('save-no-id-2', { ...noId, name: 'From a script, again' });

        expect(first.payload.success).toBe(true);
        expect(first.payload.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(second.payload.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(second.payload.id).not.toBe(first.payload.id);
        expect(deps.configStore.has('sync:config:undefined')).toBe(false);
        expect(await listed()).toEqual(
          [
            { id: 'cfg-a', name: 'Nightly accounts' },
            { id: first.payload.id, name: 'From a script' },
            { id: second.payload.id, name: 'From a script, again' },
          ].sort((a, b) => (a.id < b.id ? -1 : 1)),
        );
      });

      it('refuses a configuration sent without an id under a name taken, naming no id of its own', async () => {
        const noId: Record<string, unknown> = validSyncConfig();
        delete noId.id;
        await save('save-a', { ...validSyncConfig(), id: 'cfg-a', name: 'Nightly accounts' });

        const answer = await save('save-no-id', { ...noId, name: 'nightly accounts' });

        // The id it would have had was never saved: an answer naming it sent
        // the caller to a configuration that is not there.
        expect(answer.payload).toEqual({ success: false, code: 'DUPLICATE_NAME' });
        expect(await listed()).toEqual([{ id: 'cfg-a', name: 'Nightly accounts' }]);
      });
    });

    it('handles sync:config:load and responds with config or null', async () => {
      const msg: InboundRequest & { payload: { id: string } } = inboundRequest({
        id: 'req-load',
        type: 'sync:config:load',
        timestamp: Date.now(),
        payload: { id: 'non-existent' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { config: unknown };
      };
      expect(response.type).toBe('sync:config:load:response');
      expect(response.payload.config).toBeNull();
    });

    it('handles sync:config:delete and responds with success boolean', async () => {
      const msg: InboundRequest & { payload: { id: string } } = inboundRequest({
        id: 'req-del',
        type: 'sync:config:delete',
        timestamp: Date.now(),
        payload: { id: 'non-existent' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { success: boolean };
      };
      expect(response.type).toBe('sync:config:delete:response');
      expect(response.payload.success).toBe(false);
    });
  });

  describe('background operation registry', () => {
    it('registers operation in BackgroundOperationRegistry when registry is set', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);

      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        // Both orgs are described before the run to compare field types.
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn().mockReturnValue({
          create: vi.fn().mockResolvedValue([]),
          upsert: vi.fn().mockResolvedValue([]),
          update: vi.fn().mockResolvedValue([]),
          destroy: vi.fn().mockResolvedValue([]),
        }),
        limitInfo: undefined,
      } as never);

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'bg-op-1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: {
          config: validSyncConfig(),
        },
      });

      await handler.handle(msg);

      // Operation should be registered in the registry
      expect(registry.has('bg-op-1')).toBe(true);
      const op = registry.get('bg-op-1');
      expect(op?.module).toBe('sync');
    });

    it('handleExecute returns immediately when registry is set (detached mode)', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);

      // Connection setup that will work
      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        // Both orgs are described before the run to compare field types.
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn().mockReturnValue({
          create: vi.fn().mockResolvedValue([]),
          upsert: vi.fn().mockResolvedValue([]),
          update: vi.fn().mockResolvedValue([]),
          destroy: vi.fn().mockResolvedValue([]),
        }),
        limitInfo: undefined,
      } as never);

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'bg-op-2',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: {
          config: validSyncConfig(),
        },
      });

      // handleExecute should return without awaiting completion
      const result = await handler.handle(msg);
      expect(result).toBe(true);

      // operation:started was sent
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const startedMsgs = postToWebview.mock.calls
        .map((c) => c[0] as BaseMessage)
        .filter((m) => m.type === 'operation:started');
      expect(startedMsgs.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Bulk API job limiter', () => {
    /** Run one sync to completion and hand back the writer's dependencies. */
    async function runSync(): Promise<ConstructorParameters<typeof BulkDataWriter>[0]> {
      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn().mockReturnValue({
          create: vi.fn().mockResolvedValue([]),
          upsert: vi.fn().mockResolvedValue([]),
          update: vi.fn().mockResolvedValue([]),
          destroy: vi.fn().mockResolvedValue([]),
        }),
        limitInfo: undefined,
      } as never);

      await handler.handle(
        inboundRequest({
          id: 'sync-limiter-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      const call = vi.mocked(BulkDataWriter).mock.calls[0];
      if (!call) throw new Error('BulkDataWriter was never constructed');
      return call[0];
    }

    it('writes through the injected limiter, not one sized per run', async () => {
      // Salesforce caps concurrent Bulk API jobs per org, not per run: a sync
      // holding a budget of its own let a sync and a seed exceed the cap
      // together.
      const bulkManager = new BulkApiManager(2);
      deps.bulkManager = bulkManager;
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return {
            execute: vi.fn().mockResolvedValue({ status: 'completed' }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      expect((await runSync()).bulkManager).toBe(bulkManager);
    });

    it('falls back to the default job limit when none is injected', async () => {
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return {
            execute: vi.fn().mockResolvedValue({ status: 'completed' }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      expect((await runSync()).bulkManager.maxConcurrentJobs).toBe(
        DEFAULT_ROBUSTNESS_CONFIG.bulk.maxConcurrentJobs,
      );
    });
  });

  describe('scheduled runs in the background operation registry', () => {
    // Live Operations lists scheduled syncs, and its Cancel reaches runs
    // through the registry only: an unregistered run answers "Operation not
    // found" and cannot be stopped.
    it('registers a scheduled sync under its operationId while it runs', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      let refuseConnection: (err: Error) => void = () => undefined;
      mockGetConn.mockReturnValue(
        new Promise<never>((_resolve, reject) => {
          refuseConnection = reject;
        }),
      );

      const run = handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
      );

      await vi.waitFor(() => expect(registry.getActiveOperations()).toHaveLength(1));
      const [op] = registry.getActiveOperations();
      expect(op.operationId.startsWith('sync:schedule:')).toBe(true);
      expect(op.module).toBe('sync');
      expect(op.status).toBe('running');

      refuseConnection(new Error('connection failed'));
      await run;
      await vi.waitFor(() => expect(registry.get(op.operationId)?.status).toBe('failed'));
    });
  });

  describe('payload validation', () => {
    it('rejects sync:execute with an injection-shaped objectApiName before touching the org', async () => {
      const config = validSyncConfig();
      (config.objects as Array<Record<string, unknown>>)[0].objectApiName =
        'Account WHERE Id != null';

      const msg = inboundRequest({
        id: 'bad-1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config },
      } as BaseMessage);

      const result = await handler.handle(msg);
      expect(result).toBe(true);
      expect(mockGetConn).not.toHaveBeenCalled();

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { code: string; message: string };
      };
      expect(errMsg.type).toBe('sync:error');
      expect(errMsg.payload.code).toBe('INVALID_PAYLOAD');
      expect(errMsg.payload.message).toContain('Invalid Salesforce API name');
    });

    it('rejects sync:execute with a subquery WHERE clause', async () => {
      const config = validSyncConfig();
      (config.objects as Array<Record<string, unknown>>)[0].where =
        'Id IN (SELECT Id FROM Contact)';

      const msg = inboundRequest({
        id: 'bad-2',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config },
      } as BaseMessage);

      await handler.handle(msg);
      expect(mockGetConn).not.toHaveBeenCalled();

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { code: string };
      };
      expect(errMsg.payload.code).toBe('INVALID_PAYLOAD');
    });

    it('accepts a valid sync:execute payload (validation does not break the flow)', async () => {
      mockGetConn.mockRejectedValue(new Error('no org in test'));

      const msg = inboundRequest({
        id: 'good-1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      } as BaseMessage);

      await handler.handle(msg);
      // Reached the connection stage: validation let the payload through.
      expect(mockGetConn).toHaveBeenCalled();
    });
  });

  describe('live operation tracker', () => {
    it('registers the operation and marks it failed on connection failure', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);

      mockGetConn.mockRejectedValue(new Error('connection failed'));

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'sync-live-1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });

      await handler.handle(msg);

      const op = tracker.get('sync-live-1');
      expect(op?.module).toBe('sync');
      expect(op?.status).toBe('failed');
      expect(op?.error).toBe('connection failed');
      tracker.dispose();
    });

    it('registers the operation and completes it on success', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);

      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return {
            execute: vi.fn().mockResolvedValue({ status: 'completed' }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        // Both orgs are described before the run to compare field types.
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn().mockReturnValue({
          create: vi.fn().mockResolvedValue([]),
          upsert: vi.fn().mockResolvedValue([]),
          update: vi.fn().mockResolvedValue([]),
          destroy: vi.fn().mockResolvedValue([]),
        }),
        limitInfo: undefined,
      } as never);

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'sync-live-2',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });

      await handler.handle(msg);

      const op = tracker.get('sync-live-2');
      expect(op?.module).toBe('sync');
      expect(op?.status).toBe('completed');
      expect(op?.percentage).toBe(100);
      tracker.dispose();
    });

    it.each([
      ['partial', { status: 'partial' }, { status: 'partial' }],
      [
        'failed, with what stopped it',
        { status: 'failure', error: 'Sync refused: no field in common.' },
        { status: 'failed', error: 'Sync refused: no field in common.' },
      ],
      [
        'failed, every record refused',
        { status: 'failure' },
        { status: 'failed', error: 'No record could be synced.' },
      ],
    ])('lists a run that resolved %s as it ended', async (_name, resolved, listed) => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return { execute: vi.fn().mockResolvedValue(resolved) };
        }),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        limitInfo: undefined,
      } as never);

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'sync-live-ended',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });

      await handler.handle(msg);

      expect(tracker.get('sync-live-ended')).toMatchObject(listed);
      tracker.dispose();
    });

    it('tracks scheduled executions as well', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);

      mockGetConn.mockRejectedValue(new Error('connection failed'));

      const result = await handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
      );
      expect(result.status).toBe('failure');

      const ops = tracker.getAll();
      expect(ops).toHaveLength(1);
      expect(ops[0].module).toBe('sync');
      expect(ops[0].status).toBe('failed');
      expect(ops[0].operationId.startsWith('sync:schedule:')).toBe(true);
      // Paused from Live Operations as a run started from the page is.
      expect(ops[0].pausable).toBe(true);
      tracker.dispose();
    });
  });

  describe('offline queue producer', () => {
    function wireOfflineManager(): OfflineManager {
      const offlineManager = new OfflineManager(deps.configStore);
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: new ProductionGuard(),
        offlineManager,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      return offlineManager;
    }

    it('enqueues the sync config for replay when the failure is a network error', async () => {
      const offlineManager = wireOfflineManager();

      mockGetConn.mockRejectedValue(
        Object.assign(new Error('getaddrinfo ENOTFOUND login.salesforce.com'), {
          code: 'ENOTFOUND',
        }),
      );

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'sync-offline-1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });

      await handler.handle(msg);

      const queue = offlineManager.getQueue();
      expect(queue).toHaveLength(1);
      expect(queue[0].id).toBe('sync-offline-1');
      expect(queue[0].type).toBe('sync');
      expect(queue[0].orgId).toBe('tgt-org');
      expect((queue[0].payload.config as { id: string }).id).toBe('cfg-1');
    });

    it('does not queue a run asked to mute the automation, which a replay would run unmuted', async () => {
      const offlineManager = wireOfflineManager();
      mockGetConn.mockRejectedValue(
        Object.assign(new Error('getaddrinfo ENOTFOUND login.salesforce.com'), {
          code: 'ENOTFOUND',
        }),
      );

      await handler.handle(
        inboundRequest({
          id: 'sync-offline-muted',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig(), muteAutomation: true },
        }),
      );

      expect(offlineManager.getQueueSize()).toBe(0);
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const types = postToWebview.mock.calls.map((c) => (c[0] as BaseMessage).type);
      expect(types).toContain('operation:failed');
    });

    it('does NOT enqueue when the failure is a Salesforce API error', async () => {
      const offlineManager = wireOfflineManager();

      mockGetConn.mockRejectedValue(new Error('FIELD_INTEGRITY_EXCEPTION: bad value'));

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'sync-offline-2',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });

      await handler.handle(msg);

      expect(offlineManager.getQueueSize()).toBe(0);
    });

    it('does NOT re-enqueue when a replay (rerun) fails again on a network error', async () => {
      const offlineManager = wireOfflineManager();

      mockGetConn.mockRejectedValue(
        Object.assign(new Error('getaddrinfo ENOTFOUND login.salesforce.com'), {
          code: 'ENOTFOUND',
        }),
      );

      // Replay path used by the OfflineManager drain (ExtensionHandlers.
      // replayQueuedOperation → rerunFromSnapshot): a second transport failure
      // must drop the operation instead of re-queuing it — otherwise the drain
      // loops forever, firing operationQueued/operationExecuted notifications
      // on every cycle.
      const msg: InboundRequest = inboundRequest({
        id: 'sync-offline-rerun',
        type: 'sync:history:rerun',
        timestamp: Date.now(),
      });

      await handler.rerunFromSnapshot(msg, validSyncConfig());

      expect(offlineManager.getQueueSize()).toBe(0);

      // The failure still surfaces on the usual channels.
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const types = postToWebview.mock.calls.map((c) => (c[0] as BaseMessage).type);
      expect(types).toContain('operation:failed');
      expect(types).toContain('sync:error');
    });
  });

  describe('production guard request', () => {
    /** Make the target org ('tgt-org') resolve to the given org type. */
    function mockTargetOrgType(orgType: string): void {
      (deps.orgManager.getOrg as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ orgType });
    }

    /** Wire the real ProductionGuard so its rules — not a stub — decide. */
    function wireRealGuard(options?: ProductionGuardOptions): ProductionGuard {
      const guard = new ProductionGuard(options);
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: guard,
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      return guard;
    }

    /** Wire a spying guard that always allows, to inspect the request built. */
    function wireSpyGuard(): ReturnType<typeof vi.fn> {
      const check = vi.fn().mockReturnValue({
        allowed: true,
        requiresConfirmation: false,
        warnings: [],
        impactSummary: 'summary',
      });
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: {
          check,
          confirmIfNeeded: vi.fn().mockResolvedValue(true),
        },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      return check;
    }

    /** A connection good enough for the run to succeed past the guard. */
    function mockWorkingConnection(): void {
      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        // Both orgs are described before the run to compare field types.
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn().mockReturnValue({
          create: vi.fn().mockResolvedValue([]),
          upsert: vi.fn().mockResolvedValue([]),
          update: vi.fn().mockResolvedValue([]),
          destroy: vi.fn().mockResolvedValue([]),
        }),
        limitInfo: undefined,
      } as never);
    }

    it('refuses a run with NOT_INITIALIZED, opening no connection, when no Production Guard was injected', async () => {
      // A host that never wired the guard used to skip it and sync on.
      deps.infraServices = undefined;
      mockTargetOrgType('Production');
      mockWorkingConnection();

      await handler.handle(
        inboundRequest({
          id: 'sync-no-guard',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        }),
      );

      const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0] as BaseMessage & { payload: { code?: string } },
      );
      const syncErrors = posted.filter((m) => m.type === 'sync:error');
      expect(syncErrors).toHaveLength(1);
      expect(syncErrors[0]).toMatchObject({
        correlationId: 'sync-no-guard',
        payload: { code: 'NOT_INITIALIZED' },
      });
      expect(posted.filter((m) => m.type === 'operation:failed')).toHaveLength(1);
      expect(mockGetConn).not.toHaveBeenCalled();
      // Recorded as the guard's own refusals are, with the code that says why.
      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          action: 'sync_execute',
          operationId: 'sync-no-guard',
          outcome: 'stopped',
          details: { code: 'NOT_INITIALIZED' },
        }),
      ]);
    });

    it('rejects a scheduled run, opening no connection, when no Production Guard was injected', async () => {
      deps.infraServices = undefined;
      mockTargetOrgType('Production');
      mockWorkingConnection();

      // With the code a manual run's refusal carries: it said the message only.
      await expect(
        handler.executeScheduled(
          validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
        ),
      ).rejects.toMatchObject({
        message: expect.stringMatching(/^Production Guard is not initialized/),
        code: 'NOT_INITIALIZED',
      });
      expect(mockGetConn).not.toHaveBeenCalled();
      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          action: 'sync_execute',
          outcome: 'stopped',
          details: { code: 'NOT_INITIALIZED' },
        }),
      ]);
    });

    it('blocks a delete-mode sync to a production org', async () => {
      wireRealGuard();
      mockTargetOrgType('Production');
      mockWorkingConnection();

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'sync-guard-delete',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: {
          config: syncConfigWithObjects([{ objectApiName: 'Account', operation: 'delete' }]),
        },
      });

      await handler.handle(msg);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const posted = postToWebview.mock.calls.map(
        (c) => c[0] as BaseMessage & { payload: { message?: string } },
      );
      const syncErrors = posted.filter((m) => m.type === 'sync:error');
      expect(syncErrors).toHaveLength(1);
      expect(syncErrors[0].payload.message).toContain(
        'Deleting records is not allowed in the production org tgt-org',
      );
      // The guard gates the run: no connection is even opened.
      expect(mockGetConn).not.toHaveBeenCalled();
    });

    it('blocks a scheduled delete-mode sync to a production org', async () => {
      wireRealGuard();
      mockTargetOrgType('Production');
      mockWorkingConnection();

      await expect(
        handler.executeScheduled(
          syncConfigWithObjects([
            { objectApiName: 'Account', operation: 'delete' },
          ]) as unknown as import('@sandforge/shared').SyncConfig,
        ),
      ).rejects.toThrow(/Deleting records is not allowed in the production org tgt-org/);
      expect(mockGetConn).not.toHaveBeenCalled();
    });

    it('blocks a delete-mode sync to an org the registry does not know, as on production', async () => {
      // getOrg is left unstubbed: nothing shows 'tgt-org' is a sandbox. It was
      // classed as development, and the delete went straight past the guard.
      wireRealGuard();
      mockWorkingConnection();

      await handler.handle(
        inboundRequest({
          id: 'sync-guard-unknown-delete',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: {
            config: syncConfigWithObjects([{ objectApiName: 'Account', operation: 'delete' }]),
          },
        }),
      );

      const syncErrors = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map((c) => c[0] as BaseMessage & { payload: { message?: string } })
        .filter((m) => m.type === 'sync:error');
      expect(syncErrors).toHaveLength(1);
      expect(syncErrors[0].payload.message).toContain(
        'Deleting records is not allowed in the production org tgt-org',
      );
      expect(mockGetConn).not.toHaveBeenCalled();
    });

    it('asks before a scheduled sync writes to an org the registry does not know', async () => {
      const requestConfirmation = vi.fn().mockResolvedValue(false);
      const guard = wireRealGuard({ requestConfirmation });
      const check = vi.spyOn(guard, 'check');
      mockWorkingConnection();

      await expect(
        handler.executeScheduled(
          validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
        ),
      ).rejects.toThrow('Scheduled sync cancelled (confirmation declined).');

      expect(requestConfirmation).toHaveBeenCalledWith(
        'INSERT an unknown number of Account record(s) on production org tgt-org [module: sync]',
        'production',
      );
      expect(check.mock.calls.map(([request]) => request.orgTier)).toEqual(['production']);
      expect(mockGetConn).not.toHaveBeenCalled();
    });

    /**
     * Wire a guard that allows the run but demands a confirmation the user
     * then refuses. Both entry points must stop on that refusal.
     */
    function wireDecliningGuard(): ReturnType<typeof vi.fn> {
      const confirmIfNeeded = vi.fn().mockResolvedValue(false);
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: 'upsert 1 object on a production org',
          }),
          confirmIfNeeded,
        },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      return confirmIfNeeded;
    }

    it('stops an interactive sync the user declined to confirm, before any connection', async () => {
      // A decline is not a failure to report twice, nor a run to start anyway:
      // exactly one sync:error settles the webview mutation and the org is
      // never opened.
      const confirmIfNeeded = wireDecliningGuard();
      mockWorkingConnection();

      await handler.handle(
        inboundRequest({
          id: 'sync-declined',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        }),
      );

      expect(confirmIfNeeded).toHaveBeenCalledOnce();
      expect(mockGetConn).not.toHaveBeenCalled();

      const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0] as BaseMessage & { payload: { message?: string; code?: string } },
      );
      const syncErrors = posted.filter((m) => m.type === 'sync:error');
      expect(syncErrors).toHaveLength(1);
      // The code every write path declines with, which the page translates.
      expect(syncErrors[0].payload.code).toBe('GUARD_DECLINED');
      expect(syncErrors[0].payload.message).toBe(
        'Operation cancelled by user (confirmation declined).',
      );
      expect(posted.filter((m) => m.type === 'operation:failed')).toHaveLength(1);
      // Nothing was executed: no completion is announced.
      expect(posted.filter((m) => m.type === 'operation:completed')).toHaveLength(0);
    });

    it('rejects a scheduled sync the user declined to confirm, before any connection', async () => {
      // The scheduler owns the outcome of a tick, so a decline rejects rather
      // than posting to a channel nobody listens on at tick time.
      const confirmIfNeeded = wireDecliningGuard();
      mockWorkingConnection();

      await expect(
        handler.executeScheduled(
          validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
        ),
      ).rejects.toThrow('Scheduled sync cancelled (confirmation declined).');

      expect(confirmIfNeeded).toHaveBeenCalledOnce();
      expect(mockGetConn).not.toHaveBeenCalled();
    });

    it('reports the most destructive operation and every object to the guard', async () => {
      const check = wireSpyGuard();
      mockTargetOrgType('Sandbox');
      mockWorkingConnection();

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'sync-guard-request',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: {
          config: syncConfigWithObjects([
            { objectApiName: 'Account', operation: 'upsert' },
            { objectApiName: 'Contact', operation: 'delete' },
          ]),
        },
      });

      await handler.handle(msg);

      expect(check).toHaveBeenCalledTimes(1);
      expect(check.mock.calls[0][0]).toMatchObject({
        orgId: 'tgt-org',
        orgTier: 'development',
        operation: 'delete',
        objectName: 'Account, Contact',
        // Row counts are unknown until the orchestrator queries the source.
        recordCount: 'unknown',
        module: 'sync',
      });
    });

    it('reports a non-destructive multi-object sync as its own operation', async () => {
      const check = wireSpyGuard();
      mockTargetOrgType('Sandbox');
      mockWorkingConnection();

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'sync-guard-request-2',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: {
          config: syncConfigWithObjects([
            { objectApiName: 'Account', operation: 'insert' },
            { objectApiName: 'Contact', operation: 'update' },
          ]),
        },
      });

      await handler.handle(msg);

      expect(check.mock.calls[0][0]).toMatchObject({
        operation: 'update',
        objectName: 'Account, Contact',
      });
    });
  });

  describe('audit trail', () => {
    /** A connection the run gets through: both describes answer, nothing is refused. */
    function mockWorkingConnection(): void {
      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn(),
        limitInfo: undefined,
      } as never);
    }

    /** The orchestrator answers with this result. */
    function orchestratorAnswers(result: Record<string, unknown>): void {
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return { execute: vi.fn().mockResolvedValue(result) };
        }),
      } as unknown as HandlerDeps['services'];
    }

    function executeMsg(id: string, config: Record<string, unknown>): InboundRequest {
      return inboundRequest({
        id,
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config },
      } as BaseMessage);
    }

    const objectResult = (
      objectApiName: string,
      operation: string,
      success: number,
      failed = 0,
    ) => ({
      objectApiName,
      operation,
      processed: success + failed,
      success,
      failed,
      skipped: 0,
      conflictCount: 0,
      errors: [],
    });

    it('records a finished sync once, each object in the column of its operation', async () => {
      // A sandbox target: the guard refuses a delete on an org it cannot type.
      (deps.orgManager.getOrg as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Sandbox',
      });
      mockWorkingConnection();
      orchestratorAnswers({
        status: 'partial',
        objectResults: [
          objectResult('Account', 'insert', 3),
          objectResult('Contact', 'upsert', 5, 1),
          objectResult('Lead', 'update', 4),
          objectResult('Case', 'delete', 2),
        ],
      });

      await handler.handle(
        executeMsg(
          'sync-audit-1',
          syncConfigWithObjects([
            { objectApiName: 'Account', operation: 'insert' },
            { objectApiName: 'Contact', operation: 'upsert' },
            { objectApiName: 'Lead', operation: 'update' },
            { objectApiName: 'Case', operation: 'delete' },
          ]),
        ),
      );

      const { entries } = new AuditTrailStore(deps.configStore).list();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: 'sync_execute',
        module: 'sync',
        operationId: 'sync-audit-1',
        orgId: 'tgt-org',
        sourceOrgId: 'src-org',
        outcome: 'partial',
        objects: [
          { objectApiName: 'Account', created: 3, updated: 0, deleted: 0, failed: 0 },
          // An upsert says it wrote the row, not which way: counted apart.
          { objectApiName: 'Contact', created: 0, updated: 0, upserted: 5, failed: 1 },
          { objectApiName: 'Lead', created: 0, updated: 4, deleted: 0, failed: 0 },
          { objectApiName: 'Case', created: 0, updated: 0, deleted: 2, failed: 0 },
        ],
      });
      // Deleted records went nowhere: the lineage carries the three others.
      const lineage = new LineageStore(deps.configStore).get('sync-audit-1');
      expect(lineage?.nodes.filter((n) => n.type === 'object').map((n) => n.label)).toEqual([
        'Account',
        'Contact',
        'Lead',
      ]);
    });

    it('records the records of an upsert as created or updated when the org said which', async () => {
      (deps.orgManager.getOrg as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Sandbox',
      });
      mockWorkingConnection();
      orchestratorAnswers({
        status: 'success',
        objectResults: [
          { ...objectResult('Contact', 'upsert', 6), upsertSplit: { created: 2, updated: 3 } },
        ],
      });

      await handler.handle(
        executeMsg(
          'sync-audit-split',
          syncConfigWithObjects([{ objectApiName: 'Contact', operation: 'upsert' }]),
        ),
      );

      const { entries } = new AuditTrailStore(deps.configStore).list();
      // The one record the answer said nothing of is counted apart.
      expect(entries[0].objects).toEqual([
        { objectApiName: 'Contact', created: 2, updated: 3, deleted: 0, failed: 0, upserted: 1 },
      ]);
    });

    it('records a sync Production Guard refused as stopped, and no run after it', async () => {
      deps.infraServices = {
        productionGuard: new ProductionGuard(),
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      (deps.orgManager.getOrg as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Production',
      });
      mockWorkingConnection();

      await handler.handle(
        executeMsg(
          'sync-audit-refused',
          syncConfigWithObjects([{ objectApiName: 'Account', operation: 'delete' }]),
        ),
      );

      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          operationId: 'sync-audit-refused',
          outcome: 'stopped',
          guard: 'refused',
          objects: [],
        }),
      ]);
    });

    it('records a scheduled sync that failed, as the run it was', async () => {
      mockGetConn.mockRejectedValue(new Error('connection failed'));

      await handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
      );

      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({ action: 'sync_execute', outcome: 'failure', objects: [] }),
      ]);
    });
  });

  describe('what a run creates, kept for its removal', () => {
    const CREATED = '001000000000101AAA';
    let dir: string;
    let creations: SyncRunCreations;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-creations-'));
      creations = nodeSyncRunCreations(dir);
      (deps.orgManager.getOrg as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Sandbox',
      });
      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn(),
        limitInfo: undefined,
      } as never);
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    /** An orchestrator that creates one account, and says whether its run was under way meanwhile. */
    function creatingOrchestrator(seen: { running?: boolean; runId?: string }): void {
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function (d: { creations?: SyncCreationRecorder }) {
          return {
            execute: vi.fn(async () => {
              seen.runId = d.creations?.runId;
              seen.running = seen.runId !== undefined && handler.isRunning(seen.runId);
              d.creations?.note('Account', [CREATED]);
              await d.creations?.flush();
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];
    }

    it('keeps what a run from the page created under its id, and when it ended', async () => {
      handler.setRunCreations(creations);
      const seen: { running?: boolean; runId?: string } = {};
      creatingOrchestrator(seen);

      await handler.handle(
        inboundRequest({
          id: 'sync-creates-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      expect(seen).toEqual({ runId: 'sync-creates-1', running: true });
      expect(handler.isRunning('sync-creates-1')).toBe(false);
      expect(await creations.get('sync-creates-1')).toMatchObject({
        configId: 'cfg-1',
        configName: 'sync-from-ui',
        targetOrgId: 'tgt-org',
        end: { status: 'success' },
        created: [{ objectApiName: 'Account', ids: [CREATED] }],
      });
    });

    it('names in the run’s file the field each object matched on, which its verification reads once the configuration is no longer saved', async () => {
      handler.setRunCreations(creations);
      creatingOrchestrator({});

      await handler.handle(
        inboundRequest({
          id: 'sync-keys-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      expect((await creations.get('sync-keys-1'))?.matchFields).toEqual({ Account: 'Ext_Id__c' });
    });

    it('says in the run’s file when its configuration keeps the emails and phone numbers as read', async () => {
      handler.setRunCreations(creations);
      creatingOrchestrator({});
      for (const [id, keeps] of [
        ['sync-contacts-1', {}],
        ['sync-contacts-2', { keepContactPoints: true }],
      ] as const) {
        await handler.handle(
          inboundRequest({
            id,
            type: 'sync:execute',
            timestamp: Date.now(),
            payload: { config: { ...validSyncConfig(), ...keeps } },
          } as BaseMessage),
        );
      }

      expect(await creations.get('sync-contacts-1')).not.toHaveProperty('keepContactPoints');
      expect((await creations.get('sync-contacts-2'))?.keepContactPoints).toBe(true);
    });

    it('keeps, under the run’s id, what a run of a configuration sent with no id created, so its removal finds it', async () => {
      // The bridge takes a configuration with no id, which the page always
      // gives and a host may not: its file was written with no configId, the
      // store read no line of it, and the removal answered "nothing to
      // remove" with 1,000 contacts the run wrote in the target.
      handler.setRunCreations(creations);
      creatingOrchestrator({});
      const anonymous = validSyncConfig();
      delete anonymous.id;

      await handler.handle(
        inboundRequest({
          id: 'sync-no-id-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: anonymous },
        } as BaseMessage),
      );

      expect(await creations.get('sync-no-id-1')).toMatchObject({
        configId: 'sync-no-id-1',
        end: { status: 'success' },
        created: [{ objectApiName: 'Account', ids: [CREATED] }],
      });
      expect((await creations.list()).map((run) => run.runId)).toContain('sync-no-id-1');
    });

    it('gives its run the runs this window keeps, its own read as under way, never as stopped', async () => {
      handler.setRunCreations(creations);
      const seen: { earlier?: EarlierRuns; running?: boolean } = {};
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function (d: {
          creations?: SyncCreationRecorder;
          earlierRuns?: EarlierRuns;
        }) {
          return {
            execute: vi.fn(async () => {
              seen.earlier = d.earlierRuns;
              seen.running = d.earlierRuns?.running?.(d.creations?.runId ?? '');
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-earlier-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      expect(seen.running).toBe(true);
      expect(seen.earlier?.target).toEqual({ targetOrgId: 'tgt-org' });
      expect(seen.earlier?.pathOf('sync-earlier-1')).toBe(creations.pathOf('sync-earlier-1'));
      expect(seen.earlier?.wayOut).toBe(panelWayOut);
      expect(handler.isRunning('sync-earlier-1')).toBe(false);
    });

    it('names the source by its Organization Id, in the run’s file and to what reads the runs before it', async () => {
      const SOURCE_ID = '00D000000000009AAA';
      handler.setRunCreations(creations);
      (deps.orgManager.getOrg as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (id: string) => ({ orgType: 'Sandbox', ...(id === 'src-org' ? { orgId: SOURCE_ID } : {}) }),
      );
      const seen: { earlier?: EarlierRuns } = {};
      deps.services = {
        getSandforgeSetting: vi.fn(() => 200),
        syncOrchestrator: vi.fn(function (d: {
          creations?: SyncCreationRecorder;
          earlierRuns?: EarlierRuns;
        }) {
          return {
            execute: vi.fn(async () => {
              seen.earlier = d.earlierRuns;
              d.creations?.note('Account', [CREATED]);
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-source-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      expect(seen.earlier?.sourceOrganizationId).toBe(SOURCE_ID);
      expect(await creations.get('sync-source-1')).toMatchObject({
        sourceOrgId: 'src-org',
        sourceOrganizationId: SOURCE_ID,
      });
    });

    it('keeps each call of a write as it goes and as it answers, before the object is done', async () => {
      handler.setRunCreations(creations);
      /** What the run had kept while its first call was under way, and once it answered. */
      const kept: unknown[] = [];
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function (d: { creations?: SyncCreationRecorder }) {
          return {
            execute: vi.fn(async () => {
              // The calls the run's writer makes, as the writer tells of them:
              // no note of the object's whole write follows here.
              const { calls } = vi.mocked(BulkDataWriter).mock.calls[0][0];
              calls?.sending('Account', 'insert', 2);
              await d.creations?.flush();
              kept.push(await creations.get('sync-calls-1'));
              calls?.answered('Account', 'insert', [
                { success: true, id: CREATED, errors: [] },
                { success: false, errors: ['REQUIRED_FIELD_MISSING'] },
              ]);
              // An update creates nothing, and is not written down.
              calls?.sending('Contact', 'update', 5);
              await d.creations?.flush();
              kept.push(await creations.get('sync-calls-1'));
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-calls-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      expect(kept[0]).toMatchObject({
        inFlight: { objectApiName: 'Account', rows: 2 },
        created: [],
      });
      expect(kept[1]).toMatchObject({ created: [{ objectApiName: 'Account', ids: [CREATED] }] });
      expect((kept[1] as { inFlight?: unknown }).inFlight).toBeUndefined();
    });

    it('keeps, before an update goes, what it writes over as a backup of the target, and names it in the run', async () => {
      handler.setRunCreations(creations);
      const HELD = '001000000000777AAA';
      const files: Array<{ operationId: string; objectApiName: string; records: unknown[] }> = [];
      handler.setBackupRecordStore({
        begin: async () => undefined,
        append: async (operationId, objectApiName, records) => {
          files.push({ operationId, objectApiName, records: [...records] });
        },
      });
      const query = vi.fn(async (soql: string) => ({
        done: true,
        records: soql.includes(HELD) ? [{ Id: HELD, Name: 'Before' }] : [],
      }));
      mockGetConn.mockResolvedValue({
        query,
        queryMore: vi.fn(),
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn(),
        limitInfo: undefined,
      } as never);
      let refusal: string | undefined = 'never asked';
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return {
            execute: vi.fn(async () => {
              const { calls } = vi.mocked(BulkDataWriter).mock.calls[0][0];
              refusal = await calls?.before?.('Account', 'update', [{ Id: HELD, Name: 'After' }]);
              calls?.sending('Account', 'update', 1);
              calls?.answered('Account', 'update', [{ success: true, id: HELD, errors: [] }]);
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-over-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      expect(refusal).toBeUndefined();
      expect(query).toHaveBeenCalledWith(
        `SELECT Id, Name, LastModifiedDate, LastModifiedById FROM Account WHERE Id IN ('${HELD}')`,
      );
      expect(files).toEqual([
        {
          operationId: 'sync-before-sync-over-1',
          objectApiName: 'Account',
          records: [{ Id: HELD, Name: 'Before' }],
        },
      ]);
      // Listed on the Restore tab as a backup of the target, its count said once the run ended.
      expect(deps.configStore.get('backup:sync-before-sync-over-1')).toMatchObject({
        orgId: 'tgt-org',
        origin: 'sync',
        runId: 'sync-over-1',
        objects: [{ objectApiName: 'Account', recordCount: 1 }],
        totalRecords: 1,
      });
      expect((await creations.get('sync-over-1'))?.overwritten).toEqual([
        { objectApiName: 'Account', backup: 'sync-before-sync-over-1', ids: [HELD] },
      ]);
    });

    it('keeps in that backup what the relations its deletions take hold, and names them in the run', async () => {
      handler.setRunCreations(creations);
      const RELATION = '07k000000000001AAA';
      const files: unknown[] = [];
      handler.setBackupRecordStore({
        begin: async () => undefined,
        append: async (_operationId, objectApiName, records) =>
          void files.push([objectApiName, ...records]),
      });
      const held = { Id: RELATION, ContactId: '003000000000001AAA', Roles: 'Influencer' };
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function (
          d: Pick<SyncOrchestratorDeps, 'creations' | 'keepRelations'>,
        ) {
          return {
            execute: vi.fn(async () => {
              await d.keepRelations?.([held]);
              d.creations?.deleted?.('AccountContactRelation', [RELATION]);
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-relations-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      expect(files).toEqual([['AccountContactRelation', held]]);
      expect((await creations.get('sync-relations-1'))?.relationsKept).toEqual({
        backup: 'sync-before-sync-relations-1',
        ids: [RELATION],
      });
    });

    it('keeps the id of a Bulk API job once the org has opened it, and whether it upserts', async () => {
      // A Seed run kept it, a Sync run did not: a window closed while the job
      // ran left its records in the target, and the run listed none of them.
      handler.setRunCreations(creations);
      const JOB = '750000000000001AAA';
      const kept: unknown[] = [];
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function (d: { creations?: SyncCreationRecorder }) {
          return {
            execute: vi.fn(async () => {
              const { calls } = vi.mocked(BulkDataWriter).mock.calls[0][0];
              calls?.sending('Account', 'upsert', 300);
              calls?.opened?.('Account', 'upsert', 300, JOB);
              await d.creations?.flush();
              kept.push(await creations.get('sync-job-1'));
              // An update's job creates nothing of the run's, and is not kept.
              calls?.answered('Account', 'upsert', []);
              calls?.sending('Contact', 'update', 300);
              calls?.opened?.('Contact', 'update', 300, JOB);
              await d.creations?.flush();
              kept.push(await creations.get('sync-job-1'));
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-job-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      expect(kept[0]).toMatchObject({
        inFlight: { objectApiName: 'Account', rows: 300, job: JOB, upsert: true },
      });
      expect((kept[1] as { inFlight?: unknown }).inFlight).toBeUndefined();
    });

    it('names in the run the records a Bulk API job created and matched to no row, so its removal reaches them', async () => {
      handler.setRunCreations(creations);
      const OF_NO_ROW = '001000000000888AAA';
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return {
            execute: vi.fn(async () => {
              const { calls } = vi.mocked(BulkDataWriter).mock.calls[0][0];
              calls?.sending('Account', 'insert', 2);
              calls?.answered(
                'Account',
                'insert',
                [
                  { success: true, id: CREATED, errors: [] },
                  { success: false, errors: ['No result for this row'] },
                ],
                undefined,
                { ids: [OF_NO_ROW], created: [OF_NO_ROW] },
              );
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-no-row-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      expect(await creations.get('sync-no-row-1')).toMatchObject({
        created: [{ objectApiName: 'Account', ids: [CREATED, OF_NO_ROW] }],
      });
    });

    it('dates the run’s first write by its first call, an update before anything was created', async () => {
      // The sweep of its removal starts there: what the target's flows did on
      // the records it updated first was left out of a window that began at
      // its first creation.
      handler.setRunCreations(creations);
      let updated: string | undefined;
      let inserting: string | undefined;
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return {
            execute: vi.fn(async () => {
              const { calls } = vi.mocked(BulkDataWriter).mock.calls[0][0];
              updated = new Date().toISOString();
              calls?.sending('Account', 'update', 3);
              await new Promise((resolve) => setTimeout(resolve, 5));
              inserting = new Date().toISOString();
              calls?.sending('Contact', 'insert', 1);
              calls?.answered('Contact', 'insert', [{ success: true, id: CREATED, errors: [] }]);
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-first-1',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      const run = await creations.get('sync-first-1');
      expect(Date.parse(run?.firstWrittenAt ?? '')).toBeGreaterThanOrEqual(
        Date.parse(updated ?? ''),
      );
      expect(Date.parse(run?.firstWrittenAt ?? '')).toBeLessThan(Date.parse(inserting ?? ''));
      expect(run?.created).toEqual([{ objectApiName: 'Contact', ids: [CREATED] }]);
    });

    it('keeps what a scheduled run and a pipeline run created too', async () => {
      handler.setRunCreations(creations);
      creatingOrchestrator({});
      const config = validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig;

      await handler.executeScheduled(config);
      await handler.executeScheduled(config, 'pipeline');

      const kept = await creations.list();
      expect(kept).toHaveLength(2);
      for (const run of kept) {
        expect(run).toMatchObject({ created: [{ objectApiName: 'Account', ids: [CREATED] }] });
      }
    });

    it('hands a run of a saved configuration what its earlier runs wrote, and forgets it with the configuration', async () => {
      handler.setRunCreations(creations);
      const orgs = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
      const SOURCE_ACCOUNT = '001000000000001AAA';
      await creations.idMap().record('cfg-1', orgs, 'Account', [[SOURCE_ACCOUNT, CREATED]]);
      const seen: Array<ReadonlyMap<string, string> | null | undefined> = [];
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function (d: { idMap?: SyncIdMapStore }) {
          return {
            execute: vi.fn(async () => {
              seen.push(await d.idMap?.load('cfg-1', orgs));
              return { status: 'success', objectResults: [] };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];
      const config = validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig;

      // Not saved: nobody runs it again, and it reads nothing.
      await handler.executeScheduled(config);
      new SyncConfigStore(deps.configStore).save(config);
      await handler.executeScheduled(config);

      expect(seen).toEqual([null, new Map([[SOURCE_ACCOUNT.slice(0, 15), CREATED]])]);

      await handler.handle(
        inboundRequest({
          id: 'sync-delete-cfg',
          type: 'sync:config:delete',
          timestamp: Date.now(),
          payload: { id: 'cfg-1' },
        } as BaseMessage),
      );
      expect((await creations.idMap().load('cfg-1', orgs)).size).toBe(0);
    });

    it('keeps nothing without a place to keep it', async () => {
      const seen: { running?: boolean; runId?: string } = {};
      creatingOrchestrator(seen);

      await handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
      );

      expect(seen.runId).toBeUndefined();
      expect(await creations.list()).toEqual([]);
    });
  });

  describe('execution history for failed runs', () => {
    /** Wire the real logger + store over the in-memory ConfigStore mock. */
    function wireRealHistory(): SyncHistoryStore {
      const store = new SyncHistoryStore(deps.configStore);
      handler.setHistoryLogger(new SyncExecutionLogger(store));
      return store;
    }

    it('records a sync that threw, and its snapshot is re-runnable', async () => {
      const store = wireRealHistory();
      mockGetConn.mockRejectedValue(new Error('connection failed'));

      const msg: InboundRequest & {
        payload: { config: Record<string, unknown> };
      } = inboundRequest({
        id: 'sync-history-fail',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: validSyncConfig() },
      });

      await handler.handle(msg);

      // The run that failed is exactly the one the history panel must show:
      // without it, "re-run" is unreachable for the runs that need it.
      const entries = store.list();
      expect(entries).toHaveLength(1);
      expect(entries[0].result.status).toBe('failure');
      expect(entries[0].result.operationId).toBe('sync-history-fail');
      expect(entries[0].result.configId).toBe('cfg-1');
      expect(entries[0].triggeredBy).toBe('manual');

      // And the persisted snapshot really drives `sync:history:rerun`.
      mockGetConn.mockClear();
      await handler.rerunFromSnapshot(
        inboundRequest({
          id: 'sync-history-rerun',
          type: 'sync:history:rerun',
          timestamp: Date.now(),
        }),
        entries[0].configSnapshot,
      );
      expect(mockGetConn).toHaveBeenCalled();
      const afterRerun = store.list();
      expect(afterRerun).toHaveLength(2);
      expect(afterRerun.map((e) => e.triggeredBy)).toContain('rerun');
    });

    it('records a failed scheduled run', async () => {
      const store = wireRealHistory();
      mockGetConn.mockRejectedValue(new Error('connection failed'));

      const result = await handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
      );

      expect(result.status).toBe('failure');
      const entries = store.list();
      expect(entries).toHaveLength(1);
      expect(entries[0].triggeredBy).toBe('schedule');
      expect(entries[0].result.status).toBe('failure');
    });

    it("records a pipeline step's run as a pipeline's: in the history, Live Operations and the audit trail", async () => {
      const store = wireRealHistory();
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      mockGetConn.mockRejectedValue(new Error('connection failed'));

      await handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
        'pipeline',
      );

      // It was a schedule's, and "Scheduled sync", whoever started the pipeline.
      expect(store.list().map((entry) => entry.triggeredBy)).toEqual(['pipeline']);
      const [op] = tracker.getAll();
      expect(op.description).toBe('Pipeline sync of 1 object(s)');
      expect(op.operationId.startsWith('sync:pipeline:')).toBe(true);
      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          action: 'sync_execute',
          outcome: 'failure',
          details: { triggeredBy: 'pipeline' },
        }),
      ]);
      tracker.dispose();
    });

    it('never lets a history-logging failure mask the sync error', async () => {
      handler.setHistoryLogger({
        logExecution: vi.fn(function () {
          throw new Error('history store full');
        }),
      } as unknown as SyncExecutionLogger);
      mockGetConn.mockRejectedValue(new Error('connection failed'));

      const result = await handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
      );

      expect(result.status).toBe('failure');
      expect(deps.log).toHaveBeenCalledWith(
        expect.stringContaining('[WARN] sync history logging failed: history store full'),
      );
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const posted = postToWebview.mock.calls.map(
        (c) => c[0] as BaseMessage & { payload: { message?: string } },
      );
      const syncErrors = posted.filter((m) => m.type === 'sync:error');
      expect(syncErrors).toHaveLength(1);
      expect(syncErrors[0].payload.message).toBe('connection failed');
    });
  });

  describe('the source read is paginated, and a bound that cuts it is announced', () => {
    /**
     * One row as a real read of every field of Account returns it:
     * `attributes` plus ~35 columns. A three-field fixture pages exactly the
     * same way and proves nothing about what a real page costs or carries.
     */
    function accountRow(index: number): Record<string, unknown> {
      const id = `001AB000${String(index).padStart(6, '0')}`;
      return {
        attributes: {
          type: 'Account',
          url: `/services/data/v62.0/sobjects/Account/${id}`,
        },
        Id: id,
        IsDeleted: false,
        MasterRecordId: null,
        Name: `Account ${index}`,
        Type: 'Customer - Direct',
        ParentId: null,
        BillingStreet: `${index} rue de la Paix`,
        BillingCity: 'Paris',
        BillingState: 'IDF',
        BillingPostalCode: '75002',
        BillingCountry: 'France',
        ShippingStreet: `${index} rue de la Paix`,
        ShippingCity: 'Paris',
        ShippingState: 'IDF',
        ShippingPostalCode: '75002',
        ShippingCountry: 'France',
        Phone: '+33 1 23 45 67 89',
        Fax: null,
        AccountNumber: `CD${index}`,
        Website: 'https://example.invalid',
        Sic: '5712',
        Industry: 'Technology',
        AnnualRevenue: 1_000_000 + index,
        NumberOfEmployees: 42,
        Ownership: 'Private',
        TickerSymbol: null,
        Description: 'Seeded by the sync test double.',
        Rating: 'Warm',
        Site: null,
        OwnerId: '005AB0000012345',
        CreatedDate: '2026-01-01T00:00:00.000+0000',
        CreatedById: '005AB0000012345',
        LastModifiedDate: '2026-02-01T00:00:00.000+0000',
        LastModifiedById: '005AB0000012345',
        SystemModstamp: '2026-02-01T00:00:00.000+0000',
        LastActivityDate: null,
      };
    }

    /**
     * A connection double that behaves like the API the handler talks to:
     * `query` honours the `LIMIT` clause of the SOQL it is given, returns one
     * page at a time, and hands back a cursor for the rest. A double that
     * ignores `LIMIT` hides the whole defect — it pages happily while the real
     * org stops at the limit and says `done: true`.
     */
    function createOrgConnection(total: number, pageSize: number) {
      const page = (cap: number, offset: number) => {
        const count = Math.max(0, Math.min(pageSize, cap - offset));
        const next = offset + count;
        const done = next >= cap;
        return {
          totalSize: cap,
          done,
          records: Array.from({ length: count }, (_, i) => accountRow(offset + i)),
          // The cursor carries the cap so the double stays stateless.
          ...(done
            ? {}
            : {
                nextRecordsUrl: `/services/data/v62.0/query/01g000-${cap}-${next}`,
              }),
        };
      };
      return {
        query: vi.fn(async (soql: string) => {
          const limit = /\bLIMIT\s+(\d+)/i.exec(soql);
          return page(limit ? Math.min(Number(limit[1]), total) : total, 0);
        }),
        queryMore: vi.fn(async (url: string) => {
          const [, cap, offset] = url.split('-');
          return page(Number(cap), Number(offset));
        }),
        // The fields a read names, as the org describes them.
        describe: vi.fn(async () => ({
          fields: Object.keys(accountRow(0))
            .filter((name) => name !== 'attributes')
            .map((name) => ({ name })),
        })),
        sobject: vi.fn().mockReturnValue({
          create: vi.fn().mockResolvedValue([]),
          upsert: vi.fn().mockResolvedValue([]),
          update: vi.fn().mockResolvedValue([]),
          destroy: vi.fn().mockResolvedValue([]),
        }),
        limitInfo: undefined,
      };
    }

    /** Shape of the query function the handler hands to the orchestrator. */
    type QueryFn = (
      orgId: string,
      objectConfig: import('@sandforge/shared').SyncObjectConfig,
    ) => Promise<Record<string, unknown>[]>;

    /**
     * The settings the handler reads: a batch of 200, and the read bound
     * `sandforge.sync.maxRecordsPerObject` as the test sets it, its default
     * when the test sets none.
     */
    function settingsAsked(readCap: unknown) {
      return function (key: string, fallback: unknown): unknown {
        if (key === 'sync.maxRecordsPerObject') return readCap ?? fallback;
        return 200;
      };
    }

    /**
     * Run `sync:execute` and hand back the `querySource` closure the handler
     * built for the orchestrator — the code under test.
     */
    /**
     * Both read closures, with a distinct org type per side.
     *
     * The single-tier version of this helper could not have caught the
     * inversion below: it made both orgs the same type, which is exactly the
     * case where reading the tier from the source alone looks correct.
     */
    async function captureQueryFns(
      sourceType: string,
      targetType: string = sourceType,
      readCap?: unknown,
    ): Promise<{ querySource: QueryFn; queryTarget: TargetByKeyFn }> {
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockImplementation(function (
        id: string,
      ) {
        return {
          orgType: id === validSyncConfig().sourceOrgId ? sourceType : targetType,
        };
      });
      let both: { querySource: QueryFn; queryTarget: TargetByKeyFn } | undefined;
      deps.services = {
        getSandforgeSetting: vi.fn(settingsAsked(readCap)),
        syncOrchestrator: vi.fn(function (d: unknown) {
          both = d as { querySource: QueryFn; queryTarget: TargetByKeyFn };
          return {
            execute: vi.fn().mockResolvedValue({ status: 'completed' }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: `sync-perf04-${sourceType}-${targetType}`,
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      if (!both) throw new Error('syncOrchestrator was never called');
      return both;
    }

    async function captureQuerySource(orgType: string, readCap?: unknown): Promise<QueryFn> {
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType,
      });
      let captured: { querySource: QueryFn } | undefined;
      deps.services = {
        getSandforgeSetting: vi.fn(settingsAsked(readCap)),
        syncOrchestrator: vi.fn(function (d: unknown) {
          captured = d as { querySource: QueryFn };
          return {
            execute: vi.fn().mockResolvedValue({ status: 'completed' }),
          };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: `sync-perf04-${orgType}`,
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      if (!captured) throw new Error('syncOrchestrator was never called');
      return captured.querySource;
    }

    /** The object config the wizard produces for `Account`. */
    function accountConfig(): import('@sandforge/shared').SyncObjectConfig {
      return (validSyncConfig().objects as import('@sandforge/shared').SyncObjectConfig[])[0];
    }

    /** Every `notification` message posted to the webview. */
    function notifications(): Array<{
      level: string;
      title: string;
      message: string;
      code?: string;
      params?: Record<string, string | number>;
    }> {
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      return postToWebview.mock.calls
        .map(
          (c) =>
            c[0] as BaseMessage & {
              payload: {
                level: string;
                title: string;
                message: string;
                code?: string;
                params?: Record<string, string | number>;
              };
            },
        )
        .filter((m) => m.type === 'notification')
        .map((m) => m.payload);
    }

    it('reads every page of a sandbox source, not just the first', async () => {
      const conn = createOrgConnection(6_000, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const querySource = await captureQuerySource('Sandbox');
      const records = await querySource('src-org', accountConfig());

      // The whole object, not the first page: 6 000 rows over three pages.
      expect(records).toHaveLength(6_000);
      expect(conn.queryMore).toHaveBeenCalledTimes(2);
      // And no server-side truncation to hide behind.
      expect(conn.query.mock.calls[0][0]).not.toMatch(/\bLIMIT\b/i);
      expect(notifications()).toHaveLength(0);
    });

    /**
     * An SFDMU export carries a read order, and the importer keeps it. It is
     * appended to the real read, between the filter and any limit, and checked
     * again where it becomes query text: an ORDER BY ends the statement, so
     * whatever followed it would run.
     */
    it('reads in the order the configuration names', async () => {
      const conn = createOrgConnection(10, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const querySource = await captureQuerySource('Sandbox');
      await querySource('src-org', { ...accountConfig(), orderBy: 'Name ASC NULLS LAST' });

      expect(conn.query.mock.calls[0][0]).toMatch(/ ORDER BY Name ASC NULLS LAST$/);
    });

    it('refuses an order that carries more than a sort, before any query leaves', async () => {
      const conn = createOrgConnection(10, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const querySource = await captureQuerySource('Sandbox');

      await expect(
        querySource('src-org', { ...accountConfig(), orderBy: 'Id ASC LIMIT 1' }),
      ).rejects.toThrow();
      expect(conn.query).not.toHaveBeenCalled();
    });

    /** The count closure the handler hands the orchestrator for the Grappe threshold. */
    async function captureCountSource(
      orgType: string,
    ): Promise<(orgId: string, objectConfig: ReturnType<typeof accountConfig>) => Promise<number>> {
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType });
      let captured:
        | { countSource?: (orgId: string, o: ReturnType<typeof accountConfig>) => Promise<number> }
        | undefined;
      deps.services = {
        getSandforgeSetting: vi.fn(settingsAsked(undefined)),
        syncOrchestrator: vi.fn(function (d: unknown) {
          captured = d as typeof captured;
          return { execute: vi.fn().mockResolvedValue({ status: 'completed' }) };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: `sync-count-${orgType}`,
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      if (!captured?.countSource) throw new Error('the orchestrator was handed no countSource');
      return captured.countSource;
    }

    it('counts the source with the read filter, for the Grappe threshold', async () => {
      const conn = createOrgConnection(6_000, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const countSource = await captureCountSource('Sandbox');
      const total = await countSource('src-org', {
        ...accountConfig(),
        where: "Industry = 'Tech'",
      });

      expect(total).toBe(6_000);
      expect(conn.query.mock.calls[0][0]).toBe(
        "SELECT COUNT() FROM Account WHERE Industry = 'Tech'",
      );
      expect(conn.queryMore).not.toHaveBeenCalled();
    });

    it('counts a production source no further than its read cap', async () => {
      const conn = createOrgConnection(100_000, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const countSource = await captureCountSource('Production');
      const querySource = await captureQuerySource('Production');
      const read = await querySource('src-org', accountConfig());

      expect(await countSource('src-org', accountConfig())).toBe(read.length);
    });

    it('counts a sandbox source no further than its read bound', async () => {
      const conn = createOrgConnection(60_000, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const countSource = await captureCountSource('Sandbox');
      const querySource = await captureQuerySource('Sandbox');
      const read = await querySource('src-org', accountConfig());

      expect(read.length).toBeLessThan(60_000);
      expect(await countSource('src-org', accountConfig())).toBe(read.length);
    });

    it('tells a delta read that a bound cut it short, so its object keeps its watermark', async () => {
      const conn = createOrgConnection(1_000_000, 10);
      mockGetConn.mockResolvedValue(conn as never);
      const querySource = (await captureQuerySource('Sandbox')) as unknown as (
        orgId: string,
        objectConfig: import('@sandforge/shared').SyncObjectConfig,
        read: import('../../modules/sync/SyncOrchestrator.js').SourceRead,
      ) => Promise<Record<string, unknown>[]>;
      const onBoundReached = vi.fn();

      await querySource('src-org', accountConfig(), {
        changedSince: '2026-10-13T08:55:00Z',
        onBoundReached,
      });

      // At the highest bound: none to raise.
      expect(onBoundReached.mock.calls).toEqual([[false]]);
      expect(conn.query.mock.calls[0][0]).toMatch(
        /^SELECT Id, IsDeleted, .+, LastActivityDate FROM Account WHERE SystemModstamp > 2026-10-13T08:55:00Z$/,
      );
    });

    it('says nothing to a delta read that reached the end of the object', async () => {
      const conn = createOrgConnection(6_000, 2_000);
      mockGetConn.mockResolvedValue(conn as never);
      const querySource = (await captureQuerySource('Sandbox')) as unknown as (
        orgId: string,
        objectConfig: import('@sandforge/shared').SyncObjectConfig,
        read: import('../../modules/sync/SyncOrchestrator.js').SourceRead,
      ) => Promise<Record<string, unknown>[]>;
      const onBoundReached = vi.fn();

      await querySource('src-org', accountConfig(), { onBoundReached });

      expect(onBoundReached).not.toHaveBeenCalled();
    });

    it('says so when a read bound cuts the object short', async () => {
      // A cursor that never ends. Small pages so the 500-page bound is the one
      // reached: 500 pages of 2 000 rows would materialise a million records
      // in the test for the identical code path.
      const conn = createOrgConnection(1_000_000, 10);
      mockGetConn.mockResolvedValue(conn as never);

      const querySource = await captureQuerySource('Sandbox');
      const records = await querySource('src-org', accountConfig());

      expect(records).toHaveLength(5_000);
      const warned = notifications().filter((n) => n.level === 'warning');
      expect(warned).toHaveLength(1);
      expect(warned[0].message).toContain('Account');
      expect(warned[0].message).toContain('5000 record(s)');
      // The pages are what stopped it here, short of the records' bound.
      expect(warned[0].message).toContain('(bound: 500 pages)');
      expect(warned[0].message).not.toContain('50000 records');
      // The side matters: a short read means something different on each.
      expect(warned[0].message).toContain('from the source');
      expect(warned[0].message).toContain('copies a subset');
      expect(deps.log).toHaveBeenCalledWith(
        expect.stringContaining(
          '[WARN] sync:execute Account (source): read stopped at 5000 record(s)',
        ),
      );
    });

    it('reads a production-tier source past 500 records, with no LIMIT, to the bound of the setting', async () => {
      // A production org, a Developer Edition among them, was read under
      // `LIMIT 500` with no order: 500 records of no particular kind, under a
      // notice whose two ways out lifted nothing. The run's gate holds what it
      // spends of the target's requests; the setting bounds what it holds.
      const conn = createOrgConnection(1_200, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const querySource = await captureQuerySource('Production');
      const records = await querySource('src-org', accountConfig());

      expect(records).toHaveLength(1_200);
      expect(conn.query.mock.calls[0][0]).not.toMatch(/\bLIMIT\b/i);
      expect(notifications()).toHaveLength(0);
    });

    it('reads the source of a sandbox -> production sync to the bound, and the production target by the keys asked', async () => {
      // The target was read whole to the same bound: a record it held past it
      // was compared with nothing, and written over.
      const conn = createOrgConnection(100_000, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const { querySource, queryTarget } = await captureQueryFns('Sandbox', 'Production', 1_000);
      expect(await querySource('src-org', accountConfig())).toHaveLength(1_000);
      for (const [soql] of conn.query.mock.calls) expect(String(soql)).not.toMatch(/\bLIMIT\b/i);

      conn.query.mockReset().mockResolvedValue({ totalSize: 0, done: true, records: [] });
      const keys = Array.from({ length: 300 }, (_, n) => String(accountRow(n).Id));
      await queryTarget('tgt-org', accountConfig(), 'Id', keys);

      expect(conn.query).toHaveBeenCalledTimes(2);
      for (const [soql] of conn.query.mock.calls) {
        expect(String(soql)).toMatch(/ FROM Account WHERE Id IN \('/);
      }
    });

    it('stops at sandforge.sync.maxRecordsPerObject, and says how to read the rest or copy a sample', async () => {
      const conn = createOrgConnection(3_542, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const querySource = await captureQuerySource('Production', 1_000);
      const records = await querySource('src-org', accountConfig());

      expect(records).toHaveLength(1_000);
      const warned = notifications().filter((n) => n.level === 'warning');
      expect(warned).toHaveLength(1);
      expect(warned[0].message).toContain('only 1000 record(s) were read from the source');
      // The bound that cut it, and no other: "/ 500 pages" followed it, the
      // pages a read of 1,000 records never reaches.
      expect(warned[0].message).toContain(
        '(bound: 1000 records (sandforge.sync.maxRecordsPerObject)) —',
      );
      expect(warned[0].message).not.toContain('pages');
      // What lifts it, and what else gets a copy that fits: never a filter
      // or a split run offered against a cap they cannot lift.
      expect(warned[0].message).toContain(
        'raise the sandforge.sync.maxRecordsPerObject setting (50000 at most)',
      );
      expect(warned[0].message).toContain('a filter on CreatedDate, one range per run');
      expect(warned[0].message).toContain(
        'Forge, with Depth ALL and Records per object set to A sample that fits the target',
      );
      expect(warned[0].message).not.toContain('split the run');
      // And what the panel says it by in its own language.
      expect(warned[0]).toMatchObject({
        code: 'SYNC_READ_CUT',
        params: { object: 'Account', count: 1_000 },
      });
    });

    it('holds a hand-edited setting past 50 000 to 50 000', async () => {
      const conn = createOrgConnection(60_000, 2_000);
      mockGetConn.mockResolvedValue(conn as never);

      const querySource = await captureQuerySource('Sandbox', 900_000);
      const records = await querySource('src-org', accountConfig());

      expect(records).toHaveLength(50_000);
      const [warned] = notifications().filter((n) => n.level === 'warning');
      // Nothing to raise past the most a run holds: only the slices and the sample.
      expect(warned.message).not.toContain('raise');
      expect(warned.message).toContain('a filter on CreatedDate');
      expect(warned).toMatchObject({
        code: 'SYNC_READ_CUT_AT_MOST',
        params: { object: 'Account', count: 50_000 },
      });
    });

    it('names the fields from the describe, never sending the FIELDS(ALL) the org refuses without a LIMIT of 200', async () => {
      // Asked first, FIELDS(ALL) was refused on every read: a request per
      // object, and a retry of the whole read wherever the refusal passed
      // for one worth retrying.
      const conn = createOrgConnection(3, 2_000);
      conn.describe.mockResolvedValue({
        fields: [{ name: 'Id' }, { name: 'Name' }, { name: 'Custom__c' }],
      });
      mockGetConn.mockResolvedValue(conn as never);

      const querySource = await captureQuerySource('Sandbox');
      const records = await querySource('src-org', accountConfig());

      expect(records).toHaveLength(3);
      expect(conn.describe).toHaveBeenCalledWith('Account');
      expect(conn.query.mock.calls.map(([soql]) => soql)).toEqual([
        'SELECT Id, Name, Custom__c FROM Account',
      ]);
      expect(notifications()).toHaveLength(0);
    });

    it('refuses an object the source describes without a field, before any query leaves', async () => {
      const conn = createOrgConnection(3, 2_000);
      conn.describe.mockResolvedValue({ fields: [] });
      mockGetConn.mockResolvedValue(conn as never);

      const querySource = await captureQuerySource('Sandbox');

      await expect(querySource('src-org', accountConfig())).rejects.toThrow(
        describesNoField('Account', 'source org'),
      );
      expect(conn.query).not.toHaveBeenCalled();
    });

    describe('an object too wide to name its fields in one query', () => {
      /** 700 custom fields: some 18 000 characters of names once encoded in the URL. */
      const wideFields = [
        'Id',
        'Name',
        ...Array.from({ length: 700 }, (_, i) => `Custom_Field_${String(i).padStart(3, '0')}__c`),
      ];

      /**
       * An org of `total` such accounts that answers the fields a statement
       * names, honours `Id IN` and LIMIT, pages by 2 000, and refuses a URL
       * past what it holds, as Salesforce does with a 414.
       */
      function wideOrgConnection(total: number) {
        const idOf = (n: number): string => `001AB${String(n).padStart(10, '0')}AAA`;
        const conn = createOrgConnection(total, 2_000);
        conn.describe.mockResolvedValue({ fields: wideFields.map((name) => ({ name })) });
        conn.query.mockImplementation(async (soql: string) => {
          if (encodeURIComponent(soql).length > 15_400) {
            throw Object.assign(new Error('URI Too Long'), { errorCode: 'ERROR_HTTP_414' });
          }
          const named = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
          const ids = new Set([...soql.matchAll(/'(001AB\d{10}AAA)'/g)].map((m) => m[1]));
          const limit = /\bLIMIT (\d+)$/.exec(soql);
          const records = Array.from({ length: total }, (_, n) => idOf(n + 1))
            .filter((id) => ids.size === 0 || ids.has(id))
            .slice(0, limit ? Number(limit[1]) : 2_000)
            .map((Id) =>
              Object.fromEntries(named.map((field) => [field, field === 'Id' ? Id : 'v'])),
            );
          return { totalSize: records.length, done: true, records };
        });
        return conn;
      }

      it('reads every field of a sandbox source, every statement within the URL', async () => {
        const conn = wideOrgConnection(1_200);
        mockGetConn.mockResolvedValue(conn as never);

        const querySource = await captureQuerySource('Sandbox');
        const records = await querySource('src-org', accountConfig());

        expect(records).toHaveLength(1_200);
        expect(Object.keys(records[1_199])).toHaveLength(wideFields.length);
        for (const [soql] of conn.query.mock.calls) {
          expect(encodeURIComponent(String(soql)).length).toBeLessThanOrEqual(14_000);
        }
      });

      it('copies every row of a production-tier source in column groups, not 200, and says nothing of a cap', async () => {
        const conn = wideOrgConnection(2_000);
        mockGetConn.mockResolvedValue(conn as never);

        const querySource = await captureQuerySource('Production');
        const records = await querySource('src-org', accountConfig());

        expect(records).toHaveLength(2_000);
        expect(records[1_999]?.['Custom_Field_699__c']).toBe('v');
        expect(conn.query.mock.calls[0][0]).not.toMatch(/\bLIMIT\b/);
        expect(conn.query.mock.calls.some(([soql]) => String(soql).includes('FIELDS('))).toBe(
          false,
        );
        expect(notifications().filter((n) => n.level === 'warning')).toHaveLength(0);
      });
    });
  });

  describe('the WHERE clause is checked again where it becomes query text', () => {
    function queryConnection() {
      return {
        query: vi.fn(async () => ({ totalSize: 0, done: true, records: [] })),
        queryMore: vi.fn(),
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }, { name: 'Name' }] }),
        sobject: vi.fn(),
        limitInfo: undefined,
      };
    }

    async function captureQuerySource(): Promise<
      (
        orgId: string,
        objectConfig: import('@sandforge/shared').SyncObjectConfig,
      ) => Promise<unknown>
    > {
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });
      let captured:
        | {
            querySource: (
              orgId: string,
              objectConfig: import('@sandforge/shared').SyncObjectConfig,
            ) => Promise<unknown>;
          }
        | undefined;
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function (d: unknown) {
          captured = d as typeof captured;
          return { execute: vi.fn().mockResolvedValue({ status: 'success' }) };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-where-build',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );
      if (!captured) throw new Error('syncOrchestrator was never called');
      return captured.querySource;
    }

    function accountConfig(where: string): import('@sandforge/shared').SyncObjectConfig {
      const [object] = validSyncConfig().objects as import('@sandforge/shared').SyncObjectConfig[];
      return { ...object, where };
    }

    it('refuses a WHERE that ends the statement, before any query leaves', async () => {
      const conn = queryConnection();
      mockGetConn.mockResolvedValue(conn as never);
      const querySource = await captureQuerySource();

      await expect(querySource('src-org', accountConfig('Id != null LIMIT 1'))).rejects.toThrow(
        'Invalid SOQL WHERE clause',
      );
      expect(conn.query).not.toHaveBeenCalled();
    });

    it('sends a filter whose literal spells a keyword unchanged', async () => {
      const conn = queryConnection();
      mockGetConn.mockResolvedValue(conn as never);
      const querySource = await captureQuerySource();

      await querySource('src-org', accountConfig("Status__c = 'Delete pending'"));

      expect(conn.query).toHaveBeenCalledWith(
        "SELECT Id, Name FROM Account WHERE Status__c = 'Delete pending'",
      );
    });
  });

  describe('sync:describe-global leaves out objects whose content is a file', () => {
    it('does not offer Attachment, ContentVersion or Document', async () => {
      mockGetConn.mockResolvedValue({
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: ['Account', 'Attachment', 'ContentVersion', 'Document', 'Contact'].map(
            (name) => ({ name, createable: true, queryable: true }),
          ),
        }),
        limitInfo: undefined,
      } as never);

      await handler.handle(
        inboundRequest({
          id: 'req-global-binary',
          type: 'sync:describe-global',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        }),
      );

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { objects: string[] };
      };
      expect(response.payload.objects).toEqual(['Account', 'Contact']);
    });

    it('does not offer what Forge never copies either: history, sharing, jobs, file links', async () => {
      mockGetConn.mockResolvedValue({
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: [
            'Account',
            'AccountHistory',
            'AccountShare',
            'AsyncApexJob',
            'LoginHistory',
            'ContentDocumentLink',
            'Contact',
          ].map((name) => ({ name, createable: true, queryable: true })),
        }),
        limitInfo: undefined,
      } as never);

      await handler.handle(
        inboundRequest({
          id: 'req-global-never-copied',
          type: 'sync:describe-global',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        }),
      );

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { objects: string[] };
      };
      expect(response.payload.objects).toEqual(['Account', 'Contact']);
    });

    it("offers a managed package's objects, which only Forge's discovery leaves out", async () => {
      mockGetConn.mockResolvedValue({
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: ['Account', 'vlocity_ins__Party__c', 'vlocity_ins__Party__History'].map(
            (name) => ({ name, createable: true, queryable: true }),
          ),
        }),
        limitInfo: undefined,
      } as never);

      await handler.handle(
        inboundRequest({
          id: 'req-global-managed-package',
          type: 'sync:describe-global',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        }),
      );

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { objects: string[] };
      };
      expect(response.payload.objects).toEqual(['Account', 'vlocity_ins__Party__c']);
    });
  });

  describe('sync:describe-global asked with the target', () => {
    it('offers what a read-only source user may read, and shows apart what the target user may not create', async () => {
      // Read from the source alone, the list held only what the source's
      // user may create: a read-only user got "No objects configured".
      const global = (sobjects: Array<[string, boolean, boolean?]>) => ({
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: sobjects.map(([name, createable, updateable]) => ({
            name,
            createable,
            updateable: updateable ?? createable,
            queryable: true,
          })),
        }),
        limitInfo: undefined,
      });
      const source = global([
        ['Account', false],
        ['Contact', false],
        ['Case', true],
        ['Invoice__c', true],
        ['UserRecordAccess', false],
      ]);
      const target = global([
        ['Account', true],
        ['Contact', false, true],
        ['Case', false],
        ['UserRecordAccess', false],
      ]);
      mockGetConn.mockImplementation(
        async (orgId: string) => (orgId === 'org-target' ? target : source) as never,
      );

      await handler.handle(
        inboundRequest({
          id: 'req-global-target',
          type: 'sync:describe-global',
          timestamp: Date.now(),
          payload: { orgId: 'org-source', targetOrgId: 'org-target' },
        }),
      );

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { objects: string[]; unwritable?: unknown };
      };
      expect(response.payload.objects).toEqual(['Account', 'Contact']);
      expect(response.payload.unwritable).toEqual([
        { objectApiName: 'Case', why: 'notCreateable' },
        { objectApiName: 'Invoice__c', why: 'notInTarget' },
      ]);
    });
  });

  describe('field types are compared across both orgs before anything is written', () => {
    type DescribedField = {
      name: string;
      type: string;
      createable?: boolean;
      updateable?: boolean;
    };

    /** A connection whose describe answers `fields` and whose writes are spies. */
    function orgConnection(fields: DescribedField[]) {
      const sobject = {
        create: vi.fn().mockResolvedValue([]),
        upsert: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue([]),
        destroy: vi.fn().mockResolvedValue([]),
      };
      return {
        describe: vi.fn().mockResolvedValue({
          fields: fields.map((f) => ({ length: 0, createable: true, updateable: true, ...f })),
        }),
        query: vi.fn(async () => ({ totalSize: 0, done: true, records: [] })),
        queryMore: vi.fn(),
        sobject: vi.fn().mockReturnValue(sobject),
        writes: sobject,
        limitInfo: undefined,
      };
    }

    /** Run `sync:execute` for Account with `fieldMappings` between the two describes. */
    async function runSync(
      sourceFields: DescribedField[],
      targetFields: DescribedField[],
      fieldMappings: Array<{ sourceField: string; targetField: string; type: string }>,
    ) {
      const source = orgConnection(sourceFields);
      const target = orgConnection(targetFields);
      mockGetConn.mockImplementation(async (orgId: string) =>
        orgId === 'src-org' ? (source as never) : (target as never),
      );
      const execute = vi.fn().mockResolvedValue({ status: 'success', objectResults: [] });
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return { execute };
        }),
      } as unknown as HandlerDeps['services'];

      const config = validSyncConfig();
      (config.objects as Array<Record<string, unknown>>)[0].fieldMappings = fieldMappings;
      await handler.handle(
        inboundRequest({
          id: 'sync-field-types',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config },
        } as BaseMessage),
      );

      const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0] as BaseMessage & { payload: { message?: string } },
      );
      return { source, target, execute, posted };
    }

    it('a text field mapped onto a date field posts sync:error and writes nothing', async () => {
      const { target, execute, posted } = await runSync(
        [{ name: 'Legacy_Date__c', type: 'string' }],
        [{ name: 'Birthdate__c', type: 'date' }],
        [{ sourceField: 'Legacy_Date__c', targetField: 'Birthdate__c', type: 'direct' }],
      );

      const errors = posted.filter((m) => m.type === 'sync:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toContain('Account.Legacy_Date__c (string)');
      expect(errors[0].payload.message).toContain('Account.Birthdate__c (date)');
      expect(posted.some((m) => m.type === 'operation:failed')).toBe(true);
      expect(execute).not.toHaveBeenCalled();
      expect(target.writes.upsert).not.toHaveBeenCalled();
      expect(target.writes.create).not.toHaveBeenCalled();
    });

    it('compares same-named fields when the object has no explicit mapping', async () => {
      const { execute, posted } = await runSync(
        [
          { name: 'Name', type: 'string' },
          { name: 'Score__c', type: 'double' },
        ],
        [
          { name: 'Name', type: 'string' },
          { name: 'Score__c', type: 'boolean' },
        ],
        [],
      );

      const errors = posted.filter((m) => m.type === 'sync:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toContain('Account.Score__c (double)');
      expect(execute).not.toHaveBeenCalled();
    });

    it('compares the same-named fields a mapping does not name, which go as read', async () => {
      // A mapping renames its field and the others go as read: compared as
      // mapped pairs alone, Score__c went unjudged and the org refused every
      // record for it, one by one.
      const { execute, posted } = await runSync(
        [
          { name: 'Legacy_Name__c', type: 'string' },
          { name: 'Score__c', type: 'double' },
        ],
        [
          { name: 'Name', type: 'string' },
          { name: 'Score__c', type: 'boolean' },
        ],
        [{ sourceField: 'Legacy_Name__c', targetField: 'Name', type: 'rename' }],
      );

      const errors = posted.filter((m) => m.type === 'sync:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toContain('Account.Score__c (double)');
      expect(execute).not.toHaveBeenCalled();
    });

    it('judges a field a mapping takes elsewhere by its mapping, not by its name', async () => {
      const { execute, posted } = await runSync(
        [
          { name: 'Name', type: 'string' },
          { name: 'Score__c', type: 'double' },
        ],
        [
          { name: 'Name', type: 'string' },
          { name: 'Score__c', type: 'boolean' },
          { name: 'Rating__c', type: 'double' },
        ],
        [{ sourceField: 'Score__c', targetField: 'Rating__c', type: 'rename' }],
      );

      expect(posted.filter((m) => m.type === 'sync:error')).toHaveLength(0);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('lets a compatible mapping through to the run', async () => {
      const { execute, posted } = await runSync(
        [{ name: 'Legacy_Name__c', type: 'string' }],
        [{ name: 'Name', type: 'string' }],
        [{ sourceField: 'Legacy_Name__c', targetField: 'Name', type: 'rename' }],
      );

      expect(posted.filter((m) => m.type === 'sync:error')).toHaveLength(0);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('does not judge a mapping whose value a transform rewrites', async () => {
      const { execute, posted } = await runSync(
        [{ name: 'Legacy_Date__c', type: 'string' }],
        [{ name: 'Birthdate__c', type: 'date' }],
        [{ sourceField: 'Legacy_Date__c', targetField: 'Birthdate__c', type: 'transform' }],
      );

      expect(posted.filter((m) => m.type === 'sync:error')).toHaveLength(0);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('ignores target fields the org does not let anyone write', async () => {
      const { execute } = await runSync(
        [{ name: 'Score__c', type: 'double' }],
        [
          {
            name: 'Score__c',
            type: 'boolean',
            createable: false,
            updateable: false,
          } as DescribedField,
        ],
        [],
      );

      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('a describe that lists a field without a type ends the run naming the object', async () => {
      const { execute, posted } = await runSync(
        [{ name: 'Name' } as DescribedField],
        [{ name: 'Name', type: 'string' }],
        [],
      );

      const errors = posted.filter((m) => m.type === 'sync:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toContain('Account');
      expect(errors[0].payload.message).toContain('source org');
      expect(errors[0].payload.message).not.toContain('toLowerCase');
      expect(execute).not.toHaveBeenCalled();
    });
  });

  describe('the record types a sync may send', () => {
    it('reads them from the target describe it already makes for the fields, once per object', async () => {
      const describe = vi.fn().mockResolvedValue({
        fields: [
          { name: 'Name', type: 'string', createable: true, length: 80 },
          { name: 'RecordTypeId', type: 'reference', createable: true, length: 18 },
        ],
        recordTypeInfos: [
          {
            active: true,
            available: false,
            defaultRecordTypeMapping: false,
            developerName: 'Partner',
            master: false,
            name: 'Partner',
            recordTypeId: '012Fk00000RtDeFIAV',
            urls: {},
          },
        ],
      });
      mockGetConn.mockResolvedValue({
        describe,
        query: vi.fn(async () => ({ totalSize: 0, done: true, records: [] })),
        queryMore: vi.fn(),
        sobject: vi.fn(),
        limitInfo: undefined,
      } as never);
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return { execute: vi.fn().mockResolvedValue({ status: 'success', objectResults: [] }) };
        }),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'sync-record-types',
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );

      const dataSyncDeps = vi.mocked(DataSync).mock.calls[0][0] as DataSyncDeps;
      const callsBefore = describe.mock.calls.length;
      const first = await dataSyncDeps.describeTargetFields!('Account');
      const second = await dataSyncDeps.describeTargetFields!('Account');

      expect(first.recordTypes?.map((r) => [r.developerName, r.available])).toEqual([
        ['Partner', false],
      ]);
      expect([...first.creatable].sort()).toEqual(['Name', 'RecordTypeId']);
      expect(second).toBe(first);
      expect(describe.mock.calls.length - callsBefore).toBe(1);
    });
  });

  describe('a sync a cancel stopped', () => {
    /** Settles once the signal is aborted, at once when it already is. */
    function whenAborted(signal: AbortSignal): Promise<void> {
      if (signal.aborted) return Promise.resolve();
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve()));
    }

    /** What the orchestrator answers for a run stopped after its first object. */
    const stoppedAfterAccount = {
      configId: 'cfg-1',
      operationId: 'sync-run',
      status: 'partial',
      cancelled: true,
      error: 'Cancelled before Contact was synced.',
      objectResults: [
        {
          objectApiName: 'Account',
          operation: 'insert',
          processed: 2,
          success: 2,
          failed: 0,
          skipped: 0,
          conflictCount: 0,
          errors: [],
        },
      ],
      totalProcessed: 2,
      totalSuccess: 2,
      totalFailed: 0,
      totalSkipped: 0,
      duration: 5,
      timestamp: '2026-09-23T10:00:00.000Z',
    };

    /** An orchestrator that runs until the cancel, then does what `onCancel` says. */
    function orchestratorUntilTheCancel(onCancel: () => unknown): {
      signal: () => AbortSignal | undefined;
    } {
      let handed: AbortSignal | undefined;
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function (orchestratorDeps: { signal?: AbortSignal }) {
          handed = orchestratorDeps.signal;
          return {
            execute: vi.fn(async () => {
              if (!handed) throw new Error('the run was handed no signal');
              await whenAborted(handed);
              return onCancel();
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];
      return { signal: () => handed };
    }

    /** A connection the run gets through: both describes answer, nothing is refused. */
    function mockWorkingConnection(): void {
      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn(),
        limitInfo: undefined,
      } as never);
    }

    /** The `operation:*` messages that ended the run: completed or failed. */
    function runEnds(): Array<BaseMessage & { payload: Record<string, unknown> }> {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .filter((m) => m.type === 'operation:completed' || m.type === 'operation:failed');
    }

    function startSync(id: string): Promise<boolean> {
      return handler.handle(
        inboundRequest({
          id,
          type: 'sync:execute',
          timestamp: Date.now(),
          payload: { config: validSyncConfig() },
        } as BaseMessage),
      );
    }

    /** What the page is answered of the run. */
    function answered(): Record<string, unknown> | undefined {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .find((m) => m.type === 'sync:execute:response')?.payload;
    }

    /** Why a run its own file stopped did, as the orchestrator says it. */
    const fileRefused =
      "The run's file could not take the line of a call (ENOSPC: no space left on device): " +
      'the call was not sent, nor any after it, and the run stopped there. Stopped before ' +
      'Contact was synced.';

    /** What a run its own file stopped answers when Account came to nothing but `did`. */
    function stoppedByItsFile(did: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        ...stoppedAfterAccount,
        cancelled: undefined,
        stoppedByFile: true,
        error: fileRefused,
        objectResults: [
          { ...stoppedAfterAccount.objectResults[0], processed: 0, success: 0, ...did },
        ],
        totalProcessed: 0,
        totalSuccess: 0,
      };
    }

    it.each([
      {
        as: 'partial once it wrote records',
        ran: {
          ...stoppedByItsFile(),
          objectResults: stoppedAfterAccount.objectResults,
          totalSuccess: 2,
        },
        status: 'partial',
        listed: 'partial',
      },
      {
        as: 'partial once it deleted what the source had, its records all unchanged',
        ran: stoppedByItsFile({
          delta: {
            read: 'delta',
            changed: 0,
            deletionsChecked: true,
            deleted: 3,
            deleteFailed: 0,
          },
        }),
        status: 'partial',
        listed: 'partial',
      },
      {
        as: 'partial once it gave earlier runs their lookups',
        ran: stoppedByItsFile({
          lookupsFromEarlierRuns: { set: 2, held: 0, kept: [], fields: ['ParentId'] },
        }),
        status: 'partial',
        listed: 'partial',
      },
      {
        as: 'partial once it deleted what the source had, every record it sent refused',
        ran: {
          ...stoppedByItsFile({
            processed: 2,
            failed: 2,
            errors: ['REQUIRED_FIELD_MISSING'],
            delta: {
              read: 'delta',
              changed: 2,
              deletionsChecked: true,
              deleted: 1,
              deleteFailed: 0,
            },
          }),
          // As the orchestrator reads its objects' records alone.
          status: 'failure',
          totalFailed: 2,
        },
        status: 'partial',
        listed: 'partial',
      },
      {
        as: 'failed when it wrote nothing',
        ran: stoppedByItsFile(),
        status: 'failure',
        listed: 'failed',
      },
    ])(
      'lists a sync its own file stopped as $as, with why, the same wherever a run is said, and draws no bar at 100%',
      async ({ ran, status, listed }) => {
        const history = new SyncHistoryStore(deps.configStore);
        handler.setHistoryLogger(new SyncExecutionLogger(history));
        const registry = new BackgroundOperationRegistry();
        const registryEvents: string[] = [];
        registry.onEvent((_id, type) => registryEvents.push(type));
        handler.setRegistry(registry);
        const tracker = new LiveOperationTracker();
        handler.setLiveOperationTracker(tracker);
        deps.services = {
          getSandforgeSetting: vi.fn(() => 200),
          syncOrchestrator: vi.fn(() => ({ execute: vi.fn(async () => ran) })),
        } as unknown as HandlerDeps['services'];
        mockWorkingConnection();

        await startSync('sync-file-refused');
        await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

        expect(runEnds()[0]).toMatchObject({
          type: 'operation:completed',
          payload: { operationId: 'sync-file-refused', result: { status } },
        });
        expect(tracker.get('sync-file-refused')).toMatchObject({
          status: listed,
          error: withTheWayOut(fileRefused),
          atEnd: { records: ran.totalProcessed },
        });
        expect(tracker.get('sync-file-refused')?.percentage).toBeLessThan(100);
        const steps = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.map(([m]) => (m as { payload?: { currentStep?: string } }).payload);
        expect(steps.some((step) => step?.currentStep === 'Sync complete')).toBe(false);
        expect(registryEvents).not.toContain('aborted');
        // The page, its History and the audit trail, as Home and Live Operations.
        await vi.waitFor(() =>
          expect(registry.get('sync-file-refused')?.status).toBe(
            status === 'failure' ? 'failed' : 'completed',
          ),
        );
        expect(registry.get('sync-file-refused')?.stoppedFor).toBe(withTheWayOut(fileRefused));
        expect(answered()).toMatchObject({
          status,
          stoppedByFile: true,
          error: withTheWayOut(fileRefused),
        });
        expect(history.list().map(({ result }) => [result.status, result.error])).toEqual([
          [status, withTheWayOut(fileRefused)],
        ]);
        expect(
          new AuditTrailStore(deps.configStore)
            .list()
            .entries.map(({ outcome, details }) => [outcome, details?.code]),
        ).toEqual([[status, 'RUN_FILE_UNWRITTEN']]);
        tracker.dispose();
      },
    );

    it('runs again once the folder of its runs takes a file, which is what its stop says to do', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-refused-'));
      handler.setRunCreations(nodeSyncRunCreations(dir));
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      deps.services = {
        getSandforgeSetting: vi.fn(() => 200),
        syncOrchestrator: vi.fn((d: { creations?: SyncCreationRecorder }) => ({
          execute: vi.fn(async () => {
            // The line of the run's first call, which goes once the file has it.
            void d.creations?.sending?.('Account', 2);
            return (await d.creations?.flush()) === undefined
              ? {
                  ...stoppedAfterAccount,
                  status: 'success',
                  cancelled: undefined,
                  error: undefined,
                }
              : stoppedByItsFile();
          }),
        })),
      } as unknown as HandlerDeps['services'];
      mockWorkingConnection();
      // A file where the folder of the runs goes: none can be begun in it.
      writeFileSync(join(dir, 'sync-runs'), 'not a folder');

      await startSync('sync-no-room');
      await vi.waitFor(() => expect(tracker.get('sync-no-room')?.status).toBe('failed'));
      rmSync(join(dir, 'sync-runs'));
      await startSync('sync-room-again');

      await vi.waitFor(() => expect(tracker.get('sync-room-again')?.status).toBe('completed'));
      tracker.dispose();
      rmSync(dir, { recursive: true, force: true });
    });

    it('lists as partial a sync its own file stopped after a call whose answer never came back, whose records the target may hold', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-broken-'));
      const creations = nodeSyncRunCreations(dir);
      handler.setRunCreations(creations);
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      deps.services = {
        getSandforgeSetting: vi.fn(() => 200),
        syncOrchestrator: vi.fn((d: { creations?: SyncCreationRecorder }) => ({
          execute: vi.fn(async () => {
            // What the run's writer tells of a call the connection dropped.
            const { calls } = vi.mocked(BulkDataWriter).mock.calls[0][0];
            calls?.sending('Account', 'insert', 2);
            calls?.broken?.('Account', 'insert', 2);
            await d.creations?.flush();
            return {
              ...stoppedByItsFile({ processed: 2, failed: 2, errors: ['ECONNRESET'] }),
              status: 'failure',
              totalFailed: 2,
            };
          }),
        })),
      } as unknown as HandlerDeps['services'];
      mockWorkingConnection();

      await startSync('sync-answer-lost');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      expect(runEnds()[0]).toMatchObject({ payload: { result: { status: 'partial' } } });
      expect(tracker.get('sync-answer-lost')).toMatchObject({ status: 'partial' });
      expect(answered()).toMatchObject({ status: 'partial' });
      // Told to the run's file all the same, which names the call to its removal.
      expect(await creations.get('sync-answer-lost')).toMatchObject({
        end: { status: 'partial' },
        brokenCalls: [{ objectApiName: 'Account', rows: 2 }],
      });
      tracker.dispose();
      rmSync(dir, { recursive: true, force: true });
    });

    it('hands the orchestrator the signal Live Operations aborts', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      const run = orchestratorUntilTheCancel(() => stoppedAfterAccount);
      mockWorkingConnection();

      await startSync('sync-cancel-signal');
      await vi.waitFor(() => expect(run.signal()).toBeDefined());
      expect(run.signal()?.aborted).toBe(false);

      // What execution:abort does with the id Live Operations sends.
      registry.abort('sync-cancel-signal');

      expect(run.signal()?.aborted).toBe(true);
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));
    });

    it('ends as aborted, not with the status its objects came to, everywhere the run is listed', async () => {
      const registry = new BackgroundOperationRegistry();
      const registryEvents: string[] = [];
      registry.onEvent((_id, type) => registryEvents.push(type));
      handler.setRegistry(registry);
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      orchestratorUntilTheCancel(() => stoppedAfterAccount);
      mockWorkingConnection();

      await startSync('sync-cancel-ends');
      registry.abort('sync-cancel-ends');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      // What the recent operations and Home read: a completion that says it
      // was aborted, never the partial status of what it reached.
      expect(runEnds()[0]).toMatchObject({
        type: 'operation:completed',
        payload: { operationId: 'sync-cancel-ends', result: { aborted: true } },
      });
      expect(registry.get('sync-cancel-ends')?.status).toBe('aborted');
      expect(registryEvents).toEqual(['started', 'aborted']);
      expect(tracker.get('sync-cancel-ends')).toMatchObject({
        status: 'cancelled',
        atEnd: { records: 2 },
      });
      // The page still hears what the run wrote before it stopped.
      const answer = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .find((m) => m.type === 'sync:execute:response');
      expect(answer?.payload).toMatchObject({ cancelled: true, totalSuccess: 2 });
      // And the audit trail keeps the records it wrote, as a run the user
      // cancelled: partial read as a run the org cut short.
      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          operationId: 'sync-cancel-ends',
          outcome: 'cancelled',
          objects: [expect.objectContaining({ objectApiName: 'Account', created: 2 })],
        }),
      ]);
      tracker.dispose();
    });

    it('records a run the user cancelled before it wrote anything as stopped, under the code that says so', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      orchestratorUntilTheCancel(() => ({
        ...stoppedAfterAccount,
        error: 'Cancelled before Account, Contact were synced.',
        objectResults: [],
        totalProcessed: 0,
        totalSuccess: 0,
      }));
      mockWorkingConnection();

      await startSync('sync-cancel-early');
      registry.abort('sync-cancel-early');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      // Recorded as partial, a run that wrote nothing read as one that had
      // written part of its objects.
      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          operationId: 'sync-cancel-early',
          outcome: 'stopped',
          objects: [],
          details: expect.objectContaining({ code: 'RUN_CANCELLED' }),
        }),
      ]);
    });

    it('still ends as failed when the run fails while the cancel is pending', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      orchestratorUntilTheCancel(() => {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      });
      mockWorkingConnection();

      await startSync('sync-cancel-fails');
      registry.abort('sync-cancel-fails');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      expect(runEnds()[0]).toMatchObject({
        type: 'operation:failed',
        payload: {
          operationId: 'sync-cancel-fails',
          error: 'INVALID_SESSION_ID: Session expired or invalid',
        },
      });
    });

    describe('sent while Production Guard asked', () => {
      // The run was registered only once the guard had answered: the page's
      // Cancel, sent with the id of its request, was refused as a run not
      // found, and the run started once the question was confirmed.

      /** A guard that asks, and answers once the test says how. */
      function askingGuard(): { answer: (confirmed: boolean) => void; asked: () => boolean } {
        let answer: (confirmed: boolean) => void = () => {};
        const confirmIfNeeded = vi.fn(
          () =>
            new Promise<boolean>((resolve) => {
              answer = resolve;
            }),
        );
        deps.infraServices = {
          productionGuard: {
            check: vi.fn().mockReturnValue({
              allowed: true,
              requiresConfirmation: true,
              warnings: [],
              impactSummary: 'INSERT on Account',
            }),
            confirmIfNeeded,
            canAskForConfirmation: true,
          },
        } as unknown as HandlerDeps['infraServices'];
        return {
          answer: (confirmed) => answer(confirmed),
          asked: () => confirmIfNeeded.mock.calls.length > 0,
        };
      }

      /** What the page's Cancel sends, and what it is answered. */
      async function cancelFromPage(
        registry: BackgroundOperationRegistry,
        operationId: string,
      ): Promise<Record<string, unknown> | undefined> {
        await new ExecutionHandler(deps, registry).handle(
          inboundRequest({
            id: `abort-${operationId}`,
            type: 'execution:abort',
            timestamp: Date.now(),
            payload: { operationId },
          } as BaseMessage),
        );
        return vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
          .find((m) => m.type === 'execution:abort:response')?.payload;
      }

      it('does not start once confirmed: nothing is read or written, and it is answered and recorded as cancelled before it started', async () => {
        const registry = new BackgroundOperationRegistry();
        handler.setRegistry(registry);
        const guard = askingGuard();
        const run = orchestratorUntilTheCancel(() => stoppedAfterAccount);
        mockWorkingConnection();

        const starting = startSync('sync-cancel-early');
        await vi.waitFor(() => expect(guard.asked()).toBe(true));
        const cancelled = await cancelFromPage(registry, 'sync-cancel-early');
        guard.answer(true);
        await starting;

        expect(cancelled).toEqual({ success: true, operationId: 'sync-cancel-early' });
        expect(mockGetConn).not.toHaveBeenCalled();
        expect(run.signal()).toBeUndefined();
        expect(registry.has('sync-cancel-early')).toBe(false);
        const posted = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> });
        expect(posted.filter((m) => m.type.startsWith('operation:'))).toEqual([]);
        expect(posted.filter((m) => m.type === 'sync:error')).toEqual([]);
        expect(posted.find((m) => m.type === 'sync:execute:response')).toMatchObject({
          correlationId: 'sync-cancel-early',
          payload: {
            operationId: 'sync-cancel-early',
            cancelled: true,
            objectResults: [],
            totalProcessed: 0,
          },
        });
        expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
          expect.objectContaining({
            action: 'sync_execute',
            operationId: 'sync-cancel-early',
            outcome: 'stopped',
            guard: 'confirmed',
            objects: [],
            details: { code: 'ABORTED_BEFORE_START' },
          }),
        ]);
      });

      it('runs as before when no Cancel came while it asked', async () => {
        const registry = new BackgroundOperationRegistry();
        handler.setRegistry(registry);
        const guard = askingGuard();
        const run = orchestratorUntilTheCancel(() => stoppedAfterAccount);
        mockWorkingConnection();

        const starting = startSync('sync-confirmed');
        await vi.waitFor(() => expect(guard.asked()).toBe(true));
        guard.answer(true);
        await starting;

        await vi.waitFor(() => expect(run.signal()).toBeDefined());
        expect(registry.get('sync-confirmed')?.status).toBe('running');
        // A Cancel once it runs goes to the run, between its objects.
        expect(await cancelFromPage(registry, 'sync-confirmed')).toEqual({
          success: true,
          operationId: 'sync-confirmed',
        });
        expect(run.signal()?.aborted).toBe(true);
        await vi.waitFor(() => expect(runEnds()).toHaveLength(1));
      });
    });

    it('answers a scheduled run with what it reached, cancelled, for the schedule to say so', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      orchestratorUntilTheCancel(() => stoppedAfterAccount);
      mockWorkingConnection();

      const scheduled = handler.executeScheduled(
        validSyncConfig() as unknown as import('@sandforge/shared').SyncConfig,
      );
      await vi.waitFor(() => expect(registry.getRunning()).toHaveLength(1));
      registry.abort(registry.getRunning()[0].operationId);

      await expect(scheduled).resolves.toMatchObject({ cancelled: true, status: 'partial' });
      expect(runEnds().map((m) => m.payload.result)).toEqual([{ aborted: true }]);
    });
  });
  describe('a saved configuration run now from the Sync page', () => {
    // The page reads it back on sync:config:load and sends what it reads on
    // sync:execute, the request its wizard runs with: no write path of its own.

    /** Read a configuration back as the page does. */
    async function readBack(id: string): Promise<Record<string, unknown> | null> {
      await handler.handle(
        inboundRequest({
          id: `load-${id}`,
          type: 'sync:config:load',
          timestamp: Date.now(),
          payload: { id },
        } as BaseMessage),
      );
      const answer = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          ([m]) => m as BaseMessage & { payload: { config: Record<string, unknown> | null } },
        )
        .filter((m) => m.type === 'sync:config:load:response')
        .pop();
      return answer?.payload.config ?? null;
    }

    function executeMsg(id: string, config: Record<string, unknown>): InboundRequest {
      return inboundRequest({
        id,
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config },
      } as BaseMessage);
    }

    it('runs what was saved through the checks and the Production Guard a run of the wizard passes', async () => {
      const check = vi.fn().mockReturnValue({
        allowed: true,
        requiresConfirmation: false,
        warnings: [],
        impactSummary: 'summary',
      });
      deps.infraServices = {
        productionGuard: { check, confirmIfNeeded: vi.fn().mockResolvedValue(true) },
      } as unknown as HandlerDeps['infraServices'];
      (deps.orgManager.getOrg as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Sandbox',
      });
      const execute = vi.fn().mockResolvedValue({
        configId: 'cfg-1',
        operationId: 'run-saved',
        status: 'success',
        objectResults: [],
        totalProcessed: 0,
        totalSuccess: 0,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: '2026-10-13T10:00:00.000Z',
      });
      deps.services = {
        getSandforgeSetting: vi.fn(function () {
          return 200;
        }),
        syncOrchestrator: vi.fn(function () {
          return { execute };
        }),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({
        query: vi.fn().mockResolvedValue({ records: [] }),
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn(),
        limitInfo: undefined,
      } as never);
      await handler.handle(
        inboundRequest({
          id: 'save-1',
          type: 'sync:config:save',
          timestamp: Date.now(),
          payload: {
            config: syncConfigWithObjects([
              { objectApiName: 'Account', operation: 'upsert' },
              { objectApiName: 'Contact', operation: 'delete' },
            ]),
          },
        } as BaseMessage),
      );

      const config = await readBack('cfg-1');
      expect(config).not.toBeNull();
      await handler.handle(executeMsg('run-saved', config as Record<string, unknown>));

      expect(check).toHaveBeenCalledWith(
        expect.objectContaining({
          orgId: 'tgt-org',
          operation: 'delete',
          objectName: 'Account, Contact',
        }),
      );
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0][0]).toMatchObject({
        id: 'cfg-1',
        objects: [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }],
      });
      const answer = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { correlationId?: string })
        .find((m) => m.type === 'sync:execute:response');
      expect(answer?.correlationId).toBe('run-saved');
    });

    it('refuses, writing nothing, what a build that offered other modes saved', async () => {
      // Read back as stored, it meets the boundary a run of the wizard meets.
      new SyncConfigStore(deps.configStore).save({
        ...validSyncConfig(),
        id: 'cfg-old',
        mode: 'incremental',
      } as unknown as import('@sandforge/shared').SyncConfig);

      const config = await readBack('cfg-old');
      await handler.handle(executeMsg('run-old', config as Record<string, unknown>));

      expect(mockGetConn).not.toHaveBeenCalled();
      const refusal = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: { message?: string } })
        .find((m) => m.type === 'sync:error');
      expect(refusal?.payload.message).toContain('mode "incremental" is not implemented');
    });
  });
});
