import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ForgeHandler } from './ForgeHandler.js';
import { FORGE_SENT_TWICE_MESSAGE } from './sentTwice.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeGraph,
  ForgeExecutionResult,
  ForgeTemplate,
  ForgePlan,
  ForgePlanResponse,
  ForgeTargetAutomation,
} from '@sandforge/shared';
import { buildSyntheticForgeGraph } from '@sandforge/shared';
import { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import type { ForgeOrchestratorDeps } from '../../modules/forge/ForgeOrchestrator.js';
import { ForgeAbortedError, ForgeExecutor } from '../../modules/forge/ForgeExecutor.js';
import { discoveryRequestSent } from '../../modules/forge/discoveryRequests.js';
import type {
  ExecutionSummary,
  ForgeExecutorDeps,
  ForgeProgressEvent,
} from '../../modules/forge/ForgeExecutor.js';
import type { ForgePlanGenerator } from '../../modules/forge/ForgePlanGenerator.js';
import type { ForgeComplianceService } from '../../modules/forge/ForgeComplianceService.js';
import type { ForgeMetadataDiff } from '../../modules/forge/ForgeMetadataDiff.js';
import type { DefinitionStatement } from '../../core/metadata/fieldDefinitions.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import type { DiscoveryOptions } from '../../modules/forge/GraphDiscoveryService.js';
import { OrgConnectionError } from '../../core/connection/OrgConnectionError.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { keepPartialSummary, partialSummaryOf } from '../../modules/forge/interruptedRun.js';
import { LineageStore } from '../../modules/audit/lineage.js';
import { logger } from '../../logger.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import type { LiveOperation } from '../../modules/monitor/LiveOperationTracker.js';
import { MAX_DISCOVERIES } from '../../modules/forge/ForgeStops.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';

vi.mock('../../logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/soqlQueryHelper.js', () => ({
  queryWithFieldsFallback: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { queryWithFieldsFallback } from '../../core/common/soqlQueryHelper.js';
import { createMockBroker, inboundRequest } from '../../test/mockFactories.js';

const mockGetConn = vi.mocked(getJsforceConnection);
const mockQueryFallback = vi.mocked(queryWithFieldsFallback);

/** A target that runs nothing on what a run writes: nothing it does is asked about, and no read is sent for it. */
const QUIET_TARGET = {
  readForGraph: vi.fn(async () => ({
    objectsRead: [],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 0,
  })),
} as unknown as TargetAutomationReader;

function createMockGraph(): ForgeGraph {
  return {
    nodes: [
      {
        objectApiName: 'Account',
        recordCount: 10,
        fieldCount: 5,
        status: 'idle',
        progress: 0,
        included: true,
        piiFields: [],
        anonymizeFields: [],
        errors: [],
        level: 0,
        successCount: 0,
        failureCount: 0,
        createableFieldCount: 0,
        estimatedSizeMB: 0,
        estimatedApiCalls: 0,
        batchStrategy: 'auto',
      },
    ],
    edges: [],
    totalRecords: 10,
    estimatedSizeMB: 0.01,
    estimatedDurationSeconds: 0.1,
  };
}

function createMockConfig(overrides?: Partial<ForgeConfig>): ForgeConfig {
  return {
    inputMode: 'record',
    // 15-char strict Salesforce ID — forgeConfigSchema enforces the regex
    recordId: '001000000000123',
    depth: 'direct',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
    ...overrides,
  };
}

function createMockResult(overrides?: Partial<ForgeExecutionResult>): ForgeExecutionResult {
  return {
    forgeId: 'forge-123',
    status: 'success',
    graph: createMockGraph(),
    duration: 1000,
    timestamp: '2026-03-07T00:00:00.000Z',
    idRemapCount: 5,
    ...overrides,
  };
}

function createMockTemplate(overrides?: Partial<ForgeTemplate>): ForgeTemplate {
  return {
    id: 'tpl-1',
    name: 'Test Template',
    description: 'A test template',
    config: {
      inputMode: 'record',
      depth: 'direct',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    },
    objectCount: 3,
    recordCount: 100,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsedAt: '2026-03-01T00:00:00.000Z',
    ...overrides,
  };
}

/** Captured progress listener from orchestrator.on('forge:progress', ...). */
type ProgressListener = (event: unknown) => void;

function createMockOrchestrator(): ForgeOrchestrator {
  return {
    discover: vi.fn().mockResolvedValue(createMockGraph()),
    execute: vi.fn().mockResolvedValue(createMockResult()),
    on: vi.fn().mockReturnValue(vi.fn()),
    abort: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    clearDiscoveryCache: vi.fn(),
    // A discovered graph knows its fields: nothing to read, handed back as is.
    readPersonalFields: vi.fn(async (graph: ForgeGraph) => graph),
    readClassification: vi.fn(async () => ({
      objects: [
        {
          objectApiName: 'Contact',
          fields: { Reference__c: { complianceGroups: ['GDPR'], classification: 'PII' } },
        },
      ],
      requests: 2,
      refused: [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }],
    })),
    readTextsLikeNames: vi.fn(async () => ({
      rowsMost: 200,
      objects: [
        {
          objectApiName: 'Case',
          rows: 40,
          fields: [{ fieldApiName: 'Referred_By__c', count: 12 }],
        },
      ],
      requests: 1,
      refused: [],
      notRead: [],
    })),
  } as unknown as ForgeOrchestrator;
}

/** Build a BaseMessage with optional payload. */
function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `test-${type}-${Date.now()}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

/** Creates standard mock deps following the HandlerDeps pattern. */
function createMockDeps(): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: createMockBroker(),
    stateSync: {} as HandlerDeps['stateSync'],
    // A sandbox: a clone refuses a production org, and an org of no known
    // type, before anything is read.
    orgManager: {
      getOrg: vi.fn(() => ({ orgType: 'Sandbox' })),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn().mockReturnValue(undefined),
      set: vi.fn(),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    // A run refuses to write without a Production Guard, and the extension
    // always injects one, with someone to answer its run's questions: here
    // they are answered yes, unless a test says otherwise.
    infraServices: {
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

describe('ForgeHandler', () => {
  let handler: ForgeHandler;
  let deps: HandlerDeps;
  let orchestrator: ForgeOrchestrator;

  /**
   * The results of the `operation:completed` posted for the one operation
   * started. A request that failed with its error alone left the recent
   * operations showing it running for the rest of the session.
   */
  function endOfTheOperation(): unknown[] {
    const posted = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(
        ([m]) => m as BaseMessage & { payload: { operationId: string; result?: unknown } },
      );
    const started = posted.filter((m) => m.type === 'operation:started');
    expect(started).toHaveLength(1);
    return posted
      .filter(
        (m) =>
          m.type === 'operation:completed' &&
          m.payload.operationId === started[0].payload.operationId,
      )
      .map((m) => m.payload.result);
  }

  /** The last line the page was told of `objectName`. */
  function lastLineOf(objectName: string): string | undefined {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload?: Record<string, unknown> })
      .filter((m) => m.type === 'forge:progress' && m.payload?.objectName === objectName)
      .map((m) => m.payload?.message)
      .filter((message): message is string => typeof message === 'string')
      .pop();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createMockDeps();
    handler = new ForgeHandler(deps);
    orchestrator = createMockOrchestrator();
    handler.setForgeOrchestrator(orchestrator);
  });

  describe('message routing', () => {
    it('returns false for unhandled message types', async () => {
      const msg = buildMsg('unknown:type');
      const result = await handler.handle(msg);
      expect(result).toBe(false);
    });

    it('returns false for non-forge message types', async () => {
      const msg = buildMsg('autopilot:execute');
      const result = await handler.handle(msg);
      expect(result).toBe(false);
    });
  });

  describe('forge:discover', () => {
    /** A discovery request under its own id: two built in the same millisecond share one. */
    function discoverRequest(id: string): InboundRequest {
      return inboundRequest({
        id,
        type: 'forge:discover',
        timestamp: Date.now(),
        payload: { config: createMockConfig() },
      } as BaseMessage);
    }

    /** The answers and errors posted for request `id`. */
    function answersTo(id: string): Array<BaseMessage & { payload?: Record<string, unknown> }> {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((call) => call[0] as BaseMessage & { payload?: Record<string, unknown> })
        .filter(
          (m) =>
            m.correlationId === id &&
            (m.type === 'forge:discover:response' || m.type === 'forge:discover:error'),
        );
    }

    it('calls orchestrator.discover and posts response with correlationId', async () => {
      const config = createMockConfig();
      const graph = createMockGraph();
      vi.mocked(orchestrator.discover).mockResolvedValue(graph);

      const msg = buildMsg('forge:discover', { config });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      expect(orchestrator.discover).toHaveBeenCalledWith(
        config,
        expect.objectContaining({
          signal: expect.any(AbortSignal),
          onProgress: expect.any(Function),
        }),
      );

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:discover:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        correlationId?: string;
        payload: { graph: ForgeGraph };
      };
      expect(response.correlationId).toBe(msg.id);
      expect(response.payload.graph).toEqual(graph);
    });

    it('answers with the graph what its reads sent each org, for Review to say what discovery cost', async () => {
      const config = createMockConfig();
      const graph = createMockGraph();
      vi.mocked(orchestrator.discover).mockImplementation(async () => {
        // Two describes and a count of the source, one list of the target.
        discoveryRequestSent('src-org', 3);
        discoveryRequestSent('tgt-org');
        return graph;
      });

      await handler.handle(buildMsg('forge:discover', { config }));
      // Served from the session's cache, a discovery sends nothing.
      vi.mocked(orchestrator.discover).mockResolvedValue(graph);
      await handler.handle(buildMsg('forge:discover', { config }));

      const answered = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: { graph: ForgeGraph } })
        .filter((m) => m.type === 'forge:discover:response');
      expect(answered[0].payload.graph).toEqual({
        ...graph,
        discoveryRequests: { source: 3, target: 1 },
      });
      expect(answered[1].payload.graph).toEqual(graph);
      // The graph the session's cache keeps is not changed.
      expect(graph).not.toHaveProperty('discoveryRequests');
    });

    it('posts error message when discover fails', async () => {
      const config = createMockConfig();
      vi.mocked(orchestrator.discover).mockRejectedValue(new Error('Discovery failed'));

      const msg = buildMsg('forge:discover', { config });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:discover:error',
      );
      expect(errCalls.length).toBeGreaterThanOrEqual(1);
    });

    it('answers with no graph a record the source does not hold, by its object and its own code', async () => {
      const graph = createMockGraph();
      const nodes = graph.nodes.map((node, level) => ({ ...node, level, recordCount: 0 }));
      vi.mocked(orchestrator.discover).mockResolvedValue({ ...graph, nodes });

      await handler.handle(discoverRequest('discover-gone'));

      expect(answersTo('discover-gone')).toEqual([
        expect.objectContaining({
          type: 'forge:discover:error',
          payload: expect.objectContaining({
            code: 'RECORD_NOT_FOUND',
            retryable: true,
            objectApiName: nodes[0]!.objectApiName,
            filtered: false,
          }),
        }),
      ]);
    });

    // The clone of a whole org goes with the depth ALL and with nothing that
    // walks from a root: a mode or a depth of it given with anything else is
    // refused at the parse, in the words of the rule, before anything is read.
    it.each([
      ['the depth all from a record', { depth: 'all' }, "The depth 'all'"],
      ['the whole org at another depth', { inputMode: 'org', recordId: undefined }, "'org'"],
      ['the whole org from a record', { inputMode: 'org', depth: 'all' }, 'recordId'],
    ] as const)(
      'refuses a discovery of %s before anything is read',
      async (_label, overrides, words) => {
        const msg = buildMsg('forge:discover', { config: createMockConfig(overrides) });

        expect(await handler.handle(msg)).toBe(true);

        expect(orchestrator.discover).not.toHaveBeenCalled();
        const errors = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.map(
            ([m]) => m as BaseMessage & { payload: { code?: string; message?: string } },
          )
          .filter((m) => m.type === 'forge:discover:error');
        expect(errors.map((m) => m.payload.code)).toEqual(['INVALID_PAYLOAD']);
        expect(errors[0].payload.message).toContain(words);
      },
    );

    it('discovers the whole org a message asks for, with no cap on its objects carried over', async () => {
      const msg = buildMsg('forge:discover', {
        config: createMockConfig({
          inputMode: 'org',
          depth: 'all',
          recordId: undefined,
          maxNodes: 50,
        }),
      });

      await handler.handle(msg);

      expect(orchestrator.discover).toHaveBeenCalledTimes(1);
      const [config, options] = vi.mocked(orchestrator.discover).mock.calls[0];
      expect(config).toMatchObject({ inputMode: 'org', depth: 'all' });
      expect(options).not.toHaveProperty('maxNodes');
    });

    it('refuses to run the depth all from a record a message carries, before anything is written', async () => {
      const msg = buildMsg('forge:execute', {
        graph: createMockGraph(),
        config: createMockConfig({ depth: 'all' }),
      });

      expect(await handler.handle(msg)).toBe(true);

      expect(orchestrator.execute).not.toHaveBeenCalled();
      const codes = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: { code?: string } })
        .filter((m) => m.type === 'forge:execute:error')
        .map((m) => m.payload.code);
      expect(codes).toEqual(['INVALID_PAYLOAD']);
    });

    it('sends error when orchestrator not initialized', async () => {
      const freshHandler = new ForgeHandler(deps);
      const msg = buildMsg('forge:discover', { config: createMockConfig() });
      const handled = await freshHandler.handle(msg);

      expect(handled).toBe(true);
      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:discover:error',
      );
      expect(errCalls.length).toBeGreaterThanOrEqual(1);
    });

    it('posts discovery progress events to webview with correlationId', async () => {
      const config = createMockConfig();
      vi.mocked(orchestrator.discover).mockImplementation(
        async (_config: ForgeConfig, options?: DiscoveryOptions) => {
          options?.onProgress?.({
            phase: 'object',
            objectApiName: 'Account',
            discoveredCount: 1,
            queueRemaining: 3,
          });
          return createMockGraph();
        },
      );

      const msg = buildMsg('forge:discover', { config });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const progressCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:discover:progress',
      );
      expect(progressCalls).toHaveLength(1);
      const progressResponse = progressCalls[0][0] as BaseMessage & {
        correlationId?: string;
      };
      expect(progressResponse.correlationId).toBe(msg.id);
    });

    it('leaves a discovery of another request walking when a new one starts, and a stop naming one reaches it alone', async () => {
      // A newer discovery stopped every other: the page of another panel
      // waited for an answer that never came.
      const signals: AbortSignal[] = [];
      const resolvers: Array<(graph: ForgeGraph) => void> = [];
      vi.mocked(orchestrator.discover).mockImplementation(
        (_config: ForgeConfig, options?: DiscoveryOptions) =>
          new Promise<ForgeGraph>((resolve) => {
            if (options?.signal) signals.push(options.signal);
            resolvers.push(resolve);
          }),
      );

      const first = handler.handle(discoverRequest('first-discover'));
      const second = handler.handle(discoverRequest('second-discover'));
      await vi.waitFor(() => expect(signals).toHaveLength(2));

      expect(signals[0].aborted).toBe(false);
      expect(signals[1].aborted).toBe(false);

      await handler.handle(buildMsg('forge:abort', { requestId: 'second-discover' }));
      expect(signals[0].aborted).toBe(false);
      expect(signals[1].aborted).toBe(true);

      resolvers[0](createMockGraph());
      resolvers[1](createMockGraph());
      await Promise.all([first, second]);
      expect(answersTo('first-discover').map((m) => m.type)).toEqual(['forge:discover:response']);
    });

    it('answers a discovery a stop took as stopped, never with the partial graph it reached', async () => {
      const resolvers: Array<(graph: ForgeGraph) => void> = [];
      vi.mocked(orchestrator.discover).mockImplementation(
        () =>
          new Promise<ForgeGraph>((resolve) => {
            resolvers.push(resolve);
          }),
      );

      const first = handler.handle(discoverRequest('stopped-discover'));
      await vi.waitFor(() => expect(resolvers).toHaveLength(1));
      await handler.handle(buildMsg('forge:abort', { requestId: 'stopped-discover' }));
      // The aborted BFS hands back the partial graph it had reached.
      resolvers[0]({ ...createMockGraph(), nodes: [] });
      await first;

      expect(answersTo('stopped-discover')).toEqual([
        expect.objectContaining({
          type: 'forge:discover:error',
          payload: expect.objectContaining({ code: 'DISCOVERY_STOPPED', retryable: true }),
        }),
      ]);
    });

    it.each([
      ['stopped', 'DISCOVERY_STOPPED'],
      ['superseded', 'DISCOVERY_SUPERSEDED'],
    ])(
      'answers a discovery that fails after it was %s as such, not with its failure',
      async (label, code) => {
        const rejecters: Array<(error: Error) => void> = [];
        const resolvers: Array<(graph: ForgeGraph) => void> = [];
        vi.mocked(orchestrator.discover).mockImplementation(
          () =>
            new Promise<ForgeGraph>((resolve, reject) => {
              resolvers.push(resolve);
              rejecters.push(reject);
            }),
        );

        const first = handler.handle(discoverRequest('failing-discover'));
        await vi.waitFor(() => expect(rejecters).toHaveLength(1));
        // Stopped by name, or superseded past the number walked at once.
        const newer =
          label === 'stopped'
            ? [handler.handle(buildMsg('forge:abort', { requestId: 'failing-discover' }))]
            : Array.from({ length: MAX_DISCOVERIES }, (_unused, i) =>
                handler.handle(discoverRequest(`newer-discover-${i}`)),
              );
        if (label === 'superseded') {
          await vi.waitFor(() => expect(rejecters).toHaveLength(MAX_DISCOVERIES + 1));
        }
        // A cancelled walk can still throw: a describe cut short, a timeout.
        rejecters[0](new Error('describeGlobal failed'));
        await first;
        for (const resolve of resolvers.slice(1)) resolve(createMockGraph());
        await Promise.all(newer);

        expect(answersTo('failing-discover')).toEqual([
          expect.objectContaining({
            type: 'forge:discover:error',
            payload: expect.objectContaining({ code }),
          }),
        ]);
      },
    );
  });

  describe('forge:execute record type translation', () => {
    /** Connection double answering the active RecordType query of one org. */
    function recordTypeConn(rows: Array<Record<string, unknown>>) {
      return {
        query: vi.fn().mockResolvedValue({ records: rows, done: true, totalSize: rows.length }),
        queryMore: vi.fn(),
      };
    }

    it('builds the table from both orgs by object and DeveloperName and hands it to the run', async () => {
      const source = recordTypeConn([
        {
          Id: '012SRCACC000001',
          Name: 'Business',
          DeveloperName: 'Business',
          SobjectType: 'Account',
        },
        {
          Id: '012SRCOPP000001',
          Name: 'Business',
          DeveloperName: 'Business',
          SobjectType: 'Opportunity',
        },
        { Id: '012SRCCAS000001', Name: 'Legacy', DeveloperName: 'Legacy', SobjectType: 'Case' },
      ]);
      const target = recordTypeConn([
        {
          Id: '012TGTOPP000001',
          Name: 'Business',
          DeveloperName: 'Business',
          SobjectType: 'Opportunity',
        },
        {
          Id: '012TGTACC000001',
          Name: 'Business',
          DeveloperName: 'Business',
          SobjectType: 'Account',
        },
      ]);
      mockGetConn.mockImplementation(async (orgId: string) =>
        orgId === 'src-org' ? (source as never) : (target as never),
      );

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(source.query.mock.calls[0][0]).toContain('FROM RecordType WHERE IsActive = true');
      expect(target.query.mock.calls[0][0]).toContain('FROM RecordType WHERE IsActive = true');
      expect(vi.mocked(orchestrator.execute).mock.calls[0][2]).toEqual({
        beforeWrite: expect.any(Function),
        stream: { ceiling: 50_000 },
        recordTypeMappings: [
          { sourceId: '012SRCACC000001', targetId: '012TGTACC000001', developerName: 'Business' },
          { sourceId: '012SRCOPP000001', targetId: '012TGTOPP000001', developerName: 'Business' },
        ],
      });
    });

    it('still runs, untranslated, when the record types cannot be read', async () => {
      mockGetConn.mockRejectedValue(new Error('INVALID_SESSION_ID'));

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(vi.mocked(orchestrator.execute).mock.calls[0][2]).toEqual({
        beforeWrite: expect.any(Function),
        stream: { ceiling: 50_000 },
        recordTypeMappings: undefined,
      });
      const responses = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.filter((call) => (call[0] as BaseMessage).type === 'forge:execute:response');
      expect(responses).toHaveLength(1);
    });

    it('runs untranslated when the record type lookup never answers', async () => {
      vi.useFakeTimers();
      try {
        handler.setForgeOrchestrator(orchestrator, { targetAutomation: QUIET_TARGET });
        mockGetConn.mockImplementation(() => new Promise(() => {}));

        const executePromise = handler.handle(
          buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
        );
        await vi.advanceTimersByTimeAsync(30_000);
        await executePromise;

        expect(vi.mocked(orchestrator.execute).mock.calls[0][2]).toEqual({
          beforeWrite: expect.any(Function),
          stream: { ceiling: 50_000 },
          recordTypeMappings: undefined,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('refuses a RecordType row of the wrong shape instead of mapping it', async () => {
      const conn = recordTypeConn([{ Id: 42, DeveloperName: null }]);
      mockGetConn.mockResolvedValue(conn as never);

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(vi.mocked(orchestrator.execute).mock.calls[0][2]).toEqual({
        beforeWrite: expect.any(Function),
        stream: { ceiling: 50_000 },
        recordTypeMappings: undefined,
      });
    });
  });

  describe('forge:execute calls to Salesforce', () => {
    // Each case answers the record types its own way.
    afterEach(() => {
      mockGetConn.mockReset();
    });

    /** Both orgs answer the record types, none of them, on one page or on two. */
    function recordTypesOn(pages: 1 | 2): void {
      mockGetConn.mockImplementation(
        async () =>
          ({
            query: vi.fn().mockResolvedValue({
              records: [],
              totalSize: 0,
              ...(pages === 2
                ? { done: false, nextRecordsUrl: '/services/data/v66.0/query/01g-2000' }
                : { done: true }),
            }),
            queryMore: vi.fn().mockResolvedValue({ records: [], done: true, totalSize: 0 }),
          }) as never,
      );
    }

    /** The result the page was answered with. */
    function answeredResult(): ForgeExecutionResult {
      const response = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: { result: ForgeExecutionResult } })
        .find((m) => m.type === 'forge:execute:response');
      if (!response) throw new Error('no forge:execute:response was posted');
      return response.payload.result;
    }

    it('counts the record types read from both orgs among the calls the run made', async () => {
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: QUIET_TARGET });
      // Each org answers on two pages: a query, and the page after it.
      recordTypesOn(2);
      vi.mocked(orchestrator.execute).mockResolvedValue(createMockResult({ apiCalls: 40 }));

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(answeredResult().apiCalls).toBe(44);
    });

    // A run that ended left "Forge execute started" in the output channel and
    // nothing else: a log read afterwards could not tell a failed run from one
    // still going.
    it('logs how the run ended in the output channel, counts and object names only', async () => {
      recordTypesOn(1);
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({
          status: 'partial',
          createdCount: 4,
          linkedExistingCount: 1,
          duration: 2500,
          errors: [
            {
              objectApiName: 'Quote',
              stage: 'scope',
              failedCount: 2,
              attemptedCount: 0,
              samples: [],
            },
            {
              objectApiName: '__pass2__',
              stage: 'insert',
              failedCount: 3,
              attemptedCount: 3,
              samples: [],
            },
          ],
        }),
      );

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(vi.mocked(logger.info)).toHaveBeenCalledWith('Forge execute finished', {
        status: 'partial',
        created: 4,
        linked: 1,
        updated: 0,
        failed: 2,
        durationMs: 2500,
        objectsWithFailures: ['Quote'],
        why: { Quote: ['scope'] },
      });
    });

    // The line named the objects that lost rows and nothing of why: the
    // reasons were in the run's history alone.
    it('says why each object lost rows, by the status codes alone, never a message', async () => {
      recordTypesOn(1);
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({
          status: 'partial',
          createdCount: 1,
          errors: [
            {
              objectApiName: 'Contact',
              stage: 'insert',
              failedCount: 2,
              attemptedCount: 3,
              samples: [
                {
                  recordSummary: 'Contact: Jane Roe',
                  messages: ['DUPLICATES_DETECTED: Use one of these records? Jane Roe'],
                },
                {
                  recordSummary: 'Contact: John Doe',
                  messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [Region__c]'],
                },
              ],
            },
          ],
        }),
      );

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      const finished = vi
        .mocked(logger.info)
        .mock.calls.find(([message]) => message === 'Forge execute finished')?.[1];
      expect(finished).toMatchObject({
        why: { Contact: ['DUPLICATES_DETECTED', 'REQUIRED_FIELD_MISSING'] },
      });
      expect(JSON.stringify(finished)).not.toContain('Jane Roe');
      expect(JSON.stringify(finished)).not.toContain('Region__c');
    });

    it('names the orgs a run goes between, by their aliases', async () => {
      recordTypesOn(1);
      vi.mocked(deps.orgManager.getOrg).mockImplementation(
        (id: string) =>
          ({
            id,
            alias: id === 'src-org' ? 'UAT' : 'DEV',
            orgType: 'Sandbox',
          }) as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>,
      );

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      const started = vi
        .mocked(logger.info)
        .mock.calls.find(([message]) => message === 'Forge execute started')?.[1] as
        | { source: string; target: string }
        | undefined;
      expect(started).toEqual({ source: 'UAT', target: 'DEV' });
    });

    it('gives no count of a run whose executor counted none, the record types alone not being it', async () => {
      recordTypesOn(1);

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(answeredResult()).not.toHaveProperty('apiCalls');
    });
  });

  describe('forge:execute before-write checks, through a real run', () => {
    /** Fake ids: the root Account, its record type in each org, and the record the target holds. */
    const ROOT_ID = '001000000000123';
    const SOURCE_RT = '012Fk00000RtGhIIAV';
    const TARGET_RT = '012Fk00000RtDeFIAV';
    const EXISTING_15 = '001Fk00000AbCdE';

    // The connection double answers with a real table; the suites after this
    // one run with no connection at all.
    afterEach(() => {
      mockGetConn.mockReset();
    });

    /** Both orgs answer the record type query with a Partner type on Account. */
    function recordTypeConnections(): void {
      mockGetConn.mockImplementation(async (orgId: string) => {
        const id = orgId === 'src-org' ? SOURCE_RT : TARGET_RT;
        const rows = [
          { Id: id, Name: 'Partner', DeveloperName: 'Partner', SobjectType: 'Account' },
        ];
        return {
          query: vi.fn().mockResolvedValue({ records: rows, done: true, totalSize: 1 }),
          queryMore: vi.fn(),
        } as never;
      });
    }

    /** An executor over fakes, with the target's record types and inserts supplied per test. */
    function realRun(
      available: boolean,
      insertRecords: ForgeExecutorDeps['insertRecords'],
    ): ForgeExecutorDeps {
      const executorDeps: ForgeExecutorDeps = {
        queryRecords: vi.fn(async () => [{ Id: ROOT_ID, Name: 'Acme', RecordTypeId: SOURCE_RT }]),
        insertRecords: vi.fn(insertRecords),
        describeFields: vi.fn(async () => [
          { name: 'Id', queryable: true, createable: false, isReference: false },
          { name: 'Name', queryable: true, createable: true, isReference: false },
          {
            name: 'RecordTypeId',
            queryable: true,
            createable: true,
            isReference: true,
            referenceTo: ['RecordType'],
          },
        ]),
        describeObject: vi.fn(async () => ({
          keyPrefix: '001',
          recordTypes: [
            {
              recordTypeId: TARGET_RT,
              developerName: 'Partner',
              name: 'Partner',
              available,
              active: true,
              master: false,
              defaultRecordTypeMapping: false,
            },
          ],
        })),
      };
      const real = new ForgeOrchestrator({
        discoveryService: {} as ForgeOrchestratorDeps['discoveryService'],
        executor: new ForgeExecutor(executorDeps),
      });
      handler.setForgeOrchestrator(real);
      return executorDeps;
    }

    /** The result the handler posted back. */
    function postedResult(): ForgeExecutionResult | undefined {
      const response = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          (call) => call[0] as BaseMessage & { payload?: { result?: ForgeExecutionResult } },
        )
        .find((m) => m.type === 'forge:execute:response');
      return response?.payload?.result;
    }

    it('answers with the object held back and why when its record type is closed to the running user', async () => {
      recordTypeConnections();
      const executorDeps = realRun(false, async (_o, _n, records) =>
        records.map(() => ({ id: '001Fk00000NeWaSIAV', success: true, errors: [] })),
      );

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(executorDeps.insertRecords).not.toHaveBeenCalled();
      const result = postedResult();
      expect(result?.status).toBe('failure');
      expect(result?.errors).toEqual([
        {
          objectApiName: 'Account',
          stage: 'scope',
          failedCount: 1,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: 'RecordType=Partner (1 record)',
              messages: [
                'RECORD_TYPE_UNAVAILABLE: 1 Account record uses record type Partner, which the ' +
                  'running user cannot use in the target org. Give the running user access to ' +
                  'record type Partner on Account, or map it to one they have.',
              ],
            },
          ],
        },
      ]);
    });

    it('records the object held back for its record type as failed in the audit trail', async () => {
      // The entry named no object: a run that failed without touching one,
      // where it had read the account and held it back.
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      deps.configStore = store;
      recordTypeConnections();
      realRun(false, async (_o, _n, records) =>
        records.map(() => ({ id: '001Fk00000NeWaSIAV', success: true, errors: [] })),
      );

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          outcome: 'failure',
          objects: [{ objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 1 }],
        }),
      ]);
    });

    // The line said why, "2 Account records use record type Partner", and not
    // how many were held back: the third account, of no record type, went
    // with the other two, as the audit entry counts it.
    it('says on the line of the object held back for its record type as many failed as the audit trail records', async () => {
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      deps.configStore = store;
      recordTypeConnections();
      const executorDeps = realRun(false, async (_o, _n, records) =>
        records.map(() => ({ id: '001Fk00000NeWaSIAV', success: true, errors: [] })),
      );
      executorDeps.queryRecords = vi.fn(async () => [
        { Id: ROOT_ID, Name: 'Acme', RecordTypeId: SOURCE_RT },
        { Id: '001000000000124', Name: 'Acme Europe', RecordTypeId: SOURCE_RT },
        { Id: '001000000000125', Name: 'Acme Asia', RecordTypeId: null },
      ]);

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(lastLineOf('Account')).toBe(
        'Held back Account, nothing written, 3 failed: 2 Account records use record type ' +
          'Partner, which the running user cannot use in the target org. Give the running user ' +
          'access to record type Partner on Account, or map it to one they have. Objects that ' +
          'cannot be written without it will be skipped.',
      );
      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          objects: [{ objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 3 }],
        }),
      ]);
    });

    it('answers with the record linked, not failed, when the target already holds it', async () => {
      recordTypeConnections();
      realRun(true, async (_o, _n, records) =>
        records.map(() => ({
          id: '',
          success: false,
          errors: [
            `DUPLICATE_VALUE: duplicate value found: Name duplicates value on record with id: ${EXISTING_15}`,
          ],
        })),
      );

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      const result = postedResult();
      expect(result?.status).toBe('success');
      expect(result?.linkedExistingCount).toBe(1);
      expect(result?.existingRecords).toEqual([
        { objectApiName: 'Account', linked: 1, unidentified: 0 },
      ]);
      expect(result?.idRemapTable).toEqual({ [ROOT_ID]: '001Fk00000AbCdEIAV' });
      expect(result?.idRemapExisting).toEqual([ROOT_ID]);
    });
  });

  describe('forge:execute of an object left out of the graph, through a real run', () => {
    /** Fake ids: the project cloned, its two tasks, and the team each task is staffed by. */
    const PROJECT = 'a01000000000001';
    const TASKS = ['a02000000000001', 'a02000000000002'];
    const TEAM = 'a03000000000001';

    const field = (name: string, referenceTo?: string) => ({
      name,
      queryable: true,
      createable: name !== 'Id',
      isReference: referenceTo !== undefined,
      ...(referenceTo !== undefined ? { referenceTo: [referenceTo], nillable: false } : {}),
    });
    const FIELDS: Record<string, ReturnType<typeof field>[]> = {
      Project__c: [field('Id'), field('Name')],
      // A task cannot be written without its project, nor without its team.
      Task__c: [
        field('Id'),
        field('Name'),
        field('Project__c', 'Project__c'),
        field('Squad__c', 'Team__c'),
      ],
      Team__c: [field('Id'), field('Name')],
    };
    const ROWS: Record<string, Array<Record<string, unknown>>> = {
      Project__c: [{ Id: PROJECT, Name: 'Launch' }],
      Task__c: TASKS.map((Id, i) => ({
        Id,
        Name: `Task ${String(i + 1)}`,
        Project__c: PROJECT,
        Squad__c: TEAM,
      })),
      Team__c: [{ Id: TEAM, Name: 'Crew' }],
    };

    /** A graph of the project, its tasks, and their team, the team as `team` leaves it. */
    function projectGraph(team: Partial<ForgeGraph['nodes'][number]>): ForgeGraph {
      const [root] = createMockGraph().nodes;
      return {
        ...createMockGraph(),
        nodes: [
          { ...root, objectApiName: 'Project__c', recordCount: 1 },
          { ...root, objectApiName: 'Task__c', recordCount: 2, level: 1 },
          { ...root, objectApiName: 'Team__c', recordCount: 1, level: 2, ...team },
        ],
        edges: [
          {
            sourceObject: 'Project__c',
            targetObject: 'Task__c',
            relationshipName: 'Tasks__r',
            type: 'master-detail',
            required: true,
          },
          {
            sourceObject: 'Team__c',
            targetObject: 'Task__c',
            relationshipName: 'Squad__r',
            type: 'lookup',
            required: true,
          },
        ],
      };
    }

    /**
     * A real run over a source holding `source`, the rows above unless a test
     * gives its own, and a target that refuses every record of the objects
     * in `refused`; what the target was sent, per object.
     */
    function realRun(
      source: Record<string, Array<Record<string, unknown>>> = ROWS,
      refused: ReadonlySet<string> = new Set(),
    ): Record<string, Array<Record<string, unknown>>> {
      const inserted: Record<string, Array<Record<string, unknown>>> = {};
      let created = 0;
      const executorDeps: ForgeExecutorDeps = {
        describeFields: async (_org, object) => FIELDS[object] ?? [field('Id')],
        queryRecords: async (org, soql) => {
          const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
          // Copies: a run takes out of what it read the rows it holds back.
          return org === 'src-org' ? (source[object] ?? []).map((row) => ({ ...row })) : [];
        },
        insertRecords: async (_org, object, rows) => {
          (inserted[object] ??= []).push(...rows);
          return rows.map(() =>
            refused.has(object)
              ? {
                  id: '',
                  success: false,
                  errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: the project is closed'],
                }
              : {
                  id: `${object.slice(0, 3)}TGT${String(++created).padStart(9, '0')}`,
                  success: true,
                  errors: [],
                },
          );
        },
      };
      handler.setForgeOrchestrator(
        new ForgeOrchestrator({
          discoveryService: {} as ForgeOrchestratorDeps['discoveryService'],
          executor: new ForgeExecutor(executorDeps),
        }),
      );
      return inserted;
    }

    /** The result the handler posted back. */
    function postedResult(): ForgeExecutionResult | undefined {
      const response = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          (call) => call[0] as BaseMessage & { payload?: { result?: ForgeExecutionResult } },
        )
        .find((m) => m.type === 'forge:execute:response');
      return response?.payload?.result;
    }

    it('holds back what cannot be written without an object unchecked on the page, and says so', async () => {
      // Unchecked on the page, the team was skipped as a node discovery left
      // out: the tasks were sent without it, and the target refused each.
      const inserted = realRun();

      await handler.handle(
        buildMsg('forge:execute', {
          graph: projectGraph({ included: false, leftOutByUser: true }),
          config: createMockConfig({ recordId: PROJECT }),
        }),
      );

      expect(inserted['Project__c']).toHaveLength(1);
      expect(inserted['Task__c']).toBeUndefined();
      expect(inserted['Team__c']).toBeUndefined();
      expect(postedResult()?.errors).toContainEqual({
        objectApiName: 'Task__c',
        stage: 'scope',
        failedCount: 2,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'Squad__c → Team__c (2 records)',
            messages: [
              'Not written: Squad__c may not be left empty, and Team__c is excluded from this run.',
            ],
          },
        ],
      });
    });

    it('records the rows held back for the object left out as failed in the audit trail', async () => {
      // The entry said the project alone: a run that wrote all it read, and
      // ended partial for no reason it gave.
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      deps.configStore = store;
      realRun();

      await handler.handle(
        buildMsg('forge:execute', {
          graph: projectGraph({ included: false, leftOutByUser: true }),
          config: createMockConfig({ recordId: PROJECT }),
        }),
      );

      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          outcome: 'partial',
          objects: [
            { objectApiName: 'Project__c', created: 1, updated: 0, deleted: 0, failed: 0 },
            { objectApiName: 'Task__c', created: 0, updated: 0, deleted: 0, failed: 2 },
          ],
        }),
      ]);
      // The tasks' line says as many failed as the entry records: it said why alone.
      expect(lastLineOf('Task__c')).toBe(
        'Held back Task__c, nothing written, 2 failed: every record needs Team__c, excluded ' +
          'from this run. Objects that cannot be written without it will be skipped.',
      );
    });

    // The target refuses the project, and its tasks are skipped with it. The
    // task staffed by the team left out was held back as it was read: the
    // entry counted it with the other, and the line said 1 failed.
    it('says on the line of the tasks skipped with their project as many failed as the audit trail records', async () => {
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      deps.configStore = store;
      const [staffed, unstaffed] = ROWS['Task__c'];
      realRun(
        { ...ROWS, Task__c: [staffed, { ...unstaffed, Squad__c: undefined }] },
        new Set(['Project__c']),
      );

      await handler.handle(
        buildMsg('forge:execute', {
          graph: projectGraph({ included: false, leftOutByUser: true }),
          config: createMockConfig({ recordId: PROJECT }),
        }),
      );

      expect(lastLineOf('Task__c')).toBe(
        'Skipped Task__c (parent failed): 2 failed, 1 of them held back for want of Team__c, ' +
          'excluded from this run',
      );
      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          objects: expect.arrayContaining([
            {
              objectApiName: 'Task__c',
              created: 0,
              updated: 0,
              deleted: 0,
              failed: 2,
              skipped: 'counted',
            },
          ]),
        }),
      ]);
    });

    it('still sends the rows under an object discovery could not read, which nobody left out', async () => {
      const inserted = realRun();

      await handler.handle(
        buildMsg('forge:execute', {
          graph: projectGraph({
            included: false,
            recordCount: 0,
            status: 'error',
            errors: ['Describe unavailable: INSUFFICIENT_ACCESS'],
          }),
          config: createMockConfig({ recordId: PROJECT }),
        }),
      );

      expect(inserted['Task__c']).toHaveLength(2);
      const said = JSON.stringify(postedResult()?.errors ?? []);
      expect(said).not.toContain('excluded from this run');
    });
  });

  describe('forge:execute', () => {
    it('calls orchestrator.execute and posts result with correlationId', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      const result = createMockResult();
      const unsubscribe = vi.fn();

      vi.mocked(orchestrator.execute).mockResolvedValue(result);
      vi.mocked(orchestrator.on).mockReturnValue(unsubscribe);

      const msg = buildMsg('forge:execute', { graph, config });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      expect(orchestrator.on).toHaveBeenCalledWith('forge:progress', expect.any(Function));
      // No connection in this suite, so no record type table could be built.
      expect(orchestrator.execute).toHaveBeenCalledWith(graph, config, {
        recordTypeMappings: undefined,
        beforeWrite: expect.any(Function),
        stream: { ceiling: 50_000 },
      });
      expect(unsubscribe).toHaveBeenCalled();

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:execute:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        correlationId?: string;
        payload: { result: ForgeExecutionResult };
      };
      expect(response.correlationId).toBe(msg.id);
      // With what it ran with, the two orgs apart from the config.
      const { sourceOrgId, targetOrgId, ...ranWith } = config;
      expect(response.payload.result).toEqual({
        ...result,
        config: ranWith,
        choices: {},
        sourceOrgId,
        targetOrgId,
      });
    });

    it('hands the method Review holds for each PII category to the run', async () => {
      const graph = createMockGraph();
      const config = { ...createMockConfig(), anonymizePII: true };

      await handler.handle(
        buildMsg('forge:execute', {
          graph,
          config,
          anonymizationRules: { email: 'hash', phone: 'redact' },
        }),
      );

      expect(vi.mocked(orchestrator.execute).mock.calls[0][2]).toEqual({
        classifyMet: expect.any(Function),
        beforeWrite: expect.any(Function),
        stream: { ceiling: 50_000 },
        recordTypeMappings: undefined,
        anonymizationRules: { email: 'hash', phone: 'redact' },
      });
    });

    it('refuses an anonymization method it does not know, before anything runs', async () => {
      await handler.handle(
        buildMsg('forge:execute', {
          graph: createMockGraph(),
          config: { ...createMockConfig(), anonymizePII: true },
          anonymizationRules: { email: 'encrypt' },
        }),
      );

      expect(orchestrator.execute).not.toHaveBeenCalled();
      const errors = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.filter((call) => (call[0] as BaseMessage).type === 'forge:execute:error');
      expect(errors).toHaveLength(1);
    });

    describe('copying the files of the cloned records', () => {
      /** The errors the page was answered with, code and message. */
      function executeErrors(): Array<{ code?: string; message: string }> {
        return vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.map(
            ([m]) => m as BaseMessage & { payload: { code?: string; message: string } },
          )
          .filter((m) => m.type === 'forge:execute:error')
          .map((m) => ({ code: m.payload.code, message: m.payload.message }));
      }

      it('hands the size Review set and the acceptance to the run', async () => {
        const files = { maxFileSizeMB: 5, acceptedAsIs: false };

        await handler.handle(
          buildMsg('forge:execute', {
            graph: createMockGraph(),
            config: createMockConfig(),
            files,
          }),
        );

        expect(vi.mocked(orchestrator.execute).mock.calls[0][2]).toMatchObject({ files });
      });

      it('refuses a run that anonymizes before the files were accepted as they are, and records the stop', async () => {
        const store = new ConfigStore(new InMemoryConfigStoreBackend());
        store.initialize();
        deps.configStore = store;
        const guard = deps.infraServices?.productionGuard as ProductionGuard;
        const check = vi.spyOn(guard, 'check');

        await handler.handle(
          buildMsg('forge:execute', {
            graph: createMockGraph(),
            config: { ...createMockConfig(), anonymizePII: true },
            files: { maxFileSizeMB: 10, acceptedAsIs: false },
          }),
        );

        expect(orchestrator.execute).not.toHaveBeenCalled();
        expect(check).not.toHaveBeenCalled();
        expect(executeErrors()).toEqual([
          { code: 'FILES_NOT_ACCEPTED', message: expect.stringContaining('copied as they are') },
        ]);
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'forge_execute',
            outcome: 'stopped',
            details: { code: 'FILES_NOT_ACCEPTED' },
          }),
        ]);
      });

      it('lets a run that anonymizes copy the files once they were accepted as they are', async () => {
        await handler.handle(
          buildMsg('forge:execute', {
            graph: createMockGraph(),
            config: { ...createMockConfig(), anonymizePII: true },
            files: { maxFileSizeMB: 10, acceptedAsIs: true },
          }),
        );

        expect(orchestrator.execute).toHaveBeenCalledTimes(1);
        expect(executeErrors()).toEqual([]);
      });

      it('refuses a file size one call to Salesforce would not carry, before anything runs', async () => {
        await handler.handle(
          buildMsg('forge:execute', {
            graph: createMockGraph(),
            config: createMockConfig(),
            files: { maxFileSizeMB: 50, acceptedAsIs: false },
          }),
        );

        expect(orchestrator.execute).not.toHaveBeenCalled();
        expect(executeErrors()).toHaveLength(1);
      });
    });

    it('forwards progress events with correlationId', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      let capturedListener: ProgressListener | undefined;

      vi.mocked(orchestrator.on).mockImplementation((_type, listener) => {
        capturedListener = listener;
        return vi.fn();
      });
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        if (capturedListener) {
          capturedListener({
            objectName: 'Account',
            status: 'running',
            progress: 50,
            message: 'Inserting...',
          });
        }
        return createMockResult();
      });

      const msg = buildMsg('forge:execute', { graph, config });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const progressCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:progress',
      );
      expect(progressCalls).toHaveLength(1);
      const progressMsg = progressCalls[0][0] as BaseMessage & {
        correlationId?: string;
      };
      expect(progressMsg.correlationId).toBe(msg.id);
    });

    it('posts error message when execute fails', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      vi.mocked(orchestrator.execute).mockRejectedValue(new Error('Execution failed'));

      const msg = buildMsg('forge:execute', { graph, config });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:execute:error',
      );
      expect(errCalls.length).toBeGreaterThanOrEqual(1);
    });

    it.each([
      ['a discovery', 'forge:discover', 'discover'],
      ['a clone', 'forge:execute', 'execute'],
    ] as const)(
      'ends %s that lost its org with the code and the connection the panel words it by',
      async (_what, type, step) => {
        const refused = new OrgConnectionError(
          'CERTIFICATE_NOT_TRUSTED',
          'org-uat',
          '"UAT" was not reached.',
          undefined,
          { org: 'UAT', why: 'SELF_SIGNED_CERT_IN_CHAIN' },
        );
        vi.mocked(orchestrator[step]).mockRejectedValue(refused);

        await handler.handle(
          buildMsg(type, { graph: createMockGraph(), config: createMockConfig() }),
        );

        const ended = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
          .filter((m) => m.type === 'operation:failed');
        expect(ended).toHaveLength(1);
        expect(ended[0].payload).toMatchObject({
          code: 'CERTIFICATE_NOT_TRUSTED',
          orgId: 'org-uat',
          connection: { org: 'UAT', why: 'SELF_SIGNED_CERT_IN_CHAIN' },
        });
      },
    );

    it('unsubscribes progress listener even when execute fails', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      const unsubscribe = vi.fn();

      vi.mocked(orchestrator.on).mockReturnValue(unsubscribe);
      vi.mocked(orchestrator.execute).mockRejectedValue(new Error('Boom'));

      const msg = buildMsg('forge:execute', { graph, config });
      await handler.handle(msg);

      expect(unsubscribe).toHaveBeenCalled();
    });

    it('includes operationId in forge:execute:response payload', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      const result = createMockResult();
      vi.mocked(orchestrator.execute).mockResolvedValue(result);

      const msg = buildMsg('forge:execute', { graph, config });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:execute:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        payload: { result: ForgeExecutionResult; operationId: string };
      };
      expect(response.payload.operationId).toBeDefined();
      expect(response.payload.operationId).toMatch(/^forge-execute-/);
    });

    it('includes code and retryable in error payloads when execute fails', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      vi.mocked(orchestrator.execute).mockRejectedValue(new Error('Execution failed'));

      const msg = buildMsg('forge:execute', { graph, config });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:execute:error',
      );
      expect(errCalls).toHaveLength(1);
      const errPayload = (
        errCalls[0][0] as BaseMessage & {
          payload: { message: string; code: string; retryable: boolean };
        }
      ).payload;
      expect(errPayload.code).toBe('EXECUTE_ERROR');
      expect(errPayload.retryable).toBe(true);
    });

    it('persists result to history via ConfigStore (capped at 20)', async () => {
      const graph = createMockGraph();

      for (let i = 0; i < 25; i++) {
        const config = createMockConfig({
          recordId: `001XXXXXXXXX${String(i).padStart(3, '0')}`,
        });
        const result = createMockResult({ forgeId: `forge-${i}` });
        vi.mocked(orchestrator.execute).mockResolvedValue(result);

        // Each execution reads then writes history
        const currentHistory = Array.from({ length: Math.min(i, 20) }, (_, idx) =>
          createMockResult({ forgeId: `forge-${i - 1 - idx}` }),
        );
        vi.mocked(deps.configStore.get).mockReturnValue(currentHistory);

        const msg = buildMsg('forge:execute', { graph, config });
        await handler.handle(msg);
      }

      // Verify configStore.set was called with history category
      expect(deps.configStore.set).toHaveBeenCalledWith(
        'forge:history',
        expect.any(Array),
        'forge',
      );
    });
  });

  describe('background registry', () => {
    let registry: BackgroundOperationRegistry;
    /** Lifecycle events the registry emitted, in order, per operation. */
    let events: Array<[string, string]>;

    beforeEach(() => {
      registry = new BackgroundOperationRegistry();
      events = [];
      registry.onEvent((operationId, type) => events.push([operationId, type]));
      // The registry reaches a handler through the shared infra bundle, the
      // way composition supplies it, beside the guard every run passes.
      deps.infraServices = {
        backgroundRegistry: registry,
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
    });

    it('stops a run in flight when the registry is disposed', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      let release: (r: ForgeExecutionResult) => void = () => {};
      vi.mocked(orchestrator.execute).mockReturnValue(
        new Promise<ForgeExecutionResult>((resolve) => {
          release = resolve;
        }),
      );

      const run = handler.handle(buildMsg('forge:execute', { graph, config }));
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      expect(registry.getRunning()).toHaveLength(1);

      registry.dispose();

      expect(orchestrator.abort).toHaveBeenCalledTimes(1);
      release(createMockResult());
      await run;
    });

    it('records a run the user stopped as aborted, not as completed', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      let release: (r: ForgeExecutionResult) => void = () => {};
      vi.mocked(orchestrator.execute).mockReturnValue(
        new Promise<ForgeExecutionResult>((resolve) => {
          release = resolve;
        }),
      );

      const run = handler.handle(buildMsg('forge:execute', { graph, config }));
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      const [operationId] = registry.getRunning().map((o) => o.operationId);
      expect(operationId).toBeDefined();

      await handler.handle(buildMsg('forge:abort', {}));

      // The stop is what the registry recorded, and it recorded it once.
      expect(events.filter(([id]) => id === operationId)).toEqual([
        [operationId, 'started'],
        [operationId, 'aborted'],
      ]);

      // The orchestrator settles afterwards, as it does in a real run: that
      // must not turn the stopped run into a completed one.
      release(createMockResult());
      await run;
      expect(events.filter(([id]) => id === operationId)).toEqual([
        [operationId, 'started'],
        [operationId, 'aborted'],
      ]);
    });

    it('lists a run, then stops listing it once it has settled', async () => {
      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(events.map(([, type]) => type)).toEqual(['started', 'completed']);
      expect(registry.getRunning()).toHaveLength(0);
      registry.dispose();
      expect(orchestrator.abort).not.toHaveBeenCalled();
    });

    it('lists a run that threw as failed, not as completed', async () => {
      vi.mocked(orchestrator.execute).mockRejectedValue(new Error('target refused every insert'));

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(events.map(([, type]) => type)).toEqual(['started', 'failed']);
      expect(registry.get(events[0][0])?.resultSummary).toBe('target refused every insert');
    });

    it('lists a run the executor could not finish as failed', async () => {
      // The executor reports that outcome by resolving, not by throwing.
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({ status: 'failure', idRemapCount: 0 }),
      );

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(events.map(([, type]) => type)).toEqual(['started', 'failed']);
    });

    it('lists a discovery that threw as failed', async () => {
      vi.mocked(orchestrator.discover).mockRejectedValue(new Error('source org unreachable'));

      await handler.handle(buildMsg('forge:discover', { config: createMockConfig() }));

      expect(events.map(([, type]) => type)).toEqual(['started', 'failed']);
    });

    it('cancelling a discovery leaves the Forge run beside it alone', async () => {
      // One orchestrator serves every Forge run, so a per-run cancel must not
      // reach it: aborting it here would stop the execute running next to it.
      vi.mocked(orchestrator.discover).mockReturnValue(new Promise<ForgeGraph>(() => {}));
      void handler.handle(buildMsg('forge:discover', { config: createMockConfig() }));
      await vi.waitFor(() => expect(registry.getRunning()).toHaveLength(1));
      const discovery = registry.getRunning()[0];

      registry.abort(discovery.operationId);

      // The walk stops on the signal it was handed; the shared executor is
      // left alone.
      const options = vi.mocked(orchestrator.discover).mock.calls[0][1] as DiscoveryOptions;
      expect(options.signal?.aborted).toBe(true);
      expect(orchestrator.abort).not.toHaveBeenCalled();
    });

    it('records a discovery a newer one superseded as aborted, not as completed', async () => {
      // Stopped by its controller alone, the replaced walk settled with no
      // error, and the registry listed it completed: Live Operations said it
      // had finished, and "forge completed" popped up with no panel open.
      const resolvers: Array<(graph: ForgeGraph) => void> = [];
      vi.mocked(orchestrator.discover).mockImplementation(
        () =>
          new Promise<ForgeGraph>((resolve) => {
            resolvers.push(resolve);
          }),
      );

      const first = handler.handle(buildMsg('forge:discover', { config: createMockConfig() }));
      await vi.waitFor(() => expect(registry.getRunning()).toHaveLength(1));
      const [replaced] = registry.getRunning().map((o) => o.operationId);
      // Past the number walked at once, the oldest is superseded.
      const newer = Array.from({ length: MAX_DISCOVERIES }, (_unused, i) =>
        handler.handle(
          // Its own id: two messages built in the same millisecond share one.
          inboundRequest({
            id: `newer-discover-${i}`,
            type: 'forge:discover',
            timestamp: Date.now(),
            payload: { config: createMockConfig() },
          } as BaseMessage),
        ),
      );
      await vi.waitFor(() => expect(resolvers).toHaveLength(MAX_DISCOVERIES + 1));

      // The replaced walk hands back the partial graph it had reached.
      resolvers[0]({ ...createMockGraph(), nodes: [] });
      await first;

      expect(events.filter(([id]) => id === replaced)).toEqual([
        [replaced, 'started'],
        [replaced, 'aborted'],
      ]);
      // The newer discoveries are the ones still running.
      expect(registry.getRunning().map((o) => o.operationId)).not.toContain(replaced);
      expect(registry.getRunning()).toHaveLength(MAX_DISCOVERIES);

      for (const resolve of resolvers.slice(1)) resolve(createMockGraph());
      await Promise.all(newer);
    });

    describe('the end of a run, as the recent operations read it', () => {
      /**
       * A failed or stopped run posted its screen's error and no end: the
       * recent operations and the side panel showed it running for the rest
       * of the session.
       */
      function ends(): Array<{ type: string; payload: Record<string, unknown> }> {
        return vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
          .filter((m) => m.type === 'operation:completed' || m.type === 'operation:failed');
      }

      it('ends a discovery that failed as failed', async () => {
        vi.mocked(orchestrator.discover).mockRejectedValue(new Error('source org unreachable'));

        await handler.handle(buildMsg('forge:discover', { config: createMockConfig() }));

        expect(ends()).toEqual([
          expect.objectContaining({
            type: 'operation:failed',
            payload: expect.objectContaining({ error: 'source org unreachable' }),
          }),
        ]);
      });

      it('ends a clone that failed as failed, and still shows its error', async () => {
        vi.mocked(orchestrator.execute).mockRejectedValue(new Error('target refused every insert'));

        await handler.handle(
          buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
        );

        expect(ends()).toEqual([
          expect.objectContaining({
            type: 'operation:failed',
            payload: expect.objectContaining({ error: 'target refused every insert' }),
          }),
        ]);
        const shown = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.filter(([m]) => (m as BaseMessage).type === 'forge:execute:error');
        expect(shown).toHaveLength(1);
      });

      it('ends a clone the user stopped as aborted, in the lifecycle and the registry', async () => {
        let stop: (err: Error) => void = () => {};
        vi.mocked(orchestrator.execute).mockReturnValue(
          new Promise<ForgeExecutionResult>((_resolve, reject) => {
            stop = reject;
          }),
        );
        const run = handler.handle(
          buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
        );
        await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
        const [operationId] = registry.getRunning().map((o) => o.operationId);

        await handler.handle(buildMsg('forge:abort', {}));
        // The executor stops between two batches with its own error.
        stop(new ForgeAbortedError('Forge execution was aborted by user request.'));
        await run;

        expect(ends()).toEqual([
          expect.objectContaining({
            type: 'operation:completed',
            payload: { operationId, result: { aborted: true } },
          }),
        ]);
        expect(registry.get(operationId)?.status).toBe('aborted');
      });

      it('ends a clone stopped before it started as aborted', async () => {
        let releaseLookup: () => void = () => {};
        mockGetConn.mockImplementation(
          () =>
            new Promise((resolve) => {
              releaseLookup = () => resolve({} as never);
            }),
        );
        try {
          const run = handler.handle(
            buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
          );
          await vi.waitFor(() => expect(registry.getRunning()).toHaveLength(1));

          await handler.handle(buildMsg('forge:abort', {}));
          releaseLookup();
          await run;
        } finally {
          // The lookup that hangs is this case's alone.
          mockGetConn.mockReset();
        }

        expect(orchestrator.execute).not.toHaveBeenCalled();
        expect(ends()).toEqual([
          expect.objectContaining({
            type: 'operation:completed',
            payload: expect.objectContaining({ result: { aborted: true } }),
          }),
        ]);
      });

      it('still ends a clone as failed when it fails while the stop is pending', async () => {
        let fail: (err: Error) => void = () => {};
        vi.mocked(orchestrator.execute).mockReturnValue(
          new Promise<ForgeExecutionResult>((_resolve, reject) => {
            fail = reject;
          }),
        );
        const run = handler.handle(
          buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
        );
        await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));

        await handler.handle(buildMsg('forge:abort', {}));
        fail(new Error('INVALID_SESSION_ID: Session expired or invalid'));
        await run;

        expect(ends()).toEqual([
          expect.objectContaining({
            type: 'operation:failed',
            payload: expect.objectContaining({
              error: 'INVALID_SESSION_ID: Session expired or invalid',
            }),
          }),
        ]);
      });
    });
  });

  describe('forge:execute in Live Operations', () => {
    let tracker: LiveOperationTracker;
    let registry: BackgroundOperationRegistry;

    beforeEach(() => {
      tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      registry = new BackgroundOperationRegistry();
      deps.infraServices = {
        backgroundRegistry: registry,
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
    });

    afterEach(() => {
      tracker.dispose();
      registry.dispose();
    });

    function execute(graph: ForgeGraph = createMockGraph()): Promise<boolean> {
      return handler.handle(buildMsg('forge:execute', { graph, config: createMockConfig() }));
    }

    it('lists a clone while it runs, under the id its Cancel reaches it by', async () => {
      let listed: LiveOperation[] = [];
      let running: string[] = [];
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        listed = tracker.getAll().map((op) => ({ ...op }));
        running = registry.getRunning().map((op) => op.operationId);
        return createMockResult();
      });

      await execute();

      expect(listed).toEqual([expect.objectContaining({ module: 'forge', status: 'running' })]);
      // Cancel sends the listed id to the registry, which stops the run by it.
      expect(running).toEqual([listed[0].operationId]);
      expect(tracker.get(listed[0].operationId)?.status).toBe('completed');
    });

    it('lists a clone paused while it is paused, and running again once resumed', async () => {
      const seen: string[] = [];
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        const id = tracker.getAll()[0].operationId;
        await handler.handle(buildMsg('forge:pause'));
        seen.push(tracker.get(id)?.status ?? 'unlisted');
        await handler.handle(buildMsg('forge:resume'));
        seen.push(tracker.get(id)?.status ?? 'unlisted');
        return createMockResult();
      });

      await execute();

      expect(seen).toEqual(['paused', 'running']);
    });

    /** What answered a pause or a resume, in order. */
    const pauseAnswers = (): unknown[] =>
      vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: unknown })
        .filter((m) => /^forge:(pause|resume):response$/.test(m.type))
        .map((m) => [m.type, m.payload]);

    it('can be let go on from Live Operations once its page was closed, by the id it is listed under', async () => {
      const seen: unknown[] = [];
      let id = '';
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        id = tracker.getAll()[0].operationId;
        seen.push(tracker.get(id)?.pausable);
        // Paused from its page, which names it by its request, then from the list.
        await handler.handle(buildMsg('forge:pause', { requestId: 'wv-run' }));
        seen.push(tracker.get(id)?.status);
        await handler.handle(buildMsg('forge:resume', { operationId: id }));
        seen.push(tracker.get(id)?.status);
        return createMockResult();
      });

      await handler.handle({
        ...buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
        id: 'wv-run' as InboundRequest['id'],
      });

      expect(seen).toEqual([true, 'paused', 'running']);
      expect(orchestrator.pause).toHaveBeenCalledOnce();
      // Once as it begins, for what an earlier run was left on, and once asked.
      expect(orchestrator.resume).toHaveBeenCalledTimes(2);
      // Said to every panel, the run by both its ids.
      expect(pauseAnswers()).toEqual([
        [
          'forge:pause:response',
          { success: true, operationId: id, requestId: 'wv-run', paused: true },
        ],
        [
          'forge:resume:response',
          { success: true, operationId: id, requestId: 'wv-run', paused: false },
        ],
      ]);
    });

    it('holds no other clone in place of one named that is not under way', async () => {
      let status: string | undefined;
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        await handler.handle(buildMsg('forge:pause', { requestId: 'wv-waiting-on-the-guard' }));
        status = tracker.getAll()[0].status;
        return createMockResult();
      });

      await execute();

      expect(status).toBe('running');
      expect(orchestrator.pause).not.toHaveBeenCalled();
      expect(pauseAnswers()).toEqual([
        [
          'forge:pause:response',
          expect.objectContaining({
            success: false,
            requestId: 'wv-waiting-on-the-guard',
            paused: false,
          }),
        ],
      ]);
    });

    it('moves object by object, with the records of the objects the run is through', async () => {
      let listener: ProgressListener | undefined;
      vi.mocked(orchestrator.on).mockImplementation((_type, l) => {
        listener = l as ProgressListener;
        return vi.fn();
      });
      const account = createMockGraph().nodes[0];
      const graph = {
        ...createMockGraph(),
        nodes: [account, { ...account, objectApiName: 'Contact', level: 1 }],
      };
      let midway: LiveOperation | undefined;
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        listener?.({
          objectName: 'Account',
          status: 'running',
          progress: 0,
          recordCount: 10,
          message: 'Inserting 10 Account records in 1 batch(es)...',
        });
        listener?.({
          objectName: 'Account',
          status: 'done',
          progress: 100,
          message: 'Completed Account: 10 succeeded, 0 failed',
        });
        midway = { ...tracker.getAll()[0] };
        return createMockResult();
      });

      await execute(graph);

      expect(midway).toMatchObject({
        status: 'running',
        percentage: 50,
        processedRecords: 10,
        currentStep: 'Completed Account: 10 succeeded, 0 failed',
      });
    });

    it('counts every write of an object written twice, the emails that waited for their task with the others', async () => {
      // The email node ends once the emails that waited for their task are
      // in, and each of its two writes names its own records: the count kept
      // the last one named, the emails that had waited alone.
      let listener: ProgressListener | undefined;
      vi.mocked(orchestrator.on).mockImplementation((_type, l) => {
        listener = l as ProgressListener;
        return vi.fn();
      });
      const account = createMockGraph().nodes[0];
      const graph = {
        ...createMockGraph(),
        nodes: [
          { ...account, objectApiName: 'EmailMessage' },
          { ...account, objectApiName: 'Task', level: 1 },
        ],
      };
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        const events: ForgeProgressEvent[] = [
          {
            objectName: 'EmailMessage',
            status: 'running',
            progress: 0,
            recordCount: 1,
            message: 'Inserting 1 EmailMessage records in 1 batch(es)...',
          },
          {
            objectName: 'EmailMessage',
            status: 'running',
            progress: 100,
            message:
              'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks',
          },
          {
            objectName: 'Task',
            status: 'running',
            progress: 0,
            recordCount: 2,
            message: 'Inserting 2 Task records in 1 batch(es)...',
          },
          {
            objectName: 'Task',
            status: 'done',
            progress: 100,
            message: 'Completed Task: 2 succeeded, 0 failed',
          },
          {
            objectName: 'EmailMessage',
            status: 'running',
            progress: 0,
            recordCount: 2,
            message: 'Inserting 2 EmailMessage records in 1 batch(es)...',
          },
          {
            objectName: 'EmailMessage',
            status: 'done',
            progress: 100,
            message:
              'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks; after their task: 2 succeeded, 0 failed',
          },
        ];
        for (const event of events) listener?.(event);
        return createMockResult();
      });

      await execute(graph);

      expect(tracker.getAll()[0]).toMatchObject({ processedRecords: 5 });
    });

    it('counts both rounds of the price book entries, the standard prices before the others', async () => {
      let listener: ProgressListener | undefined;
      vi.mocked(orchestrator.on).mockImplementation((_type, l) => {
        listener = l as ProgressListener;
        return vi.fn();
      });
      const account = createMockGraph().nodes[0];
      const graph = {
        ...createMockGraph(),
        nodes: [{ ...account, objectApiName: 'PricebookEntry' }],
      };
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        for (const recordCount of [2, 3]) {
          listener?.({
            objectName: 'PricebookEntry',
            status: 'running',
            progress: 0,
            recordCount,
            message: `Inserting ${recordCount} PricebookEntry records in 1 batch(es)...`,
          });
        }
        listener?.({
          objectName: 'PricebookEntry',
          status: 'done',
          progress: 100,
          message: 'Completed PricebookEntry: 5 succeeded, 0 failed',
        });
        return createMockResult();
      });

      await execute(graph);

      expect(tracker.getAll()[0]).toMatchObject({ processedRecords: 5 });
    });

    it('ends a clone that threw as failed, with its error', async () => {
      vi.mocked(orchestrator.execute).mockRejectedValue(new Error('target refused every insert'));

      await execute();

      expect(tracker.getAll()).toEqual([
        expect.objectContaining({ status: 'failed', error: 'target refused every insert' }),
      ]);
    });

    it('ends a clone the executor could not finish as failed', async () => {
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({ status: 'failure', idRemapCount: 0 }),
      );

      await execute();

      expect(tracker.getAll()).toEqual([expect.objectContaining({ status: 'failed' })]);
    });

    it('ends a clone the org refused part of as partial', async () => {
      vi.mocked(orchestrator.execute).mockResolvedValue(createMockResult({ status: 'partial' }));

      await execute();

      expect(tracker.getAll()).toEqual([expect.objectContaining({ status: 'partial' })]);
    });

    it('ends a clone a cancel stopped as cancelled', async () => {
      vi.mocked(orchestrator.execute).mockRejectedValue(
        new ForgeAbortedError('Forge execution was aborted by user request.'),
      );

      await execute();

      expect(tracker.getAll()).toEqual([expect.objectContaining({ status: 'cancelled' })]);
    });

    it('counts what a cancelled clone had written of the object it was at, whose progress said none of it', async () => {
      const cancel = new ForgeAbortedError('Forge execution was aborted by user request.');
      keepPartialSummary(cancel, {
        successCount: 210,
        updatedCount: 0,
        linkedCount: 0,
        wouldInsertCount: 0,
        failedCount: 0,
        skippedCount: 0,
        remapCount: 210,
        errors: [],
        truncatedObjects: [],
        remapTable: {},
        existingRecords: [],
        existingSourceIds: [],
        updatedSourceIds: [],
        remapByObject: [
          { objectApiName: 'Account', created: 10, linked: 0 },
          { objectApiName: 'Contact', created: 200, linked: 0 },
        ],
        createdByObject: [],
        readByObject: [],
        failedReads: [],
      });
      vi.mocked(orchestrator.execute).mockRejectedValue(cancel);

      await execute();

      expect(tracker.getAll()).toEqual([
        expect.objectContaining({ status: 'cancelled', atEnd: { records: 210 } }),
      ]);
    });

    it('leaves out of what the clone went through an object a cancel stopped while it was written', async () => {
      // Its records are those handed to its write, 250 of them never sent.
      // Ended done, it was counted: the clone was listed cancelled at 100%,
      // every record of it processed.
      let listener: ProgressListener | undefined;
      vi.mocked(orchestrator.on).mockImplementation((_type, l) => {
        listener = l as ProgressListener;
        return vi.fn();
      });
      const account = createMockGraph().nodes[0];
      const graph = {
        ...createMockGraph(),
        nodes: [account, { ...account, objectApiName: 'Contact', level: 1 }],
      };
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        const events: ForgeProgressEvent[] = [
          {
            objectName: 'Account',
            status: 'running',
            progress: 0,
            recordCount: 10,
            message: 'Inserting 10 Account records in 1 batch(es)...',
          },
          {
            objectName: 'Account',
            status: 'done',
            progress: 100,
            message: 'Completed Account: 10 succeeded, 0 failed',
          },
          {
            objectName: 'Contact',
            status: 'running',
            progress: 0,
            recordCount: 450,
            message: 'Inserting 450 Contact records in 3 batch(es)...',
          },
          {
            objectName: 'Contact',
            status: 'stopped',
            progress: 100,
            message: 'Stopped Contact: 200 succeeded, 0 failed, 250 not sent',
          },
        ];
        for (const event of events) listener?.(event);
        throw new ForgeAbortedError('Forge execution was aborted by user request.');
      });

      await execute(graph);

      expect(tracker.getAll()).toEqual([
        expect.objectContaining({
          status: 'cancelled',
          percentage: 50,
          processedRecords: 10,
          currentStep: 'Stopped Contact: 200 succeeded, 0 failed, 250 not sent',
        }),
      ]);
    });
  });

  describe('forge:progress on its way to the page', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** What the page was told of `objectName`, event by event. */
    function toldOf(objectName: string): Array<Record<string, unknown>> {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .filter((m) => m.type === 'forge:progress' && m.payload.objectName === objectName)
        .map((m) => m.payload);
    }

    /** A run whose executor reports `events` one after the other, the clock standing still. */
    async function runReporting(events: ForgeProgressEvent[]): Promise<void> {
      // Every event after the first comes within the interval the page's
      // events are throttled to.
      vi.useFakeTimers();
      let listener: ProgressListener | undefined;
      vi.mocked(orchestrator.on).mockImplementation((_type, l) => {
        listener = l as ProgressListener;
        return vi.fn();
      });
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        for (const event of events) listener?.(event);
        return createMockResult();
      });
      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );
    }

    it('carries the records of a write to the page when its first batch follows at once', async () => {
      // The write's first event names its records, and the throttle kept the
      // batch that came right after it: the node card never heard of them.
      await runReporting([
        {
          objectName: 'Account',
          status: 'running',
          progress: 0,
          recordCount: 10,
          message: 'Inserting 10 Account records in 1 batch(es)...',
        },
        {
          objectName: 'Account',
          status: 'done',
          progress: 100,
          message: 'Completed Account: 10 succeeded, 0 failed',
        },
        {
          objectName: 'Contact',
          status: 'running',
          progress: 0,
          recordCount: 12,
          fieldCount: 30,
          createableFieldCount: 21,
          message: 'Inserting 12 Contact records in 1 batch(es)...',
        },
        {
          objectName: 'Contact',
          status: 'running',
          progress: 100,
          message: 'batch 1/1 — 12/12 records',
        },
        {
          objectName: 'Contact',
          status: 'done',
          progress: 100,
          message: 'Completed Contact: 12 succeeded, 0 failed',
        },
      ]);

      expect(toldOf('Contact').at(-1)).toMatchObject({
        status: 'done',
        recordCount: 12,
        fieldCount: 30,
        createableFieldCount: 21,
      });
    });

    it('tells the page the records of every write of an object so far, not those of the last write', async () => {
      // The standard prices go before the others: two writes of one object,
      // each naming its own records.
      await runReporting(
        [2, 3].flatMap((recordCount): ForgeProgressEvent[] => [
          {
            objectName: 'PricebookEntry',
            status: 'running',
            progress: 0,
            recordCount,
            message: `Inserting ${recordCount} PricebookEntry records in 1 batch(es)...`,
          },
          {
            objectName: 'PricebookEntry',
            status: 'done',
            progress: 100,
            message: `Completed PricebookEntry: ${recordCount} succeeded, 0 failed`,
          },
        ]),
      );

      expect(toldOf('PricebookEntry').map((event) => event.recordCount)).toEqual([2, 2, 5, 5]);
    });

    it('tells the page of an object a cancel stopped before it tells it the run stopped', async () => {
      // The run throws right after the object's last word. Held by the
      // throttle, that word would go out with the flush after the run's
      // error, and the page takes no event of a run once its error has come.
      vi.useFakeTimers();
      let listener: ProgressListener | undefined;
      vi.mocked(orchestrator.on).mockImplementation((_type, l) => {
        listener = l as ProgressListener;
        return vi.fn();
      });
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        listener?.({
          objectName: 'Account',
          status: 'running',
          progress: 0,
          recordCount: 450,
          message: 'Inserting 450 Account records in 3 batch(es)...',
        });
        listener?.({
          objectName: 'Account',
          status: 'stopped',
          progress: 100,
          message: 'Stopped Account: 200 succeeded, 0 failed, 250 not sent',
        });
        throw new ForgeAbortedError('Forge execution was aborted by user request.');
      });

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      const told = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .filter((m) => m.type === 'forge:progress' || m.type === 'forge:execute:error')
        .map((m) =>
          m.type === 'forge:progress'
            ? `${String(m.payload.status)} ${String(m.payload.objectName)}`
            : m.type,
        );
      expect(told).toEqual(['running Account', 'stopped Account', 'forge:execute:error']);
    });

    it('says nothing of the records of an object no write has named', async () => {
      await runReporting([
        {
          objectName: 'Account',
          status: 'skipped',
          progress: 100,
          message: 'Skipped Account (excluded)',
        },
      ]);

      expect(toldOf('Account')).toHaveLength(1);
      expect(toldOf('Account')[0]).not.toHaveProperty('recordCount');
    });

    it('tells the page with each event the calls the run has made so far, the record types read for it among them', async () => {
      // The execution tile gave discovery's estimate for the whole run while
      // the run counted every call it sent: the calls made reached the page
      // with the results alone.
      // Each org answers the record types on two pages: four calls before the
      // executor has the run.
      mockGetConn.mockImplementation(
        async () =>
          ({
            query: vi.fn().mockResolvedValue({
              records: [],
              totalSize: 0,
              done: false,
              nextRecordsUrl: '/services/data/v66.0/query/01g-2000',
            }),
            queryMore: vi.fn().mockResolvedValue({ records: [], done: true, totalSize: 0 }),
          }) as never,
      );
      /** What the executor's deps have sent this session: a run counts from where it starts. */
      let sent = 30;
      handler.setForgeOrchestrator(orchestrator, {
        requestsSent: () => sent,
        targetAutomation: QUIET_TARGET,
      });
      let listener: ProgressListener | undefined;
      vi.mocked(orchestrator.on).mockImplementation((_type, l) => {
        listener = l as ProgressListener;
        return vi.fn();
      });
      vi.mocked(orchestrator.execute).mockImplementation(async () => {
        // The root's describe and its read, then its write.
        sent += 2;
        listener?.({ objectName: 'Account', status: 'running', progress: 0, message: 'Reading' });
        sent += 1;
        listener?.({ objectName: 'Account', status: 'done', progress: 100, message: 'Done' });
        return createMockResult({ apiCalls: 3 });
      });

      try {
        await handler.handle(
          buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
        );
      } finally {
        mockGetConn.mockReset();
      }

      expect(toldOf('Account').map((event) => event.apiCalls)).toEqual([6, 7]);
    });

    it('says nothing of the calls of a run whose executor counts none', async () => {
      // Its result gives no count either: the record types alone would read
      // as the run's.
      await runReporting([
        { objectName: 'Account', status: 'done', progress: 100, message: 'Done' },
      ]);

      expect(toldOf('Account')).toHaveLength(1);
      expect(toldOf('Account')[0]).not.toHaveProperty('apiCalls');
    });
  });

  describe('forge:execute duplicate guard', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Count of forge:execute:error payloads carrying the DUPLICATE code. */
    function duplicateErrors(): number {
      return vi.mocked(deps.broker.postToWebview).mock.calls.filter((call) => {
        const m = call[0] as BaseMessage & { payload?: { code?: string } };
        return m.type === 'forge:execute:error' && m.payload?.code === 'DUPLICATE';
      }).length;
    }

    it('refuses an identical payload while the first run is still in flight', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      let release: (r: ForgeExecutionResult) => void = () => {};
      vi.mocked(orchestrator.execute).mockReturnValue(
        new Promise<ForgeExecutionResult>((resolve) => {
          release = resolve;
        }),
      );

      const first = handler.handle(buildMsg('forge:execute', { graph, config }));
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      expect(duplicateErrors()).toBe(1);
      // The first run reads both orgs' record types before it starts.
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));

      release(createMockResult());
      await first;
    });

    it('says a run sent twice in a sentence, with no id and no list of its objects', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      vi.mocked(orchestrator.execute).mockResolvedValue(createMockResult({ idRemapCount: 5 }));
      await handler.handle(buildMsg('forge:execute', { graph, config }));
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      const refused = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: { message?: string } })
        .filter((m) => m.type === 'forge:execute:error');
      expect(refused.map((m) => m.payload.message)).toEqual([FORGE_SENT_TWICE_MESSAGE]);
    });

    it('takes the same record again within the minute once the run anonymizes it', async () => {
      // A clone run again because the first one was not anonymized was "the
      // same run", refused for a minute.
      const graph = createMockGraph();
      vi.mocked(orchestrator.execute).mockResolvedValue(createMockResult({ idRemapCount: 5 }));
      await handler.handle(buildMsg('forge:execute', { graph, config: createMockConfig() }));
      for (const config of [
        createMockConfig({ anonymizePII: true }),
        createMockConfig({ anonymizePII: true, anonymizationMode: 'everything' }),
      ])
        await handler.handle(buildMsg('forge:execute', { graph, config }));

      expect(orchestrator.execute).toHaveBeenCalledTimes(3);
      expect(duplicateErrors()).toBe(0);
    });

    it('refuses another run while one asked to stop is still under way, until it has ended', async () => {
      // The executor holds one run's pause and abort. A run started while
      // another was still stopping — the page offers its way out of an abort
      // that goes unanswered — cleared the abort the other was stopping on,
      // and the other wrote on once its step was done.
      let release: (r: ForgeExecutionResult) => void = () => {};
      vi.mocked(orchestrator.execute).mockReturnValueOnce(
        new Promise<ForgeExecutionResult>((resolve) => {
          release = resolve;
        }),
      );
      const first = handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      await handler.handle(buildMsg('forge:abort'));

      /** A run of another record, so no duplicate of the first. */
      const another = (): InboundRequest =>
        buildMsg('forge:execute', {
          graph: createMockGraph(),
          config: createMockConfig({ recordId: '001000000000456' }),
        });
      const refused = another();
      await handler.handle(refused);

      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      const errors = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .filter((m) => m.type === 'forge:execute:error' && m.correlationId === refused.id);
      expect(errors).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({
            message:
              'Another Forge run is still under way in this window: start this one once it has ended. A run asked to stop ends once the step under way is done.',
            code: 'FORGE_RUNNING',
            retryable: true,
          }),
        }),
      ]);
      const trail = vi
        .mocked(deps.configStore.set)
        .mock.calls.filter(([key]) => key === 'audit:trail');
      expect(trail.at(-1)?.[1]).toEqual([
        expect.objectContaining({
          operationId: refused.id,
          outcome: 'stopped',
          details: { code: 'FORGE_RUNNING' },
        }),
      ]);

      release(createMockResult());
      await first;
      await handler.handle(another());

      expect(orchestrator.execute).toHaveBeenCalledTimes(2);
    });

    it('lets the user re-run immediately after a failed run', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();

      vi.mocked(orchestrator.execute).mockRejectedValueOnce(new Error('Bulk job failed'));
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      vi.mocked(orchestrator.execute).mockResolvedValueOnce(createMockResult());
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      // The retry actually ran: a failed clone must not lock the recipe out.
      expect(orchestrator.execute).toHaveBeenCalledTimes(2);
      expect(duplicateErrors()).toBe(0);
    });

    it('lets the user re-run a run that completed without writing anything', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();

      vi.mocked(orchestrator.execute).mockResolvedValueOnce(
        createMockResult({ status: 'failure', idRemapCount: 0 }),
      );
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      vi.mocked(orchestrator.execute).mockResolvedValueOnce(createMockResult());
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      expect(orchestrator.execute).toHaveBeenCalledTimes(2);
      expect(duplicateErrors()).toBe(0);
    });

    it('lets the user re-run a run that only linked records the target already held', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();

      vi.mocked(orchestrator.execute).mockResolvedValueOnce(
        createMockResult({ status: 'success', idRemapCount: 3, linkedExistingCount: 3 }),
      );
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      vi.mocked(orchestrator.execute).mockResolvedValueOnce(createMockResult());
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      expect(orchestrator.execute).toHaveBeenCalledTimes(2);
      expect(duplicateErrors()).toBe(0);
    });

    it('lets the user re-run a run whose remap table holds only what it matched', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();

      // The standard price book and a parent found in place are in the remap
      // table, not in what the run created.
      vi.mocked(orchestrator.execute).mockResolvedValueOnce(
        createMockResult({
          status: 'success',
          idRemapCount: 2,
          linkedExistingCount: 0,
          createdCount: 0,
        }),
      );
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      vi.mocked(orchestrator.execute).mockResolvedValueOnce(createMockResult());
      await handler.handle(buildMsg('forge:execute', { graph, config }));

      expect(orchestrator.execute).toHaveBeenCalledTimes(2);
      expect(duplicateErrors()).toBe(0);
    });

    it('holds an identical re-run for the cooldown after a run that wrote, then releases it', async () => {
      vi.useFakeTimers();
      const graph = createMockGraph();
      const config = createMockConfig();
      vi.mocked(orchestrator.execute).mockResolvedValue(createMockResult({ idRemapCount: 5 }));

      await handler.handle(buildMsg('forge:execute', { graph, config }));

      // Straight after a writing run: an accidental second submit is refused.
      await handler.handle(buildMsg('forge:execute', { graph, config }));
      expect(duplicateErrors()).toBe(1);
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);

      // Past the cooldown (60s) the same recipe is runnable again — it used to
      // stay blocked for the tracker's full 1h TTL.
      vi.advanceTimersByTime(61_000);
      await handler.handle(buildMsg('forge:execute', { graph, config }));
      expect(orchestrator.execute).toHaveBeenCalledTimes(2);
      expect(duplicateErrors()).toBe(1);
    });
  });

  describe('production guard', () => {
    /** Wires a mock ProductionGuard into deps.infraServices and returns its spies. */
    function wireGuard(behavior: {
      allowed: boolean;
      requiresConfirmation?: boolean;
      blockedReason?: string;
      confirmed?: boolean;
    }): {
      check: ReturnType<typeof vi.fn>;
      confirmIfNeeded: ReturnType<typeof vi.fn>;
    } {
      const check = vi.fn().mockReturnValue({
        allowed: behavior.allowed,
        requiresConfirmation: behavior.requiresConfirmation ?? false,
        blockedReason: behavior.blockedReason,
        warnings: [],
        impactSummary: 'INSERT 10 Account record(s) on production org tgt-org [module: forge]',
      });
      const confirmIfNeeded = vi.fn().mockResolvedValue(behavior.confirmed ?? true);
      // The run's own questions, answered yes: the guard's are under test.
      const confirmRun = vi.fn().mockResolvedValue('confirmed');
      deps.infraServices = {
        performanceTracker: { start: vi.fn(), complete: vi.fn() },
        productionGuard: { check, confirmIfNeeded, confirmRun },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      return { check, confirmIfNeeded };
    }

    function mockTargetOrgType(orgType: string): void {
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType,
      } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);
    }

    it('refuses with NOT_INITIALIZED, and runs nothing, when no Production Guard was injected', async () => {
      // A host that never wired the guard used to skip it and run the clone.
      deps.infraServices = undefined;
      mockTargetOrgType('Production');

      const msg = buildMsg('forge:execute', {
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      await handler.handle(msg);

      expect(orchestrator.execute).not.toHaveBeenCalled();
      const errors = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: { code?: string } })
        .filter((m) => m.type === 'forge:execute:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].correlationId).toBe(msg.id);
      expect(errors[0].payload.code).toBe('NOT_INITIALIZED');
      // Recorded as the guard's own refusals are, with the code that says why.
      const trail = vi
        .mocked(deps.configStore.set)
        .mock.calls.filter(([key]) => key === 'audit:trail');
      expect(trail.at(-1)?.[1]).toEqual([
        expect.objectContaining({
          action: 'forge_execute',
          outcome: 'stopped',
          details: { code: 'NOT_INITIALIZED' },
        }),
      ]);
    });

    /** The `forge:execute:error`s the page was sent. */
    function executeErrors(): Array<
      BaseMessage & { payload: { message: string; code: string; gate?: unknown } }
    > {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          ([m]) =>
            m as BaseMessage & { payload: { message: string; code: string; gate?: unknown } },
        )
        .filter((m) => m.type === 'forge:execute:error');
    }

    it('refuses a production target before anything is read', async () => {
      // The panel wrote to production behind a modal the setting turned off;
      // the command line and the Frozen load refuse such an org outright.
      const requestConfirmation = vi.fn().mockResolvedValue(true);
      const requestRunConfirmation = vi.fn().mockResolvedValue(true);
      const guard = new ProductionGuard({
        requestConfirmation,
        requestRunConfirmation,
      });
      const check = vi.spyOn(guard, 'check');
      deps.infraServices = {
        productionGuard: guard,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType: 'Production',
        alias: 'PROD',
      } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);

      const msg = buildMsg('forge:execute', {
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      await handler.handle(msg);

      expect(check).not.toHaveBeenCalled();
      expect(requestConfirmation).not.toHaveBeenCalled();
      expect(requestRunConfirmation).not.toHaveBeenCalled();
      expect(mockGetConn).not.toHaveBeenCalled();
      expect(orchestrator.execute).not.toHaveBeenCalled();
      const errors = executeErrors();
      expect(errors).toHaveLength(1);
      expect(errors[0].correlationId).toBe(msg.id);
      expect(errors[0].payload).toMatchObject({
        code: 'PRODUCTION_TARGET',
        gate: { code: 'PRODUCTION_TARGET' },
      });
      expect(errors[0].payload.message).toBe(
        'PROD is a production org, or an org SandForge cannot tell is a sandbox, a scratch org ' +
          'or a Developer Edition org: Forge writes to those only. Nothing was read or written.',
      );
      // Stopped, not failed: no run started, so none is ended either.
      const types = vi.mocked(deps.broker.postToWebview).mock.calls.map(([m]) => m.type);
      expect(types).not.toContain('operation:started');
      expect(types).not.toContain('operation:failed');
      const trail = vi
        .mocked(deps.configStore.set)
        .mock.calls.filter(([key]) => key === 'audit:trail');
      expect(trail.at(-1)?.[1]).toEqual([
        expect.objectContaining({
          action: 'forge_execute',
          outcome: 'stopped',
          details: { code: 'PRODUCTION_TARGET' },
        }),
      ]);
    });

    it('refuses an org the registry does not know as it refuses a production org', async () => {
      // Nothing shows 'tgt-org' is a sandbox. It was classed as development
      // once, and the run started without a word to the user.
      vi.mocked(deps.orgManager.getOrg).mockReturnValue(undefined);

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(executeErrors().map((e) => e.payload.code)).toEqual(['PRODUCTION_TARGET']);
      expect(executeErrors()[0].payload.message).toMatch(/^tgt-org is a production org/);
    });

    it('blocks the execution when the guard refuses — no write, forge:execute:error', async () => {
      const guard = wireGuard({
        allowed: false,
        blockedReason: 'insert is not allowed on production org tgt-org',
      });
      mockTargetOrgType('Sandbox');

      const msg = buildMsg('forge:execute', {
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      await handler.handle(msg);

      expect(guard.check).toHaveBeenCalledTimes(1);
      expect(guard.confirmIfNeeded).not.toHaveBeenCalled();
      expect(orchestrator.execute).not.toHaveBeenCalled();
      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:execute:error',
      );
      expect(errCalls).toHaveLength(1);
      const errPayload = (
        errCalls[0][0] as BaseMessage & {
          payload: { message: string; code: string; retryable: boolean };
        }
      ).payload;
      expect(errPayload.message).toContain('insert is not allowed on production org tgt-org');
      expect(errPayload.code).toBe('GUARD_BLOCKED');
    });

    it('cancels the execution when the user declines the confirmation the guard asks for', async () => {
      const guard = wireGuard({
        allowed: true,
        requiresConfirmation: true,
        confirmed: false,
      });
      mockTargetOrgType('Sandbox');

      const msg = buildMsg('forge:execute', {
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      await handler.handle(msg);

      expect(guard.confirmIfNeeded).toHaveBeenCalledTimes(1);
      expect(orchestrator.execute).not.toHaveBeenCalled();
      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:execute:error',
      );
      expect(errCalls).toHaveLength(1);
      const errPayload = (
        errCalls[0][0] as BaseMessage & {
          payload: { message: string; code: string; retryable: boolean };
        }
      ).payload;
      expect(errPayload.message).toContain('confirmation declined');
      expect(errPayload.code).toBe('GUARD_DECLINED');
    });

    /**
     * A real guard judging a run into a sandbox, its check spied on: what it
     * is told the run writes is what its summary says.
     */
    function judgedOnSandbox(): () => string | undefined {
      const guard = new ProductionGuard({ requestRunConfirmation: async () => true });
      const check = vi.spyOn(guard, 'check');
      deps.infraServices = {
        productionGuard: guard,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      mockTargetOrgType('Sandbox');
      return () => check.mock.results[0]?.value.impactSummary;
    }

    it('tells the guard of a starter template as an unknown number of records, naming every object it writes', async () => {
      // Its graph skips discovery and holds each count at a placeholder zero:
      // the guard read "INSERT 0 Account record(s)" of a run that reads and
      // writes the four objects of the template.
      const summary = judgedOnSandbox();

      await handler.handle(
        buildMsg('forge:execute', {
          graph: buildSyntheticForgeGraph(['Account', 'Contact', 'Opportunity', 'Case']),
          config: createMockConfig(),
        }),
      );

      expect(summary()).toBe(
        'INSERT an unknown number of Account, Contact, Opportunity, Case record(s), plus the related records the run adds, on development org tgt-org [module: forge]',
      );
    });

    it('tells the guard of the objects the run writes and their records, none of an object left out', async () => {
      const summary = judgedOnSandbox();
      const account = createMockGraph().nodes[0];
      const graph: ForgeGraph = {
        ...createMockGraph(),
        nodes: [
          {
            ...account,
            objectApiName: 'Contact',
            recordCount: 500,
            included: false,
            leftOutByUser: true,
          },
          account,
          { ...account, objectApiName: 'Case', recordCount: 4, level: 1 },
        ],
        totalRecords: 514,
      };

      await handler.handle(buildMsg('forge:execute', { graph, config: createMockConfig() }));

      expect(summary()).toBe(
        'INSERT at most 14 Account, Case record(s), plus the related records the run adds, on development org tgt-org [module: forge]',
      );
    });

    /** An account, and the 4 000 cases of its table discovery counted. */
    function accountAndItsCases(): ForgeGraph {
      const account = createMockGraph().nodes[0];
      return {
        ...createMockGraph(),
        nodes: [account, { ...account, objectApiName: 'Case', recordCount: 4000, level: 1 }],
        totalRecords: 4010,
      };
    }

    it('tells the guard of a clone of one record as at most its tables, each counted no further than the cap on each object', async () => {
      // Discovery counts whole tables, and the guard read them as what a
      // clone of one account writes: "INSERT 4010 Account, Case record(s)",
      // of a run that reads no more than fifty rows of any object.
      const summary = judgedOnSandbox();

      await handler.handle(
        buildMsg('forge:execute', {
          graph: accountAndItsCases(),
          config: createMockConfig({ maxRecordsPerObject: 50 }),
        }),
      );

      expect(summary()).toBe(
        'INSERT at most 60 Account, Case record(s), plus the related records the run adds, on development org tgt-org [module: forge]',
      );
    });

    it('tells the guard of a run of whole tables as the rows it reads of each, no more than the cap', async () => {
      const summary = judgedOnSandbox();

      await handler.handle(
        buildMsg('forge:execute', {
          graph: accountAndItsCases(),
          config: createMockConfig({
            inputMode: 'soql',
            recordId: undefined,
            soqlQuery: 'SELECT Id FROM Account',
            maxRecordsPerObject: 50,
          }),
        }),
      );

      expect(summary()).toBe(
        'INSERT 60 Account, Case record(s), plus the related records the run adds, on development org tgt-org [module: forge]',
      );
    });

    it('tells the guard of a capped starter template as at most the cap on each of its objects', async () => {
      // Nobody counted its objects, and no run reads more of one than the cap.
      const summary = judgedOnSandbox();

      await handler.handle(
        buildMsg('forge:execute', {
          graph: buildSyntheticForgeGraph(['Account', 'Contact', 'Opportunity', 'Case']),
          config: createMockConfig({
            inputMode: 'template',
            recordId: undefined,
            templateId: 'starter-sales',
            maxRecordsPerObject: 25,
          }),
        }),
      );

      expect(summary()).toBe(
        'INSERT at most 100 Account, Contact, Opportunity, Case record(s), plus the related records the run adds, on development org tgt-org [module: forge]',
      );
    });

    it('lets sandbox executions through once the guard has judged them', async () => {
      const guard = wireGuard({ allowed: true, requiresConfirmation: false });
      mockTargetOrgType('Sandbox');

      const msg = buildMsg('forge:execute', {
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      await handler.handle(msg);

      expect(guard.check).toHaveBeenCalledTimes(1);
      expect(guard.check.mock.calls[0][0]).toMatchObject({
        orgId: 'tgt-org',
        orgTier: 'development',
        module: 'forge',
      });
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:execute:error',
      );
      expect(errCalls).toHaveLength(0);
    });
  });

  describe('audit trail', () => {
    const SOURCE_ID = '001Fk00000AbCdEFGH';
    const TARGET_ID = '001Fk00000ZyXwVUTS';

    /** A real store, read back the way the Reports page reads it. */
    function recordingStore(): ConfigStore {
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      deps.configStore = store;
      return store;
    }

    function execute(): Promise<boolean> {
      return handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );
    }

    it('records a finished run once: what it created and lost per object, and where from', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({
          status: 'partial',
          idRemapTable: { [SOURCE_ID]: TARGET_ID },
          idRemapByObject: [
            { objectApiName: 'Account', created: 2, linked: 1 },
            { objectApiName: 'Contact', created: 3, linked: 0 },
          ],
          errors: [
            {
              objectApiName: 'Contact',
              stage: 'insert',
              failedCount: 1,
              attemptedCount: 4,
              samples: [],
            },
            // A pass, not an object; and reference data never meant to be written.
            {
              objectApiName: '__pass2__',
              stage: 'insert',
              failedCount: 2,
              attemptedCount: 2,
              samples: [],
            },
            {
              objectApiName: 'Product2',
              stage: 'scope',
              failedCount: 4,
              attemptedCount: 4,
              samples: [],
              referenceData: true,
            },
          ],
        }),
      );

      await execute();

      const { entries } = new AuditTrailStore(store).list();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: 'forge_execute',
        module: 'forge',
        orgId: 'tgt-org',
        sourceOrgId: 'src-org',
        outcome: 'partial',
        objects: [
          { objectApiName: 'Account', created: 2, updated: 0, deleted: 0, failed: 0 },
          { objectApiName: 'Contact', created: 3, updated: 0, deleted: 0, failed: 1 },
        ],
      });
      expect(entries[0].operationId).toMatch(/^forge-execute-/);
      // The lineage counts the remap table: created and linked rows alike.
      const lineage = new LineageStore(store).get(entries[0].operationId);
      expect(lineage?.nodes.filter((n) => n.type === 'object').map((n) => n.recordCount)).toEqual([
        3, 3,
      ]);
    });

    it('counts the files a run copied per object, as it counts records', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({
          status: 'partial',
          idRemapByObject: [
            { objectApiName: 'Case', created: 1, linked: 0 },
            { objectApiName: 'ContentDocument', created: 2, linked: 0 },
            { objectApiName: 'Attachment', created: 1, linked: 0 },
          ],
          errors: [
            {
              objectApiName: 'ContentDocument',
              stage: 'insert',
              failedCount: 1,
              attemptedCount: 1,
              samples: [],
            },
          ],
        }),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries[0].objects).toEqual([
        { objectApiName: 'Case', created: 1, updated: 0, deleted: 0, failed: 0 },
        { objectApiName: 'ContentDocument', created: 2, updated: 0, deleted: 0, failed: 1 },
        { objectApiName: 'Attachment', created: 1, updated: 0, deleted: 0, failed: 0 },
      ]);
    });

    it('counts apart the records written without a field a validation rule refused, never the field values', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({
          idRemapByObject: [
            { objectApiName: 'Account', created: 1, linked: 0 },
            { objectApiName: 'Contact', created: 3, linked: 0 },
          ],
          writtenWithoutFields: [
            {
              objectApiName: 'Contact',
              rows: 2,
              fields: [
                { field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone', rows: 2 },
                { field: 'Email', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad mail', rows: 1 },
              ],
            },
          ],
        }),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries[0].objects).toEqual([
        { objectApiName: 'Account', created: 1, updated: 0, deleted: 0, failed: 0 },
        {
          objectApiName: 'Contact',
          created: 3,
          updated: 0,
          deleted: 0,
          failed: 0,
          writtenWithoutFields: 2,
        },
      ]);
    });

    it('says whether the run neutralized the contact points, and how many fields and values, never one of them', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({
          idRemapByObject: [{ objectApiName: 'Contact', created: 3, linked: 0 }],
          contactPoints: {
            neutralized: true,
            fields: [
              { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 3 },
              { objectApiName: 'Contact', field: 'MobilePhone', kind: 'phone', values: 2 },
            ],
            values: 5,
          },
        }),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries[0].details).toEqual({
        contactPoints: 'neutralized',
        contactPointFields: 2,
        contactPointValues: 5,
        startedAt: expect.any(String),
      });
    });

    it('says the run kept the contact points as read when it was told to', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({ contactPoints: { neutralized: false, fields: [], values: 0 } }),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries[0].details).toEqual({
        contactPoints: 'kept',
        contactPointFields: 0,
        contactPointValues: 0,
        startedAt: expect.any(String),
      });
    });

    it('counts the records an upsert wrote over as updated, never as created', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({
          idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 0, updated: 2 }],
        }),
      );

      await execute();

      const { entries } = new AuditTrailStore(store).list();
      expect(entries[0].objects).toEqual([
        { objectApiName: 'Account', created: 1, updated: 2, deleted: 0, failed: 0 },
      ]);
      // The lineage counts every row the run carried into the target.
      const lineage = new LineageStore(store).get(entries[0].operationId);
      expect(lineage?.nodes.filter((n) => n.type === 'object').map((n) => n.recordCount)).toEqual([
        3,
      ]);
    });

    it('keeps no record id of the remap table in the trail or the lineage', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockResolvedValue(
        createMockResult({
          idRemapTable: { [SOURCE_ID]: TARGET_ID },
          idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 0 }],
        }),
      );

      await execute();

      const stored = JSON.stringify([store.get('audit:trail'), store.get('lineage:runs')]);
      expect(stored).toContain('Account');
      expect(stored).not.toContain(SOURCE_ID);
      expect(stored).not.toContain(TARGET_ID);
    });

    it('records a run Production Guard refused as stopped, with the refusal', async () => {
      const store = recordingStore();
      deps.infraServices = {
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: false,
            requiresConfirmation: false,
            blockedReason: 'insert is not allowed on production org tgt-org',
            warnings: [],
            impactSummary: '',
          }),
          confirmIfNeeded: vi.fn(),
        },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await execute();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({ outcome: 'stopped', guard: 'refused', objects: [] }),
      ]);
      expect(new LineageStore(store).get()).toBeNull();
    });

    it('records the confirmation a person gave with the run it let through', async () => {
      const store = recordingStore();
      deps.infraServices = {
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: '',
          }),
          confirmIfNeeded: vi.fn().mockResolvedValue(true),
          canAskForConfirmation: true,
          confirmRun: vi.fn().mockResolvedValue('confirmed'),
        },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await execute();

      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({ outcome: 'success', guard: 'confirmed' }),
      ]);
    });

    it('records a run that threw as failed, without counts it cannot know', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockRejectedValue(new Error('session expired'));

      await execute();

      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({ outcome: 'failure', objects: [] }),
      ]);
    });

    it('records what a run that threw had written, per object, and where from', async () => {
      // Stopped by an error after the Accounts and the first Contacts: the
      // entry said "failed" and nothing else, as if the org had not been touched.
      const store = recordingStore();
      const stopped = new Error('INVALID_SESSION_ID: Session expired or invalid');
      keepPartialSummary(stopped, {
        successCount: 5,
        updatedCount: 0,
        linkedCount: 0,
        wouldInsertCount: 0,
        failedCount: 1,
        skippedCount: 0,
        remapCount: 5,
        errors: [
          {
            objectApiName: 'Contact',
            stage: 'insert',
            failedCount: 1,
            attemptedCount: 4,
            samples: [],
          },
        ],
        truncatedObjects: [],
        remapTable: {},
        existingRecords: [],
        existingSourceIds: [],
        updatedSourceIds: [],
        remapByObject: [
          { objectApiName: 'Account', created: 2, linked: 0 },
          { objectApiName: 'Contact', created: 3, linked: 0 },
        ],
        createdByObject: [],
        readByObject: [
          { objectApiName: 'Account', read: 2 },
          { objectApiName: 'Contact', read: 4 },
        ],
        failedReads: [],
      });
      vi.mocked(orchestrator.execute).mockRejectedValue(stopped);

      await execute();

      const { entries } = new AuditTrailStore(store).list();
      expect(entries).toEqual([
        expect.objectContaining({
          outcome: 'failure',
          sourceOrgId: 'src-org',
          objects: [
            { objectApiName: 'Account', created: 2, updated: 0, deleted: 0, failed: 0 },
            { objectApiName: 'Contact', created: 3, updated: 0, deleted: 0, failed: 1 },
          ],
        }),
      ]);
      expect(new LineageStore(store).get(entries[0].operationId)).not.toBeNull();
    });

    /**
     * A cancel the executor stopped the run on, carrying what the run held
     * then: `summary` over a run that had written nothing yet.
     */
    function cancelledWith(summary: Partial<ExecutionSummary> = {}): ForgeAbortedError {
      const cancel = new ForgeAbortedError('Forge execution was aborted by user request.');
      keepPartialSummary(cancel, {
        successCount: 0,
        updatedCount: 0,
        linkedCount: 0,
        wouldInsertCount: 0,
        failedCount: 0,
        skippedCount: 0,
        remapCount: 0,
        errors: [],
        truncatedObjects: [],
        remapTable: {},
        existingRecords: [],
        existingSourceIds: [],
        updatedSourceIds: [],
        remapByObject: [],
        createdByObject: [],
        readByObject: [],
        failedReads: [],
        ...summary,
      });
      return cancel;
    }

    it('records a run a cancel stopped after it wrote as cancelled, with what it wrote', async () => {
      // Recorded as failed, while the history kept it as partial and Seed
      // records a cancel so: the trail read a run the user stopped as one
      // that went wrong.
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockRejectedValue(
        cancelledWith({
          successCount: 2,
          remapCount: 2,
          remapByObject: [{ objectApiName: 'Account', created: 2, linked: 0 }],
          createdByObject: [{ objectApiName: 'Account', sourceIds: [SOURCE_ID] }],
          readByObject: [{ objectApiName: 'Account', read: 2 }],
        }),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          outcome: 'cancelled',
          objects: [{ objectApiName: 'Account', created: 2, updated: 0, deleted: 0, failed: 0 }],
          details: { startedAt: expect.any(String) },
        }),
      ]);
    });

    it('says of a run a cancel stopped the contact points it neutralized before it stopped', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockRejectedValue(
        cancelledWith({
          successCount: 2,
          remapCount: 2,
          remapByObject: [{ objectApiName: 'Contact', created: 2, linked: 0 }],
          readByObject: [{ objectApiName: 'Contact', read: 2 }],
          contactPoints: {
            neutralized: true,
            fields: [{ objectApiName: 'Contact', field: 'Email', kind: 'email', values: 2 }],
            values: 2,
          },
        }),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({
        outcome: 'cancelled',
        details: { contactPoints: 'neutralized', contactPointFields: 1, contactPointValues: 2 },
      });
    });

    it('records a run a cancel stopped before it wrote anything as stopped, under the code that says so', async () => {
      // The account the run met was already in the target: linked to, not written.
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockRejectedValue(
        cancelledWith({
          linkedCount: 1,
          remapCount: 1,
          remapByObject: [{ objectApiName: 'Account', created: 0, linked: 1 }],
          readByObject: [{ objectApiName: 'Account', read: 1 }],
        }),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          objects: [{ objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 0 }],
          details: { code: 'RUN_CANCELLED' },
        }),
      ]);
    });

    it('records a cancel the executor stopped on before it held any tally as stopped', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockRejectedValue(
        new ForgeAbortedError('Forge execution was aborted by user request.'),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          objects: [],
          details: { code: 'RUN_CANCELLED' },
        }),
      ]);
      // The page is told the same code: a cancel, not a run that failed.
      const errors = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((call) => call[0] as BaseMessage & { payload?: { code?: string } })
        .filter((m) => m.type === 'forge:execute:error');
      expect(errors.map((m) => m.payload?.code)).toEqual(['RUN_CANCELLED']);
    });

    it('records a run a cancel stopped after the target refused all it was sent as cancelled, not failed', async () => {
      // Nothing written, and not for want of trying: the user stopped it all
      // the same, and its counts say what the target refused.
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockRejectedValue(
        cancelledWith({
          failedCount: 2,
          errors: [
            {
              objectApiName: 'Account',
              stage: 'insert',
              failedCount: 2,
              attemptedCount: 2,
              samples: [],
            },
          ],
          readByObject: [{ objectApiName: 'Account', read: 2 }],
        }),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          outcome: 'cancelled',
          objects: [{ objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 2 }],
          details: { startedAt: expect.any(String) },
        }),
      ]);
    });

    it('counts, of a run a cancel stopped, the records it had written without a field a validation rule refused', async () => {
      const store = recordingStore();
      vi.mocked(orchestrator.execute).mockRejectedValue(
        cancelledWith({
          successCount: 2,
          remapCount: 2,
          remapByObject: [{ objectApiName: 'Contact', created: 2, linked: 0 }],
          readByObject: [{ objectApiName: 'Contact', read: 2 }],
          writtenWithoutFields: [
            {
              objectApiName: 'Contact',
              rows: 1,
              fields: [
                { field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone', rows: 1 },
              ],
            },
          ],
        }),
      );

      await execute();

      expect(new AuditTrailStore(store).list().entries[0].objects).toEqual([
        {
          objectApiName: 'Contact',
          created: 2,
          updated: 0,
          deleted: 0,
          failed: 0,
          writtenWithoutFields: 1,
        },
      ]);
    });

    describe('the rows a stop kept from the target', () => {
      it('counts, of an object a cancel cut short, the rows it never sent', async () => {
        // The object's line said 250 not sent; the entry said the 200 written
        // alone, and read as a run that had written the object whole.
        const store = recordingStore();
        vi.mocked(orchestrator.execute).mockRejectedValue(
          cancelledWith({
            successCount: 200,
            remapCount: 200,
            remapByObject: [{ objectApiName: 'Account', created: 200, linked: 0 }],
            readByObject: [{ objectApiName: 'Account', read: 450 }],
            notSentByObject: [{ objectApiName: 'Account', notSent: 250 }],
          }),
        );

        await execute();

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'cancelled',
            objects: [
              {
                objectApiName: 'Account',
                created: 200,
                updated: 0,
                deleted: 0,
                failed: 0,
                notSent: 250,
              },
            ],
          }),
        ]);
      });

      it('names an object a cancel stopped before its first call, with what it never sent', async () => {
        // Nothing created and nothing failed: the entry did not name it at all.
        const store = recordingStore();
        vi.mocked(orchestrator.execute).mockRejectedValue(
          cancelledWith({
            readByObject: [{ objectApiName: 'Account', read: 2 }],
            notSentByObject: [{ objectApiName: 'Account', notSent: 2 }],
          }),
        );

        await execute();

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'stopped',
            objects: [
              {
                objectApiName: 'Account',
                created: 0,
                updated: 0,
                deleted: 0,
                failed: 0,
                notSent: 2,
              },
            ],
            details: { code: 'RUN_CANCELLED' },
          }),
        ]);
      });

      it('records what a real run cancelled between two calls of an object kept from the target', async () => {
        // The executor's tallies travel with its error through the
        // orchestrator: the entry says of the object what its line said.
        const store = recordingStore();
        const rows = Array.from({ length: 450 }, (_, i) => ({
          Id: `001${String(i).padStart(12, '0')}`,
          Name: `Account ${String(i)}`,
        }));
        let created = 0;
        const progress: ForgeProgressEvent[] = [];
        const executorDeps: ForgeExecutorDeps = {
          describeFields: async () => [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            { name: 'Name', queryable: true, createable: true, isReference: false },
          ],
          queryRecords: async (org) => (org === 'src-org' ? rows.map((row) => ({ ...row })) : []),
          insertRecords: async (_org, _object, records) => {
            // The cancel comes as the first call is answered.
            await handler.handle(buildMsg('forge:abort'));
            return records.map(() => ({
              id: `001TGT${String(++created).padStart(9, '0')}`,
              success: true,
              errors: [],
            }));
          },
        };
        const real = new ForgeOrchestrator({
          discoveryService: {} as ForgeOrchestratorDeps['discoveryService'],
          executor: new ForgeExecutor(executorDeps),
        });
        real.on('forge:progress', (event) => progress.push(event));
        handler.setForgeOrchestrator(real);
        const [account] = createMockGraph().nodes;

        await handler.handle(
          buildMsg('forge:execute', {
            graph: {
              ...createMockGraph(),
              nodes: [{ ...account, recordCount: 450, batchStrategy: 'rest' }],
            },
            config: createMockConfig(),
          }),
        );

        expect(progress.filter((e) => e.objectName === 'Account').pop()).toMatchObject({
          status: 'stopped',
          message: 'Stopped Account: 200 succeeded, 0 failed, 250 not sent',
        });
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'cancelled',
            objects: [
              {
                objectApiName: 'Account',
                created: 200,
                updated: 0,
                deleted: 0,
                failed: 0,
                notSent: 250,
              },
            ],
          }),
        ]);
      });

      it('counts the emails a failure kept from the target as their line says them', async () => {
        // The run failed before the emails that waited for their task: their
        // line said them not sent, as a cancel's does.
        const store = recordingStore();
        const stopped = new Error('INVALID_SESSION_ID: Session expired or invalid');
        keepPartialSummary(stopped, {
          successCount: 1,
          updatedCount: 0,
          linkedCount: 0,
          wouldInsertCount: 0,
          failedCount: 0,
          skippedCount: 0,
          remapCount: 1,
          errors: [],
          truncatedObjects: [],
          remapTable: {},
          existingRecords: [],
          existingSourceIds: [],
          updatedSourceIds: [],
          remapByObject: [{ objectApiName: 'EmailMessage', created: 1, linked: 0 }],
          notSentByObject: [{ objectApiName: 'EmailMessage', notSent: 2 }],
          createdByObject: [],
          readByObject: [{ objectApiName: 'EmailMessage', read: 3 }],
          failedReads: [],
        });
        vi.mocked(orchestrator.execute).mockRejectedValue(stopped);

        await execute();

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'failure',
            objects: [
              {
                objectApiName: 'EmailMessage',
                created: 1,
                updated: 0,
                deleted: 0,
                failed: 0,
                notSent: 2,
              },
            ],
          }),
        ]);
      });
    });

    describe('the rows a run held back from the target', () => {
      /** A `scope` report on an object: the rows the run held back, or a note when it counts none. */
      const scope = (objectApiName: string, failedCount: number) => ({
        objectApiName,
        stage: 'scope' as const,
        failedCount,
        attemptedCount: 0,
        samples: [],
      });

      /** A field that is no lookup, as a describe answers it. */
      const field = (name: string) => ({
        name,
        queryable: true,
        createable: name !== 'Id',
        isReference: false,
      });

      it('counts as failed, per object, the rows a finished run held back, names an object it skipped whole, and no object for a note', async () => {
        // Every `scope` report was left out: the feed items held back for want
        // of their parent, the opportunities held back for their record type
        // and the price held back for an object left out were in no count, and
        // the run read as one that wrote all it read. A note — a describe that
        // failed, after which the object is still attempted — counts no row
        // and names no object. An object the target takes no insert of, whose
        // records the clone holds, is skipped whole: it counts none, one row
        // having been read to know, and is named, its count unknown.
        const store = recordingStore();
        vi.mocked(orchestrator.execute).mockResolvedValue(
          createMockResult({
            status: 'partial',
            idRemapByObject: [{ objectApiName: 'FeedItem', created: 1, linked: 0 }],
            errors: [
              scope('FeedItem', 2),
              scope('Opportunity', 3),
              scope('PricebookEntry', 1),
              scope('Account', 0),
              { ...scope('Case', 0), skipped: true },
            ],
          }),
        );

        await execute();

        expect(new AuditTrailStore(store).list().entries[0].objects).toEqual([
          { objectApiName: 'FeedItem', created: 1, updated: 0, deleted: 0, failed: 2 },
          { objectApiName: 'Opportunity', created: 0, updated: 0, deleted: 0, failed: 3 },
          { objectApiName: 'PricebookEntry', created: 0, updated: 0, deleted: 0, failed: 1 },
          {
            objectApiName: 'Case',
            created: 0,
            updated: 0,
            deleted: 0,
            failed: 0,
            skipped: 'uncounted',
          },
        ]);
      });

      it('counts the rows held back before a cancel stopped the run', async () => {
        // The cancel came once the project was written: the tasks held back
        // for the team left out were in no count of the entry.
        const store = recordingStore();
        vi.mocked(orchestrator.execute).mockRejectedValue(
          cancelledWith({
            successCount: 1,
            failedCount: 2,
            remapCount: 1,
            remapByObject: [{ objectApiName: 'Project__c', created: 1, linked: 0 }],
            errors: [scope('Task__c', 2)],
            readByObject: [
              { objectApiName: 'Project__c', read: 1 },
              { objectApiName: 'Task__c', read: 2 },
            ],
          }),
        );

        await execute();

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'cancelled',
            objects: [
              { objectApiName: 'Project__c', created: 1, updated: 0, deleted: 0, failed: 0 },
              { objectApiName: 'Task__c', created: 0, updated: 0, deleted: 0, failed: 2 },
            ],
          }),
        ]);
      });

      it('records as failed the rows a real run held back for want of their parent', async () => {
        // The target refused the project, and the notes on it — whose parent
        // can be a record of several objects — were held back one by one:
        // among the run's failures, and in no count of its entry.
        const store = recordingStore();
        const PROJECT = 'a01000000000001';
        const fields: Record<string, Awaited<ReturnType<ForgeExecutorDeps['describeFields']>>> = {
          Project__c: [field('Id'), field('Name')],
          Note__c: [
            field('Id'),
            field('Name'),
            {
              name: 'Parent__c',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Project__c', 'Team__c'],
              nillable: false,
            },
          ],
        };
        const rows: Record<string, Array<Record<string, unknown>>> = {
          Project__c: [{ Id: PROJECT, Name: 'Launch' }],
          Note__c: [
            { Id: 'a04000000000001', Name: 'Kick-off', Parent__c: PROJECT },
            { Id: 'a04000000000002', Name: 'Review', Parent__c: PROJECT },
          ],
        };
        const sent: string[] = [];
        handler.setForgeOrchestrator(
          new ForgeOrchestrator({
            discoveryService: {} as ForgeOrchestratorDeps['discoveryService'],
            executor: new ForgeExecutor({
              describeFields: async (_org, object) => fields[object] ?? [field('Id')],
              queryRecords: async (org, soql) => {
                const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
                return org === 'src-org' ? (rows[object] ?? []).map((row) => ({ ...row })) : [];
              },
              insertRecords: async (_org, object, records) => {
                sent.push(object);
                return records.map(() => ({
                  id: '',
                  success: false,
                  errors: ['INVALID_CROSS_REFERENCE_KEY: invalid cross reference id'],
                }));
              },
            }),
          }),
        );
        const [root] = createMockGraph().nodes;

        await handler.handle(
          buildMsg('forge:execute', {
            graph: {
              ...createMockGraph(),
              nodes: [
                { ...root, objectApiName: 'Project__c', recordCount: 1 },
                { ...root, objectApiName: 'Note__c', recordCount: 2, level: 1 },
              ],
              edges: [
                {
                  sourceObject: 'Project__c',
                  targetObject: 'Note__c',
                  relationshipName: 'Notes__r',
                  type: 'lookup',
                  required: true,
                },
              ],
            },
            config: createMockConfig({ recordId: PROJECT }),
          }),
        );

        expect(sent).toEqual(['Project__c']);
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'failure',
            objects: [
              { objectApiName: 'Project__c', created: 0, updated: 0, deleted: 0, failed: 1 },
              { objectApiName: 'Note__c', created: 0, updated: 0, deleted: 0, failed: 2 },
            ],
          }),
        ]);
      });

      it('names an object skipped for a failed parent, with the rows read of it, or none when it was skipped before its read', async () => {
        // Its report counts no row when the run never read it, as a note does:
        // left out with the notes, the object was not in the entry at all.
        // Named with nothing in any column, it read as an object the run did
        // nothing to, which the page does not list: it is marked uncounted.
        const store = recordingStore();
        vi.mocked(orchestrator.execute).mockResolvedValue(
          createMockResult({
            status: 'failure',
            errors: [
              {
                objectApiName: 'Account',
                stage: 'insert',
                failedCount: 7,
                attemptedCount: 10,
                samples: [],
              },
              { ...scope('Contact', 0), skipped: true },
              { ...scope('Opportunity', 2), skipped: true },
              scope('Case', 0),
            ],
          }),
        );

        await execute();

        expect(new AuditTrailStore(store).list().entries[0].objects).toEqual([
          { objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 7 },
          {
            objectApiName: 'Contact',
            created: 0,
            updated: 0,
            deleted: 0,
            failed: 0,
            skipped: 'uncounted',
          },
          {
            objectApiName: 'Opportunity',
            created: 0,
            updated: 0,
            deleted: 0,
            failed: 2,
            skipped: 'counted',
          },
        ]);
      });

      describe('an object a real run skipped because its parent failed', () => {
        const PROJECT = 'a01000000000001';

        /**
         * A real run whose target refuses every project: the tasks, which
         * cannot be written without theirs, are skipped whole.
         */
        async function runWithProjectsRefused(config: ForgeConfig): Promise<void> {
          const fields: Record<string, Awaited<ReturnType<ForgeExecutorDeps['describeFields']>>> = {
            Project__c: [field('Id'), field('Name')],
            Task__c: [
              field('Id'),
              field('Name'),
              {
                name: 'Project__c',
                queryable: true,
                createable: true,
                isReference: true,
                referenceTo: ['Project__c'],
                nillable: false,
              },
            ],
          };
          const rows: Record<string, Array<Record<string, unknown>>> = {
            Project__c: [{ Id: PROJECT, Name: 'Launch' }],
            Task__c: [
              { Id: 'a03000000000001', Name: 'Plan', Project__c: PROJECT },
              { Id: 'a03000000000002', Name: 'Build', Project__c: PROJECT },
            ],
          };
          handler.setForgeOrchestrator(
            new ForgeOrchestrator({
              discoveryService: {} as ForgeOrchestratorDeps['discoveryService'],
              executor: new ForgeExecutor({
                describeFields: async (_org, object) => fields[object] ?? [field('Id')],
                queryRecords: async (org, soql) => {
                  const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
                  return org === 'src-org' ? (rows[object] ?? []).map((row) => ({ ...row })) : [];
                },
                insertRecords: async (_org, _object, records) =>
                  records.map(() => ({
                    id: '',
                    success: false,
                    errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: refused'],
                  })),
              }),
            }),
          );
          const [root] = createMockGraph().nodes;

          await handler.handle(
            buildMsg('forge:execute', {
              graph: {
                ...createMockGraph(),
                nodes: [
                  { ...root, objectApiName: 'Project__c', recordCount: 1 },
                  { ...root, objectApiName: 'Task__c', recordCount: 2, level: 1 },
                ],
                edges: [
                  {
                    sourceObject: 'Project__c',
                    targetObject: 'Task__c',
                    relationshipName: 'Tasks__r',
                    type: 'lookup',
                    required: true,
                  },
                ],
              },
              config,
            }),
          );
        }

        it('records as failed the rows a record-scoped run had read of it', async () => {
          // Read before any was written, the tasks were in no count: the
          // entry named the project alone.
          const store = recordingStore();

          await runWithProjectsRefused(createMockConfig({ recordId: PROJECT }));

          expect(new AuditTrailStore(store).list().entries).toEqual([
            expect.objectContaining({
              outcome: 'failure',
              objects: [
                { objectApiName: 'Project__c', created: 0, updated: 0, deleted: 0, failed: 1 },
                {
                  objectApiName: 'Task__c',
                  created: 0,
                  updated: 0,
                  deleted: 0,
                  failed: 2,
                  skipped: 'counted',
                },
              ],
            }),
          ]);
        });

        it('records as failed the rows a run of whole tables had read of it, as it reads them all before writing', async () => {
          // A run of whole tables wrote each table as it read it, and skipped
          // the tasks before their read, with no count. It now reads every
          // table first, for its gate to see every row before the first
          // write, and knows how many rows it lost.
          const store = recordingStore();

          await runWithProjectsRefused(
            createMockConfig({
              inputMode: 'soql',
              recordId: undefined,
              soqlQuery: 'SELECT Id FROM Project__c',
            }),
          );

          expect(new AuditTrailStore(store).list().entries).toEqual([
            expect.objectContaining({
              outcome: 'failure',
              objects: [
                { objectApiName: 'Project__c', created: 0, updated: 0, deleted: 0, failed: 1 },
                {
                  objectApiName: 'Task__c',
                  created: 0,
                  updated: 0,
                  deleted: 0,
                  failed: 2,
                  skipped: 'counted',
                },
              ],
            }),
          ]);
        });
      });

      it('names as skipped, its count unknown, an object a real run found the target takes no insert of', async () => {
        // The clone holds a case the target cannot take: its report was read
        // as a note, and the entry named the account alone, as if the run had
        // never met the case. Frozen's entry names such an object too.
        const store = recordingStore();
        const ACCOUNT = '001000000000001';
        const rows: Record<string, Array<Record<string, unknown>>> = {
          Account: [{ Id: ACCOUNT, Name: 'Acme' }],
          Case: [{ Id: '500000000000001', Name: 'Outage' }],
        };
        handler.setForgeOrchestrator(
          new ForgeOrchestrator({
            discoveryService: {} as ForgeOrchestratorDeps['discoveryService'],
            executor: new ForgeExecutor({
              describeFields: async () => [field('Id'), field('Name')],
              queryRecords: async (org, soql) => {
                const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
                return org === 'src-org' ? (rows[object] ?? []).map((row) => ({ ...row })) : [];
              },
              insertRecords: async (_org, _object, records) =>
                records.map((_, i) => ({ id: `001TGT00000000${i}`, success: true, errors: [] })),
              isObjectCreatable: async (_org, object) => object !== 'Case',
            }),
          }),
        );
        const [root] = createMockGraph().nodes;

        await handler.handle(
          buildMsg('forge:execute', {
            graph: {
              ...createMockGraph(),
              nodes: [
                { ...root, objectApiName: 'Account', recordCount: 1 },
                { ...root, objectApiName: 'Case', recordCount: 1, level: 1 },
              ],
              edges: [],
            },
            config: createMockConfig({
              inputMode: 'soql',
              recordId: undefined,
              soqlQuery: 'SELECT Id FROM Account',
            }),
          }),
        );

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            objects: [
              { objectApiName: 'Account', created: 1, updated: 0, deleted: 0, failed: 0 },
              {
                objectApiName: 'Case',
                created: 0,
                updated: 0,
                deleted: 0,
                failed: 0,
                skipped: 'uncounted',
              },
            ],
          }),
        ]);
      });

      it('leaves out the reference data a real run found no match for, counted neither written nor failed', async () => {
        // Matched by name and never written: counted as failed, the hours the
        // target lacks would read as a row lost by a run that succeeded.
        const store = recordingStore();
        handler.setForgeOrchestrator(
          new ForgeOrchestrator({
            discoveryService: {} as ForgeOrchestratorDeps['discoveryService'],
            executor: new ForgeExecutor({
              describeFields: async () => [field('Id'), field('Name')],
              queryRecords: async (org) =>
                org === 'src-org'
                  ? [
                      { Id: '01m000000000001SRC', Name: 'Default' },
                      { Id: '01m000000000002SRC', Name: 'Weekend' },
                    ]
                  : [{ Id: '01m000000000001AAA', Name: 'Default' }],
              insertRecords: async () => [],
            }),
          }),
        );
        const [root] = createMockGraph().nodes;

        await handler.handle(
          buildMsg('forge:execute', {
            graph: {
              ...createMockGraph(),
              nodes: [{ ...root, objectApiName: 'BusinessHours', recordCount: 2 }],
            },
            config: createMockConfig({
              inputMode: 'soql',
              recordId: undefined,
              soqlQuery: 'SELECT Id FROM BusinessHours',
            }),
          }),
        );

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({ outcome: 'success', objects: [] }),
        ]);
      });
    });
  });

  describe('a run that stopped part way, in the history', () => {
    const CREATED_SOURCE = '001000000000001SRC';
    const CREATED_TARGET = '001000000000001AAA';
    const LINKED_SOURCE = '001000000000002SRC';
    const LINKED_TARGET = '001000000000002AAA';

    function historyStore(): ConfigStore {
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      deps.configStore = store;
      return store;
    }

    const kept = (store: ConfigStore): ForgeExecutionResult[] =>
      store.get<ForgeExecutionResult[]>('forge:history') ?? [];

    /**
     * `error`, carrying what the executor held when it threw: an account it
     * linked to the one the target held and, unless `createdOne` is false, an
     * account it created.
     */
    function stoppedWith(error: Error, createdOne = true): Error {
      keepPartialSummary(error, {
        successCount: createdOne ? 1 : 0,
        updatedCount: 0,
        linkedCount: 1,
        wouldInsertCount: 0,
        failedCount: 0,
        skippedCount: 0,
        remapCount: createdOne ? 2 : 1,
        errors: [],
        truncatedObjects: [],
        remapTable: {
          ...(createdOne ? { [CREATED_SOURCE]: CREATED_TARGET } : {}),
          [LINKED_SOURCE]: LINKED_TARGET,
        },
        existingRecords: [{ objectApiName: 'Account', linked: 1, unidentified: 0 }],
        existingSourceIds: [LINKED_SOURCE],
        updatedSourceIds: [],
        remapByObject: [{ objectApiName: 'Account', created: createdOne ? 1 : 0, linked: 1 }],
        createdByObject: createdOne
          ? [{ objectApiName: 'Account', sourceIds: [CREATED_SOURCE] }]
          : [],
        readByObject: [{ objectApiName: 'Account', read: createdOne ? 2 : 1 }],
        failedReads: [],
      });
      return error;
    }

    async function executeThrowing(error: Error): Promise<void> {
      vi.mocked(orchestrator.execute).mockRejectedValue(error);
      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );
    }

    /** The config a history entry keeps: the run's, without its org pair. */
    const KEPT_CONFIG = {
      inputMode: 'record',
      recordId: '001000000000123',
      depth: 'direct',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    };

    it('keeps a run that failed after writing as failed, with what it created and where', async () => {
      const store = historyStore();

      await executeThrowing(
        stoppedWith(new Error('INVALID_SESSION_ID: Session expired or invalid')),
      );

      expect(kept(store)).toEqual([
        expect.objectContaining({
          status: 'failure',
          targetOrgId: 'tgt-org',
          config: KEPT_CONFIG,
          createdCount: 1,
          linkedExistingCount: 1,
          idRemapTable: { [CREATED_SOURCE]: CREATED_TARGET, [LINKED_SOURCE]: LINKED_TARGET },
          idRemapExisting: [LINKED_SOURCE],
          idRemapCreated: [{ objectApiName: 'Account', sourceIds: [CREATED_SOURCE] }],
        }),
      ]);
      expect(kept(store)[0]).not.toHaveProperty('cancelled');
    });

    it('keeps a run a cancel stopped after writing as cancelled, never as a success', async () => {
      const store = historyStore();

      await executeThrowing(
        stoppedWith(new ForgeAbortedError('Forge execution was aborted by user request.')),
      );

      expect(kept(store)).toEqual([
        expect.objectContaining({
          status: 'partial',
          cancelled: true,
          targetOrgId: 'tgt-org',
          idRemapCreated: [{ objectApiName: 'Account', sourceIds: [CREATED_SOURCE] }],
        }),
      ]);
    });

    it('keeps nothing of a run that stopped before it created a record', async () => {
      const store = historyStore();

      await executeThrowing(stoppedWith(new Error('INVALID_SESSION_ID'), false));
      await executeThrowing(new Error('source org unreachable'));

      expect(kept(store)).toEqual([]);
    });

    /** The `forge:execute:error` payloads posted so far. */
    function errorsPosted(): Array<Record<string, unknown>> {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((call) => call[0] as BaseMessage & { payload: Record<string, unknown> })
        .filter((m) => m.type === 'forge:execute:error')
        .map((m) => m.payload);
    }

    it('tells the screen what a run that failed after writing had created, as the history keeps it', async () => {
      // The error said only what went wrong: the screen could not say that the
      // run had left records in the target, nor show them.
      const store = historyStore();

      await executeThrowing(
        stoppedWith(new Error('INVALID_SESSION_ID: Session expired or invalid')),
      );

      const [error] = errorsPosted();
      expect(error).toMatchObject({
        message: 'INVALID_SESSION_ID: Session expired or invalid',
        code: 'EXECUTE_ERROR',
      });
      // The entry, what it ran with included, as a finished run is answered:
      // the same run, under the same id, that Retry names.
      expect(error.result).toEqual(kept(store)[0]);
      expect(error.result).toHaveProperty('config');
      expect(error.result).toMatchObject({
        status: 'failure',
        createdCount: 1,
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: [CREATED_SOURCE] }],
      });
    });

    it('tells the screen that a run a cancel stopped after writing was cancelled', async () => {
      historyStore();

      await executeThrowing(
        stoppedWith(new ForgeAbortedError('Forge execution was aborted by user request.')),
      );

      expect(errorsPosted()[0].result).toMatchObject({ status: 'partial', cancelled: true });
    });

    it('sends a run a cancel stopped after writing under the cancel’s code, with what it wrote', async () => {
      // Sent as EXECUTE_ERROR, the page said the abort's English words as the
      // error the run stopped on; its removal is offered from what it wrote.
      const store = historyStore();

      await executeThrowing(
        stoppedWith(new ForgeAbortedError('Forge execution was aborted by user request.')),
      );

      const [error] = errorsPosted();
      expect(error.code).toBe('RUN_CANCELLED');
      expect(error.result).toMatchObject({
        forgeId: kept(store)[0].forgeId,
        cancelled: true,
        createdCount: 1,
      });
      // The trail still records it as cancelled, under no code of a stop before writing.
      expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({ outcome: 'cancelled' });
      expect(new AuditTrailStore(store).list().entries[0].details ?? {}).not.toHaveProperty('code');
    });

    it('still sends a run that failed after writing as a failure', async () => {
      historyStore();

      await executeThrowing(stoppedWith(new Error('UNABLE_TO_LOCK_ROW: unable to obtain lock')));

      expect(errorsPosted()[0].code).toBe('EXECUTE_ERROR');
    });

    it('counts the calls a stopped run made up to its stop, the record types read before it among them', async () => {
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: QUIET_TARGET });
      const store = historyStore();
      // Each org answers the record types in one query.
      mockGetConn.mockImplementation(
        async () =>
          ({
            query: vi.fn().mockResolvedValue({ records: [], done: true, totalSize: 0 }),
            queryMore: vi.fn(),
          }) as never,
      );
      const stopped = stoppedWith(
        new ForgeAbortedError('Forge execution was aborted by user request.'),
      );
      const summary = partialSummaryOf(stopped);
      if (!summary) throw new Error('the error carries no summary');
      keepPartialSummary(stopped, { ...summary, apiCalls: 9 });

      try {
        await executeThrowing(stopped);
      } finally {
        mockGetConn.mockReset();
      }

      expect(errorsPosted()[0].result).toMatchObject({ apiCalls: 11 });
      expect(kept(store)[0]).toMatchObject({ apiCalls: 11 });
    });

    it('says nothing of records for a run that created none', async () => {
      historyStore();

      await executeThrowing(stoppedWith(new Error('INVALID_SESSION_ID'), false));
      await executeThrowing(new Error('source org unreachable'));

      const errors = errorsPosted();
      expect(errors).toHaveLength(2);
      expect(errors.map((error) => 'result' in error)).toEqual([false, false]);
    });

    it('records a finished run as it always has', async () => {
      const store = historyStore();
      const result = createMockResult({
        idRemapByObject: [{ objectApiName: 'Account', created: 5, linked: 0 }],
      });
      vi.mocked(orchestrator.execute).mockResolvedValue(result);

      await handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );

      expect(kept(store)).toEqual([
        {
          ...result,
          config: KEPT_CONFIG,
          targetOrgId: 'tgt-org',
          sourceOrgId: 'src-org',
          // What it was asked beside its config, for a retry from here: nothing.
          choices: {},
        },
      ]);
    });
  });

  it.each(['forge:pause', 'forge:resume'])('answers %s when no run is under way', async (type) => {
    expect(await handler.handle(buildMsg(type))).toBe(true);

    expect(orchestrator.pause).not.toHaveBeenCalled();
    expect(orchestrator.resume).not.toHaveBeenCalled();
    expect(deps.broker.postToWebview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: `${type}:response`,
        payload: expect.objectContaining({ success: false, paused: false }),
      }),
    );
  });

  describe('forge:abort', () => {
    it('calls abort on the active AbortController', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      const abortSpy = vi.spyOn(AbortController.prototype, 'abort');

      let resolveExecute: ((value: ForgeExecutionResult) => void) | undefined;
      vi.mocked(orchestrator.execute).mockImplementation(
        () =>
          new Promise<ForgeExecutionResult>((resolve) => {
            resolveExecute = resolve;
          }),
      );

      const execMsg = buildMsg('forge:execute', { graph, config });
      const executePromise = handler.handle(execMsg);
      // The run reads both orgs' record types before it starts.
      await vi.waitFor(() => expect(resolveExecute).toBeDefined());

      await handler.handle(buildMsg('forge:abort'));
      expect(abortSpy).toHaveBeenCalled();

      resolveExecute!(createMockResult());
      await executePromise;

      abortSpy.mockRestore();
    });

    it('never starts a run aborted while record types are still being read', async () => {
      let releaseLookup: () => void = () => {};
      mockGetConn.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            releaseLookup = () => reject(new Error('lookup released'));
          }),
      );

      const executePromise = handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );
      await vi.waitFor(() => expect(mockGetConn).toHaveBeenCalled());
      await handler.handle(buildMsg('forge:abort'));
      releaseLookup();
      await executePromise;

      expect(orchestrator.execute).not.toHaveBeenCalled();
      const errors = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((call) => call[0] as BaseMessage & { payload?: { message?: string } })
        .filter((m) => m.type === 'forge:execute:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload?.message).toContain('aborted before it started');
    });

    it('records a run aborted while record types are read as stopped before it wrote, not as failed', async () => {
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: QUIET_TARGET });
      mockGetConn.mockImplementation(() => new Promise(() => {}));

      const executePromise = handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );
      await vi.waitFor(() => expect(mockGetConn).toHaveBeenCalled());
      await handler.handle(buildMsg('forge:abort'));
      await executePromise;

      expect(orchestrator.execute).not.toHaveBeenCalled();
      const [started] = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: { operationId?: string } })
        .filter((m) => m.type === 'operation:started');
      const trail = vi
        .mocked(deps.configStore.set)
        .mock.calls.filter(([key]) => key === 'audit:trail');
      // Stopped as a run aborted while Production Guard waited is, with the
      // same reason, under the id its operation messages carried.
      expect(trail.at(-1)?.[1]).toEqual([
        expect.objectContaining({
          action: 'forge_execute',
          operationId: started.payload.operationId,
          outcome: 'stopped',
          objects: [],
          details: { code: 'ABORTED_BEFORE_START' },
        }),
      ]);
    });

    it('refuses the run as soon as Abort is pressed during a record type lookup that hangs', async () => {
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: QUIET_TARGET });
      mockGetConn.mockImplementation(() => new Promise(() => {}));

      const executePromise = handler.handle(
        buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
      );
      await vi.waitFor(() => expect(mockGetConn).toHaveBeenCalled());
      await handler.handle(buildMsg('forge:abort'));
      // The lookup is never released: the handler must settle on the Abort alone.
      await executePromise;

      expect(orchestrator.execute).not.toHaveBeenCalled();
      const errors = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          (call) => call[0] as BaseMessage & { payload?: { message?: string; code?: string } },
        )
        .filter((m) => m.type === 'forge:execute:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload?.message).toContain('aborted before it started');
      // Under the code the trail records it with, not as a run that failed.
      expect(errors[0].payload?.code).toBe('ABORTED_BEFORE_START');
    });

    describe('sent while Production Guard waits on a person', () => {
      /** Settles the confirmation the guard put to the user. */
      let answer: (confirmed: boolean) => void = () => {};

      beforeEach(() => {
        answer = () => {};
        // A lookup of the record types that never answers is the case above's
        // alone: a run let through here reads them.
        mockGetConn.mockReset();
        deps.infraServices = {
          productionGuard: {
            check: vi.fn().mockReturnValue({
              allowed: true,
              requiresConfirmation: true,
              warnings: [],
              impactSummary:
                'INSERT 10 Account record(s) on production org tgt-org [module: forge]',
            }),
            confirmIfNeeded: vi.fn(
              () =>
                new Promise<boolean>((resolve) => {
                  answer = resolve;
                }),
            ),
            canAskForConfirmation: true,
            confirmRun: vi.fn().mockResolvedValue('confirmed'),
          },
        } as unknown as NonNullable<HandlerDeps['infraServices']>;
      });

      /** What the page was told, of the messages it reads a run's end from. */
      function told(): Array<BaseMessage & { payload: Record<string, unknown> }> {
        return vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
          .filter(
            (m) =>
              m.type === 'forge:execute:response' ||
              m.type === 'forge:execute:error' ||
              m.type === 'operation:started',
          );
      }

      it('never starts the run the person then confirms, and tells the page nothing was written', async () => {
        // The run's controller was set only once the guard had answered: the
        // Abort found nothing to stop, the confirmation let the run through,
        // and the screen read STOPPING... while it wrote.
        const msg = buildMsg('forge:execute', {
          graph: createMockGraph(),
          config: createMockConfig(),
        });
        const run = handler.handle(msg);
        await vi.waitFor(() =>
          expect(deps.infraServices?.productionGuard?.confirmIfNeeded).toHaveBeenCalledTimes(1),
        );

        await handler.handle(buildMsg('forge:abort'));
        answer(true);
        await run;

        expect(orchestrator.execute).not.toHaveBeenCalled();
        const [error, ...more] = told();
        expect(more).toEqual([]);
        expect(error).toMatchObject({
          type: 'forge:execute:error',
          correlationId: msg.id,
          payload: {
            message: 'Forge execution was aborted before it started. Nothing was written.',
            // The trail's code, which the page says in the user's language.
            code: 'ABORTED_BEFORE_START',
            retryable: true,
          },
        });
        expect(error.payload).not.toHaveProperty('result');
        // Stopped before it wrote, by the user and not by the guard, whose
        // decision is kept beside why.
        const trail = vi
          .mocked(deps.configStore.set)
          .mock.calls.filter(([key]) => key === 'audit:trail');
        expect(trail.at(-1)?.[1]).toEqual([
          expect.objectContaining({
            action: 'forge_execute',
            operationId: msg.id,
            outcome: 'stopped',
            guard: 'confirmed',
            details: { code: 'ABORTED_BEFORE_START' },
          }),
        ]);
      });

      it('starts the next run as usual: the Abort was for the run it was sent to', async () => {
        const run = handler.handle(
          buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
        );
        await vi.waitFor(() =>
          expect(deps.infraServices?.productionGuard?.confirmIfNeeded).toHaveBeenCalledTimes(1),
        );
        await handler.handle(buildMsg('forge:abort'));
        answer(true);
        await run;

        const next = handler.handle(
          buildMsg('forge:execute', { graph: createMockGraph(), config: createMockConfig() }),
        );
        await vi.waitFor(() =>
          expect(deps.infraServices?.productionGuard?.confirmIfNeeded).toHaveBeenCalledTimes(2),
        );
        answer(true);
        await next;

        expect(orchestrator.execute).toHaveBeenCalledTimes(1);
        expect(told().map((m) => m.type)).toEqual([
          'forge:execute:error',
          'operation:started',
          'forge:execute:response',
        ]);
      });
    });

    it('aborts discovery when forge:abort is called during discover', async () => {
      const config = createMockConfig();
      const abortSpy = vi.spyOn(AbortController.prototype, 'abort');

      let resolveDiscover: ((value: ForgeGraph) => void) | undefined;
      vi.mocked(orchestrator.discover).mockImplementation(
        () =>
          new Promise<ForgeGraph>((resolve) => {
            resolveDiscover = resolve;
          }),
      );

      const discoverMsg = buildMsg('forge:discover', { config });
      const discoverPromise = handler.handle(discoverMsg);

      await handler.handle(buildMsg('forge:abort'));
      expect(abortSpy).toHaveBeenCalled();

      resolveDiscover!(createMockGraph());
      await discoverPromise;

      abortSpy.mockRestore();
    });

    it('tells the executor nothing when nothing is under way', async () => {
      // The executor is shared: told to abort with no run of its own, it
      // stopped whatever had it next, a run of another panel among them.
      const msg = buildMsg('forge:abort');
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      expect(orchestrator.abort).not.toHaveBeenCalled();
    });

    it('returns true even when no active execution', async () => {
      const msg = buildMsg('forge:abort');
      const handled = await handler.handle(msg);
      expect(handled).toBe(true);
    });
  });

  describe('forge:templates:list', () => {
    it('returns empty templates from ConfigStore initially', async () => {
      vi.mocked(deps.configStore.get).mockReturnValue(undefined);

      const msg = buildMsg('forge:templates:list');
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      expect(deps.configStore.get).toHaveBeenCalledWith('forge:templates');

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:templates:list:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        correlationId?: string;
        payload: { templates: ForgeTemplate[] };
      };
      expect(response.correlationId).toBe(msg.id);
      expect(response.payload.templates).toEqual([]);
    });

    it('returns templates loaded from ConfigStore', async () => {
      const templates = [createMockTemplate()];
      vi.mocked(deps.configStore.get).mockReturnValue(templates);

      const msg = buildMsg('forge:templates:list');
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:templates:list:response',
      );
      const response = responseCalls[0][0] as BaseMessage & {
        payload: { templates: ForgeTemplate[] };
      };
      expect(response.payload.templates).toEqual(templates);
    });
  });

  describe('forge:templates:save', () => {
    it('persists template to ConfigStore with correlationId response', async () => {
      vi.mocked(deps.configStore.get).mockReturnValue([]);
      const template = createMockTemplate();

      const msg = buildMsg('forge:templates:save', { template });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      expect(deps.configStore.set).toHaveBeenCalledWith('forge:templates', [template], 'forge');

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:templates:save:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        correlationId?: string;
        payload: { success: boolean };
      };
      expect(response.correlationId).toBe(msg.id);
      expect(response.payload.success).toBe(true);
    });

    it('replaces template with same id', async () => {
      const template1 = createMockTemplate({ id: 'tpl-1', name: 'V1' });
      vi.mocked(deps.configStore.get).mockReturnValue([template1]);

      const template2 = createMockTemplate({ id: 'tpl-1', name: 'V2' });
      const msg = buildMsg('forge:templates:save', { template: template2 });
      await handler.handle(msg);

      expect(deps.configStore.set).toHaveBeenCalledWith('forge:templates', [template2], 'forge');
    });
  });

  describe('forge:templates:delete', () => {
    it('removes a template by id and persists to ConfigStore', async () => {
      const template = createMockTemplate({ id: 'tpl-del' });
      vi.mocked(deps.configStore.get).mockReturnValue([template]);

      const msg = buildMsg('forge:templates:delete', { templateId: 'tpl-del' });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      expect(deps.configStore.set).toHaveBeenCalledWith('forge:templates', [], 'forge');

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:templates:delete:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        correlationId?: string;
        payload: { success: boolean };
      };
      expect(response.correlationId).toBe(msg.id);
      expect(response.payload.success).toBe(true);
    });
  });

  describe('forge:history:list', () => {
    it('returns empty history from ConfigStore initially', async () => {
      vi.mocked(deps.configStore.get).mockReturnValue(undefined);

      const msg = buildMsg('forge:history:list');
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      expect(deps.configStore.get).toHaveBeenCalledWith('forge:history');

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:history:list:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        correlationId?: string;
        payload: { history: ForgeExecutionResult[] };
      };
      expect(response.correlationId).toBe(msg.id);
      expect(response.payload.history).toEqual([]);
    });

    it('returns history loaded from ConfigStore', async () => {
      const history = [createMockResult()];
      vi.mocked(deps.configStore.get).mockReturnValue(history);

      const msg = buildMsg('forge:history:list');
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:history:list:response',
      );
      const response = responseCalls[0][0] as BaseMessage & {
        payload: { history: ForgeExecutionResult[] };
      };
      expect(response.payload.history).toEqual(history);
    });
  });

  describe('forge:classification:request', () => {
    it("answers how the source org classifies the run's fields, with what the read sent and was refused", async () => {
      handler.setForgeOrchestrator(orchestrator);
      const msg = buildMsg('forge:classification:request', {
        sourceOrgId: 'org-source',
        objects: ['Contact', 'Lead'],
      });

      expect(await handler.handle(msg)).toBe(true);

      expect(orchestrator.readClassification).toHaveBeenCalledWith(
        'org-source',
        ['Contact', 'Lead'],
        expect.anything(),
      );
      const reply = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((c) => c[0] as BaseMessage & { payload?: unknown; correlationId?: string })
        .find((m) => m.type === 'forge:classification:response');
      expect(reply?.correlationId).toBe(msg.id);
      expect(reply?.payload).toMatchObject({
        requests: 2,
        refused: [{ objectApiName: 'Lead' }],
        objects: [{ objectApiName: 'Contact' }],
      });
    });

    it('refuses an object name that is not one, before reading anything', async () => {
      handler.setForgeOrchestrator(orchestrator);
      await handler.handle(
        buildMsg('forge:classification:request', {
          sourceOrgId: 'org-source',
          objects: ["Contact' OR Name != '"],
        }),
      );
      expect(orchestrator.readClassification).not.toHaveBeenCalled();
      const types = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((c) => (c[0] as BaseMessage).type);
      expect(types).toContain('forge:classification:error');
    });
  });

  describe('forge:texts-like-names:request', () => {
    /** What the handler posted of a type. */
    const posted = (type: string) =>
      vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((c) => c[0] as BaseMessage & { payload?: unknown; correlationId?: string })
        .find((m) => m.type === type);

    it("answers which texts of the run's objects read as names, by a count", async () => {
      handler.setForgeOrchestrator(orchestrator);
      const msg = buildMsg('forge:texts-like-names:request', {
        sourceOrgId: 'org-source',
        objects: ['Case'],
      });
      expect(await handler.handle(msg)).toBe(true);
      expect(orchestrator.readTextsLikeNames).toHaveBeenCalledWith(
        'org-source',
        ['Case'],
        expect.anything(),
      );
      const reply = posted('forge:texts-like-names:response');
      expect(reply?.correlationId).toBe(msg.id);
      expect(reply?.payload).toMatchObject({
        rowsMost: 200,
        objects: [{ objectApiName: 'Case', rows: 40 }],
      });
    });

    it('says it could not be read, and refuses an object name that is not one', async () => {
      handler.setForgeOrchestrator(orchestrator);
      vi.mocked(orchestrator.readTextsLikeNames).mockResolvedValueOnce(undefined);
      const ask = (objects: string[]) =>
        handler.handle(
          buildMsg('forge:texts-like-names:request', { sourceOrgId: 'org-source', objects }),
        );
      await ask(['Case']);
      expect(posted('forge:texts-like-names:error')?.payload).toMatchObject({
        code: 'TEXTS_LIKE_NAMES_ERROR',
        retryable: true,
      });
      await ask(["Case' OR Name != '"]);
      expect(orchestrator.readTextsLikeNames).toHaveBeenCalledTimes(1);
    });
  });

  describe('forge:plan:request', () => {
    it('sends error when planGenerator not configured', async () => {
      const msg = buildMsg('forge:plan:request', {
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:plan:error',
      );
      expect(errCalls.length).toBeGreaterThanOrEqual(1);
    });

    it('calls planGenerator.generate and posts response with correlationId', async () => {
      const mockPlan: ForgePlan = {
        waves: [
          {
            order: 0,
            objectApiNames: ['Account'],
            totalRecords: 10,
            estimatedDurationSeconds: 0.5,
            estimatedApiCalls: 1,
          },
        ],
        totalRecords: 10,
        totalApiCalls: 1,
        estimatedDurationSeconds: 0.5,
        cycleResolutions: [],
      };
      const planGenerator = {
        generate: vi.fn().mockReturnValue(mockPlan),
      } as unknown as ForgePlanGenerator;
      handler.setForgeOrchestrator(orchestrator, { planGenerator });

      const graph = createMockGraph();
      const msg = buildMsg('forge:plan:request', {
        graph,
        config: createMockConfig(),
      });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      // With the orders the run sets beside the graph's lookups: see `ordersOfTheRun`.
      expect(planGenerator.generate).toHaveBeenCalledWith(graph, expect.any(Array));

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:plan:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        correlationId?: string;
      };
      expect(response.correlationId).toBe(msg.id);
    });

    it('emits operation:started then operation:completed on success', async () => {
      const mockPlan: ForgePlan = {
        waves: [
          {
            order: 0,
            objectApiNames: ['Account'],
            totalRecords: 10,
            estimatedDurationSeconds: 0.5,
            estimatedApiCalls: 1,
          },
        ],
        totalRecords: 10,
        totalApiCalls: 1,
        estimatedDurationSeconds: 0.5,
        cycleResolutions: [],
      };
      const planGenerator = {
        generate: vi.fn().mockReturnValue(mockPlan),
      } as unknown as ForgePlanGenerator;
      handler.setForgeOrchestrator(orchestrator, { planGenerator });

      const msg = buildMsg('forge:plan:request', {
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const startedCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'operation:started',
      );
      const completedCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'operation:completed',
      );
      expect(startedCalls).toHaveLength(1);
      expect(completedCalls).toHaveLength(1);
      const startedPayload = (
        startedCalls[0][0] as BaseMessage & {
          payload: { operationId: string; description: string };
        }
      ).payload;
      expect(startedPayload.operationId).toMatch(/^forge-plan-/);
      expect(startedPayload.description).toBe('Generating execution plan');
    });

    describe('a graph whose nodes know none of their fields', () => {
      const plan: ForgePlan = {
        waves: [],
        totalRecords: 0,
        totalApiCalls: 0,
        estimatedDurationSeconds: 0,
        cycleResolutions: [],
      };
      /** A starter template's graph: built without discovery, no field known. */
      const starter = (): ForgeGraph => ({
        ...createMockGraph(),
        nodes: createMockGraph().nodes.map((n) => ({ ...n, fieldCount: 0 })),
      });

      /** The plan response the handler posted. */
      function planResponse(): ForgePlanResponse['payload'] {
        const call = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.find((c) => (c[0] as BaseMessage).type === 'forge:plan:response');
        return (call?.[0] as ForgePlanResponse).payload;
      }

      beforeEach(() => {
        const planGenerator = { generate: vi.fn().mockReturnValue(plan) };
        handler.setForgeOrchestrator(orchestrator, {
          planGenerator: planGenerator as unknown as ForgePlanGenerator,
        });
      });

      it('sends back the graph with the personal fields read from the source org', async () => {
        const graph = starter();
        const described: ForgeGraph = {
          ...graph,
          nodes: graph.nodes.map((n) => ({
            ...n,
            piiFields: ['Email'],
            anonymizeFields: ['Email'],
          })),
        };
        vi.mocked(orchestrator.readPersonalFields).mockResolvedValue(described);

        await handler.handle(
          buildMsg('forge:plan:request', {
            graph,
            config: createMockConfig({ anonymizePII: true }),
          }),
        );

        expect(orchestrator.readPersonalFields).toHaveBeenCalledWith(
          graph,
          expect.objectContaining({ sourceOrgId: 'src-org', anonymizePII: true }),
          expect.any(AbortSignal),
          expect.any(Function),
        );
        expect(planResponse()).toEqual({ plan, graph: described });
      });

      it('names the objects whose personal fields the source org did not give', async () => {
        vi.mocked(orchestrator.readPersonalFields).mockImplementation(
          async (graph, _config, _signal, notRead) => {
            notRead?.('Account');
            return graph;
          },
        );

        await handler.handle(
          buildMsg('forge:plan:request', { graph: starter(), config: createMockConfig() }),
        );

        expect(planResponse()).toEqual({ plan, personalFieldsNotRead: ['Account'] });
      });

      it('sends no graph back when the read found nothing to add', async () => {
        await handler.handle(
          buildMsg('forge:plan:request', { graph: starter(), config: createMockConfig() }),
        );

        expect(planResponse()).toEqual({ plan });
      });

      it('plans all the same when the read fails, sends no graph back and names what it did not read', async () => {
        vi.mocked(orchestrator.readPersonalFields).mockRejectedValue(
          new Error('INVALID_SESSION_ID'),
        );

        await handler.handle(
          buildMsg('forge:plan:request', { graph: starter(), config: createMockConfig() }),
        );

        // Every object of the graph: read as "none found", Review said there was none.
        expect(planResponse()).toEqual({
          plan,
          personalFieldsNotRead: starter().nodes.map((n) => n.objectApiName),
        });
        const errors = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.filter((c) => (c[0] as BaseMessage).type === 'forge:plan:error');
        expect(errors).toHaveLength(0);
      });
    });

    it('emits forge:plan:error only (no duplicate operation:failed) when planGenerator throws', async () => {
      const planGenerator = {
        generate: vi.fn().mockImplementation(() => {
          throw new Error('generation failed');
        }),
      } as unknown as ForgePlanGenerator;
      handler.setForgeOrchestrator(orchestrator, { planGenerator });

      const msg = buildMsg('forge:plan:request', {
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      // B8: single error channel — every operation:failed also triggers an
      // error resolution, so emitting both caused a parasitic duplicate per
      // forge failure.
      const failedCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'operation:failed',
      );
      expect(failedCalls).toHaveLength(0);

      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:plan:error',
      );
      expect(errCalls).toHaveLength(1);
      const errPayload = (
        errCalls[0][0] as BaseMessage & {
          payload: { message: string; code: string; retryable: boolean };
        }
      ).payload;
      expect(errPayload.code).toBe('PLAN_ERROR');
      expect(errPayload.retryable).toBe(false);
      expect(endOfTheOperation()).toEqual([{ status: 'failure' }]);
    });
  });

  describe('forge:compliance:request', () => {
    it('sends error when complianceService not configured', async () => {
      const msg = buildMsg('forge:compliance:request', {
        framework: 'gdpr',
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:compliance:error',
      );
      expect(errCalls.length).toBeGreaterThanOrEqual(1);
    });

    it('calls complianceService.generate and posts response with correlationId', async () => {
      const mockReport = { id: 'r-1', framework: 'gdpr' };
      const complianceService = {
        generate: vi.fn().mockReturnValue(mockReport),
      } as unknown as ForgeComplianceService;
      handler.setForgeOrchestrator(orchestrator, { complianceService });

      const graph = createMockGraph();
      const config = createMockConfig();
      const msg = buildMsg('forge:compliance:request', {
        framework: 'gdpr',
        graph,
        config,
      });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      expect(complianceService.generate).toHaveBeenCalledWith('gdpr', graph, config, undefined);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:compliance:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        correlationId?: string;
      };
      expect(response.correlationId).toBe(msg.id);
    });

    it('hands the report the run’s anonymize toggle and the methods Review holds', async () => {
      // It was handed the two orgs and nothing else, and reported on a run
      // that anonymized every personal field, whatever the run would do.
      const complianceService = {
        generate: vi.fn().mockReturnValue({ id: 'r-1', framework: 'gdpr' }),
      } as unknown as ForgeComplianceService;
      handler.setForgeOrchestrator(orchestrator, { complianceService });

      const graph = createMockGraph();
      await handler.handle(
        buildMsg('forge:compliance:request', {
          framework: 'gdpr',
          graph,
          config: createMockConfig({ anonymizePII: true }),
          anonymizationRules: { email: 'hash', phone: 'nullify' },
        }),
      );

      expect(complianceService.generate).toHaveBeenCalledWith(
        'gdpr',
        graph,
        expect.objectContaining({
          sourceOrgId: 'src-org',
          targetOrgId: 'tgt-org',
          anonymizePII: true,
        }),
        { email: 'hash', phone: 'nullify' },
      );
    });

    it('refuses a request naming a method no anonymizer has', async () => {
      const complianceService = { generate: vi.fn() } as unknown as ForgeComplianceService;
      handler.setForgeOrchestrator(orchestrator, { complianceService });

      await handler.handle(
        buildMsg('forge:compliance:request', {
          framework: 'gdpr',
          graph: createMockGraph(),
          config: createMockConfig({ anonymizePII: true }),
          anonymizationRules: { email: 'scramble' },
        }),
      );

      expect(complianceService.generate).not.toHaveBeenCalled();
      const types = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => (m as BaseMessage).type);
      expect(types).toContain('forge:compliance:error');
    });

    it('shows one error and ends the operation as failed when the report cannot be made', async () => {
      const complianceService = {
        generate: vi.fn().mockImplementation(() => {
          throw new Error('report failed');
        }),
      } as unknown as ForgeComplianceService;
      handler.setForgeOrchestrator(orchestrator, { complianceService });

      await handler.handle(
        buildMsg('forge:compliance:request', {
          framework: 'gdpr',
          graph: createMockGraph(),
          config: createMockConfig(),
        }),
      );

      const types = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => (m as BaseMessage).type);
      expect(types.filter((t) => t === 'forge:compliance:error')).toHaveLength(1);
      expect(types.filter((t) => t === 'operation:failed')).toHaveLength(0);
      expect(endOfTheOperation()).toEqual([{ status: 'failure' }]);
    });

    it('emits operation lifecycle events on success', async () => {
      const mockReport = { id: 'r-1', framework: 'gdpr' };
      const complianceService = {
        generate: vi.fn().mockReturnValue(mockReport),
      } as unknown as ForgeComplianceService;
      handler.setForgeOrchestrator(orchestrator, { complianceService });

      const msg = buildMsg('forge:compliance:request', {
        framework: 'gdpr',
        graph: createMockGraph(),
        config: createMockConfig(),
      });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const startedCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'operation:started',
      );
      const completedCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'operation:completed',
      );
      expect(startedCalls).toHaveLength(1);
      expect(completedCalls).toHaveLength(1);
      const startedPayload = (
        startedCalls[0][0] as BaseMessage & {
          payload: { operationId: string; description: string };
        }
      ).payload;
      expect(startedPayload.operationId).toMatch(/^forge-compliance-/);
      expect(startedPayload.description).toBe('Generating compliance report');
    });
  });

  describe('forge:metadata-diff:request', () => {
    it('sends error when metadataDiff not configured', async () => {
      const msg = buildMsg('forge:metadata-diff:request', {
        sourceOrgId: 'src',
        targetOrgId: 'tgt',
        objectApiNames: ['Account'],
      });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:metadata-diff:error',
      );
      expect(errCalls.length).toBeGreaterThanOrEqual(1);
    });

    it('calls metadataDiff.compare and posts response with correlationId', async () => {
      const mockDiffs = [
        {
          objectApiName: 'Account',
          fieldApiName: 'Custom__c',
          issue: 'missing',
          severity: 'error',
          details: 'Missing field',
        },
      ];
      const metadataDiff = {
        compare: vi.fn().mockResolvedValue(mockDiffs),
      } as unknown as ForgeMetadataDiff;
      handler.setForgeOrchestrator(orchestrator, { metadataDiff });

      const msg = buildMsg('forge:metadata-diff:request', {
        sourceOrgId: 'src',
        targetOrgId: 'tgt',
        objectApiNames: ['Account'],
      });
      const handled = await handler.handle(msg);

      expect(handled).toBe(true);
      expect(metadataDiff.compare).toHaveBeenCalledWith('src', 'tgt', ['Account'], {
        definitions: expect.objectContaining({ tooling: expect.any(Function) }),
        sent: expect.any(Function),
        signal: expect.any(AbortSignal),
      });

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:metadata-diff:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        correlationId?: string;
      };
      expect(response.correlationId).toBe(msg.id);
    });

    it('reads with the comparison how the source is read, and gives it the target’s FieldDefinition', async () => {
      // A field deployed in the target and hidden from the user the clone
      // writes as was said "Deploy the field"; a source read without View
      // All Data was counted and cloned as if whole, without a word.
      const sent: Record<string, { query: string[]; tooling: string[] }> = {
        src: { query: [], tooling: [] },
        tgt: { query: [], tooling: [] },
      };
      mockGetConn.mockImplementation(
        async (orgId: string) =>
          ({
            query: async (soql: string) => {
              sent[orgId].query.push(soql);
              return { records: [{ PermissionsViewAllData: orgId === 'tgt' }] };
            },
            tooling: {
              query: async (soql: string) => {
                sent[orgId].tooling.push(soql);
                return { done: true, records: [{ QualifiedApiName: 'Region__c' }] };
              },
            },
          }) as never,
      );
      const metadataDiff = {
        compare: vi.fn(
          async (
            _source: string,
            _target: string,
            _objects: string[],
            reads: { definitions: { tooling: (soql: string) => Promise<unknown> } },
          ) => {
            await reads.definitions.tooling('SELECT QualifiedApiName FROM FieldDefinition');
            return [];
          },
        ),
      } as unknown as ForgeMetadataDiff;
      handler.setForgeOrchestrator(orchestrator, { metadataDiff });

      await handler.handle(
        buildMsg('forge:metadata-diff:request', {
          sourceOrgId: 'src',
          targetOrgId: 'tgt',
          objectApiNames: ['Account'],
        }),
      );

      const response = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((call) => call[0] as BaseMessage & { payload: unknown })
        .find((message) => message.type === 'forge:metadata-diff:response');
      expect(response?.payload).toEqual({
        diffs: [],
        readAs: { viewAllData: false },
        requests: { source: 1, target: 1 },
      });
      expect(sent.src).toEqual({
        query: ['SELECT PermissionsViewAllData FROM UserPermissionAccess'],
        tooling: [],
      });
      expect(sent.tgt).toEqual({
        query: [],
        tooling: ['SELECT QualifiedApiName FROM FieldDefinition'],
      });
    });

    it('emits operation lifecycle events on success', async () => {
      const mockDiffs = [
        {
          objectApiName: 'Account',
          fieldApiName: 'Custom__c',
          issue: 'missing',
          severity: 'error',
          details: 'Missing field',
        },
      ];
      const metadataDiff = {
        compare: vi.fn().mockResolvedValue(mockDiffs),
      } as unknown as ForgeMetadataDiff;
      handler.setForgeOrchestrator(orchestrator, { metadataDiff });

      const msg = buildMsg('forge:metadata-diff:request', {
        sourceOrgId: 'src',
        targetOrgId: 'tgt',
        objectApiNames: ['Account'],
      });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const startedCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'operation:started',
      );
      const completedCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'operation:completed',
      );
      expect(startedCalls).toHaveLength(1);
      expect(completedCalls).toHaveLength(1);
      const startedPayload = (
        startedCalls[0][0] as BaseMessage & {
          payload: { operationId: string; description: string };
        }
      ).payload;
      expect(startedPayload.operationId).toMatch(/^forge-metadata-diff-/);
      expect(startedPayload.description).toBe('Comparing metadata schemas');
    });

    it('emits forge:metadata-diff:error only (no duplicate operation:failed) when compare throws', async () => {
      const metadataDiff = {
        compare: vi.fn().mockRejectedValue(new Error('diff failed')),
      } as unknown as ForgeMetadataDiff;
      handler.setForgeOrchestrator(orchestrator, { metadataDiff });

      const msg = buildMsg('forge:metadata-diff:request', {
        sourceOrgId: 'src',
        targetOrgId: 'tgt',
        objectApiNames: ['Account'],
      });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      // B8: single error channel (see forge:plan test for the rationale).
      const failedCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'operation:failed',
      );
      expect(failedCalls).toHaveLength(0);

      const errCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:metadata-diff:error',
      );
      expect(errCalls).toHaveLength(1);
      const errPayload = (
        errCalls[0][0] as BaseMessage & {
          payload: { message: string; code: string; retryable: boolean };
        }
      ).payload;
      expect(errPayload.code).toBe('METADATA_DIFF_ERROR');
      expect(errPayload.retryable).toBe(false);
      expect(endOfTheOperation()).toEqual([{ status: 'failure' }]);
    });

    /** The source's connection, read without View All Data, and the target's, which answers no field. */
    function sourceReadBounded(): void {
      mockGetConn.mockImplementation(
        async (orgId: string) =>
          ({
            query: async () => ({ records: [{ PermissionsViewAllData: orgId === 'tgt' }] }),
            tooling: { query: async (soql: string) => noFieldClassified(soql) },
          }) as never,
      );
    }

    /** The one `forge:metadata-diff:error` posted, by its payload. */
    function diffErrorPayload(): Record<string, unknown> | undefined {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((call) => call[0] as BaseMessage & { payload: Record<string, unknown> })
        .find((message) => message.type === 'forge:metadata-diff:error')?.payload;
    }

    it('says with the error how the source is read and what the comparison sent: a comparison that fails still tells Review the read is bounded', async () => {
      // The note was sent with the comparison's answer alone: a comparison
      // that failed left Review silent on a source read without View All Data,
      // and on the requests it had sent.
      sourceReadBounded();
      const metadataDiff = {
        compare: vi.fn().mockRejectedValue(new Error('diff failed')),
      } as unknown as ForgeMetadataDiff;
      handler.setForgeOrchestrator(orchestrator, { metadataDiff });

      await handler.handle(
        buildMsg('forge:metadata-diff:request', {
          sourceOrgId: 'src',
          targetOrgId: 'tgt',
          objectApiNames: ['Account'],
        }),
      );

      expect(diffErrorPayload()).toMatchObject({
        code: 'METADATA_DIFF_ERROR',
        readAs: { viewAllData: false },
        requests: { source: 1, target: 0 },
      });
    });

    it('stops the comparison’s reads of FieldDefinition as its time runs out, and says with the timeout how the source is read', async () => {
      vi.useFakeTimers();
      try {
        sourceReadBounded();
        let definitions:
          | { readAll?: (statements: readonly DefinitionStatement[]) => Promise<number> }
          | undefined;
        const metadataDiff = {
          compare: vi.fn(
            (
              _source: string,
              _target: string,
              _objects: string[],
              reads: { definitions: NonNullable<typeof definitions> },
            ) => {
              definitions = reads.definitions;
              return new Promise(() => undefined);
            },
          ),
        } as unknown as ForgeMetadataDiff;
        handler.setForgeOrchestrator(orchestrator, { metadataDiff });

        const handled = handler.handle(
          buildMsg('forge:metadata-diff:request', {
            sourceOrgId: 'src',
            targetOrgId: 'tgt',
            objectApiNames: ['Account'],
          }),
        );
        await vi.advanceTimersByTimeAsync(60_000);
        await handled;

        expect(diffErrorPayload()).toMatchObject({
          code: 'TIMEOUT',
          readAs: { viewAllData: false },
          requests: { source: 1, target: 0 },
        });
        const refused: string[] = [];
        const sent = await definitions?.readAll?.([
          {
            soql: 'SELECT QualifiedApiName FROM FieldDefinition',
            take: () => undefined,
            refused: (reason) => refused.push(reason),
          },
        ]);
        expect(sent).toBe(0);
        expect(refused).toEqual(['not read: the comparison was stopped']);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('forge:automation:request', () => {
    /** What the target runs on the run's objects, as the reader answers it. */
    const AUTOMATION: ForgeTargetAutomation = {
      objectsRead: ['Account'],
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Account_Welcome',
              label: 'Account welcome',
              timing: 'afterSave',
              startsOn: 'create',
              condition: 'read',
              permissions: [{ name: 'Load_Data', bypass: true }],
            },
          ],
          triggers: [],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 3,
    };

    /** The messages of `type` the page was sent. */
    function posted(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .filter((m) => m.type === type);
    }

    it('reads what the target runs on the objects of the graph, and answers the request with it', async () => {
      const targetAutomation = {
        readForGraph: vi.fn().mockResolvedValue(AUTOMATION),
      } as unknown as TargetAutomationReader;
      handler.setForgeOrchestrator(orchestrator, { targetAutomation });
      const graph = createMockGraph();

      const msg = buildMsg('forge:automation:request', { targetOrgId: 'tgt', graph });
      expect(await handler.handle(msg)).toBe(true);

      expect(targetAutomation.readForGraph).toHaveBeenCalledWith('tgt', graph);
      const [response] = posted('forge:automation:response');
      expect(response.correlationId).toBe(msg.id);
      expect(response.payload).toEqual({ automation: AUTOMATION });
      expect(endOfTheOperation()).toEqual([{ objectCount: 1 }]);
    });

    it('says the reader is missing instead of leaving the tab waiting', async () => {
      await handler.handle(
        buildMsg('forge:automation:request', { targetOrgId: 'tgt', graph: createMockGraph() }),
      );
      expect(posted('forge:automation:error')).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ code: 'NOT_INITIALIZED' }),
        }),
      ]);
    });

    it('refuses a request without a graph, before anything is read', async () => {
      const targetAutomation = {
        readForGraph: vi.fn().mockResolvedValue(AUTOMATION),
      } as unknown as TargetAutomationReader;
      handler.setForgeOrchestrator(orchestrator, { targetAutomation });

      await handler.handle(buildMsg('forge:automation:request', { targetOrgId: 'tgt' }));

      expect(targetAutomation.readForGraph).not.toHaveBeenCalled();
      expect(posted('forge:automation:error')).toHaveLength(1);
    });

    it('ends with one error, and the operation it started ended, when the read throws', async () => {
      const targetAutomation = {
        readForGraph: vi.fn().mockRejectedValue(new Error('session expired')),
      } as unknown as TargetAutomationReader;
      handler.setForgeOrchestrator(orchestrator, { targetAutomation });

      await handler.handle(
        buildMsg('forge:automation:request', { targetOrgId: 'tgt', graph: createMockGraph() }),
      );

      expect(posted('operation:failed')).toHaveLength(0);
      expect(posted('forge:automation:error').map((m) => m.payload.code)).toEqual([
        'AUTOMATION_ERROR',
      ]);
      expect(endOfTheOperation()).toEqual([{ status: 'failure' }]);
    });
  });

  describe('forge:preview', () => {
    it('says the personal fields of the object and how many it has, and counts none of its records', async () => {
      const mockConn = {
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: [{ name: 'Account', label: 'Account', keyPrefix: '001' }],
        }),
        describe: vi.fn().mockResolvedValue({
          fields: [
            { name: 'Name', type: 'string', createable: true },
            { name: 'Phone', type: 'phone', createable: true },
            { name: 'Industry', type: 'picklist', createable: true },
          ],
        }),
        query: vi.fn().mockRejectedValue(new Error('MALFORMED_QUERY')),
        limitInfo: {},
      };
      mockGetConn.mockResolvedValue(mockConn as never);
      mockQueryFallback.mockResolvedValue([
        { Id: '001xx000003DGb1', Name: 'Acme', Phone: '555-1234' },
      ]);

      const msg = buildMsg('forge:preview', {
        recordId: '001xx000003DGb1',
        orgId: 'org-1',
      });
      await handler.handle(msg);

      const postCalls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const responseCalls = postCalls.filter(
        (call) => (call[0] as BaseMessage).type === 'forge:preview:response',
      );
      expect(responseCalls).toHaveLength(1);
      const response = responseCalls[0][0] as BaseMessage & {
        payload: {
          personalFields: unknown;
          totalFieldCount: number;
        };
      };
      // As the clone's own detector tells them, which the page marks them by.
      expect(response.payload.personalFields).toEqual([
        { name: 'Name', everythingOnly: true },
        { name: 'Phone' },
      ]);
      expect(response.payload.totalFieldCount).toBe(3);
      // A count of the whole table was read for no one, and a refused one came
      // as none: an article would have been the only one of its object.
      expect(mockConn.query).not.toHaveBeenCalled();
      expect(response.payload).not.toHaveProperty('estimatedRecordCount');
    });

    it('leaves an address out, its parts listed, and the mark of a deleted record', async () => {
      mockGetConn.mockResolvedValue({
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: [{ name: 'Account', label: 'Account', keyPrefix: '001' }],
        }),
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        query: vi.fn().mockResolvedValue({ totalSize: 1 }),
        limitInfo: {},
      } as never);
      mockQueryFallback.mockResolvedValue([
        {
          attributes: { type: 'Account' },
          Id: '001xx000003DGb1AAA',
          IsDeleted: false,
          Name: 'Acme',
          BillingStreet: '1 rue X',
          BillingCity: 'Paris',
          BillingAddress: { city: 'Paris', street: '1 rue X' },
          Phone: '0102030405',
        },
      ]);

      await handler.handle(
        buildMsg('forge:preview', { recordId: '001xx000003DGb1', orgId: 'org-1' }),
      );

      const response = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: { fields?: unknown } })
        .find((m) => m.type === 'forge:preview:response');
      expect(response?.payload.fields).toEqual([
        { name: 'Name', value: 'Acme' },
        { name: 'BillingStreet', value: '1 rue X' },
        { name: 'BillingCity', value: 'Paris' },
        { name: 'Phone', value: '0102030405' },
      ]);
    });

    /*
     * "Record not found: 003…" said nothing of the org it was looked for in:
     * a record pasted from another org than the source picked read as gone.
     */
    it('names the org a record was looked for in, and says it by a code the panel can word', async () => {
      vi.mocked(deps.orgManager.getOrg).mockImplementation(
        () =>
          ({ orgType: 'Sandbox', alias: 'UAT' }) as unknown as ReturnType<
            HandlerDeps['orgManager']['getOrg']
          >,
      );
      mockGetConn.mockResolvedValue({
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: [{ name: 'Account', label: 'Account', keyPrefix: '001' }],
        }),
        limitInfo: {},
      } as never);
      mockQueryFallback.mockResolvedValue([]);

      await handler.handle(
        buildMsg('forge:preview', { recordId: '001xx000003DGb1', orgId: 'org-1' }),
      );
      await handler.handle(
        buildMsg('forge:preview', { recordId: '00Qxx000003DGb1', orgId: 'org-1' }),
      );

      const errors = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((call) => call[0] as BaseMessage & { payload: Record<string, unknown> })
        .filter((m) => m.type === 'forge:preview:error')
        .map((m) => m.payload);
      expect(errors).toEqual([
        {
          code: 'RECORD_NOT_FOUND',
          orgName: 'UAT',
          message:
            'Record 001xx000003DGb1 is not in UAT, or the user connected there cannot see it: ' +
            'the record is read from the source org picked.',
        },
        {
          code: 'UNKNOWN_KEY_PREFIX',
          orgName: 'UAT',
          message:
            'No object of UAT has ids starting "00Q": the record is read from the source org picked.',
        },
      ]);
    });

    /*
     * A profile is no record to clone from: the command line refuses it, and
     * the panel previewed it, read its fields and let Discover walk from it.
     */
    it('refuses a record of an object no clone writes by a code the panel words, before the record is read', async () => {
      vi.mocked(deps.orgManager.getOrg).mockImplementation(
        () =>
          ({ orgType: 'Sandbox', alias: 'UAT' }) as unknown as ReturnType<
            HandlerDeps['orgManager']['getOrg']
          >,
      );
      const conn = {
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: [
            { name: 'Profile', label: 'Profile', keyPrefix: '00e' },
            { name: 'RecordType', label: 'Record Type', keyPrefix: '012' },
            { name: 'ContentVersion', label: 'Content Version', keyPrefix: '068' },
          ],
        }),
        describe: vi.fn(),
        query: vi.fn(),
        limitInfo: {},
      };
      mockGetConn.mockResolvedValue(conn as never);

      for (const recordId of ['00exx000003DGb1', '012xx000003DGb1', '068xx000003DGb1']) {
        await handler.handle(buildMsg('forge:preview', { recordId, orgId: 'org-1' }));
      }

      const errors = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((call) => call[0] as BaseMessage & { payload: Record<string, unknown> })
        .filter((m) => m.type === 'forge:preview:error')
        .map((m) => m.payload);
      expect(errors).toEqual([
        expect.objectContaining({
          code: 'ROOT_NEVER_CLONED',
          orgName: 'UAT',
          objectApiName: 'Profile',
          rootKind: 'access',
        }),
        expect.objectContaining({ objectApiName: 'RecordType', rootKind: 'other' }),
        expect.objectContaining({ objectApiName: 'ContentVersion', rootKind: 'file' }),
      ]);
      expect(errors[0]?.['message']).toContain(
        "no clone writes Profile records: users and their access are not data a copy carries. Start from a record of data; sandforge users gives the target's users a profile",
      );
      expect(mockQueryFallback).not.toHaveBeenCalled();
      expect(conn.describe).not.toHaveBeenCalled();
      expect(conn.query).not.toHaveBeenCalled();
      expect(
        vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.filter((call) => (call[0] as BaseMessage).type === 'forge:preview:response'),
      ).toHaveLength(0);
    });

    it('refuses a record id carrying a quote before any query is built', async () => {
      // The Id lands inside a quoted SOQL literal. This suite used to stub the
      // escaping out, so nothing here showed a quote could not break out.
      await handler.handle(
        buildMsg('forge:preview', { recordId: "001xx0000' OR Id != '", orgId: 'org-1' }),
      );

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(mockQueryFallback).not.toHaveBeenCalled();
      const errors = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.filter((call) => (call[0] as BaseMessage).type === 'forge:preview:error');
      expect(errors).toHaveLength(1);
    });

    it('queries the previewed record through a quoted, escaped Id literal', async () => {
      const mockConn = {
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: [{ name: 'Account', label: 'Account', keyPrefix: '001' }],
        }),
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        query: vi.fn().mockResolvedValue({ totalSize: 1 }),
        limitInfo: {},
      };
      mockGetConn.mockResolvedValue(mockConn as never);
      mockQueryFallback.mockResolvedValue([{ Id: '001xx000003DGb1', Name: 'Acme' }]);

      await handler.handle(
        buildMsg('forge:preview', { recordId: '001xx000003DGb1', orgId: 'org-1' }),
      );

      expect(mockQueryFallback.mock.calls[0][2]).toBe(
        "SELECT FIELDS(STANDARD) FROM Account WHERE Id = '001xx000003DGb1' LIMIT 1",
      );
    });

    // describeGlobal returns 1-2 MB of JSON and the webview fires a
    // preview on every corrected record id. The prefix table is org-wide, so
    // it must be downloaded once per org, not once per keystroke.
    describe('describeGlobal caching', () => {
      /** Connection double whose describeGlobal/describe/query are countable. */
      function createPreviewConn(): {
        describeGlobal: ReturnType<typeof vi.fn>;
        describe: ReturnType<typeof vi.fn>;
        query: ReturnType<typeof vi.fn>;
        limitInfo: Record<string, never>;
      } {
        return {
          describeGlobal: vi.fn().mockResolvedValue({
            sobjects: [
              { name: 'Account', label: 'Account', keyPrefix: '001' },
              { name: 'Contact', label: 'Contact', keyPrefix: '003' },
            ],
          }),
          describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
          query: vi.fn().mockResolvedValue({ totalSize: 42 }),
          limitInfo: {},
        };
      }

      it('describes the global prefix table once for two previews on the same org', async () => {
        const mockConn = createPreviewConn();
        mockGetConn.mockResolvedValue(mockConn as never);
        mockQueryFallback.mockResolvedValue([{ Id: '001xx000003DGb1', Name: 'Acme' }]);

        await handler.handle(
          buildMsg('forge:preview', {
            recordId: '001xx000003DGb1',
            orgId: 'org-1',
          }),
        );
        await handler.handle(
          buildMsg('forge:preview', {
            recordId: '001xx000003DGb2',
            orgId: 'org-1',
          }),
        );

        expect(mockConn.describeGlobal).toHaveBeenCalledTimes(1);
        const responseCalls = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.filter((call) => (call[0] as BaseMessage).type === 'forge:preview:response');
        expect(responseCalls).toHaveLength(2);
      });

      it('serves the cached prefix table without losing the object label', async () => {
        const mockConn = createPreviewConn();
        mockGetConn.mockResolvedValue(mockConn as never);
        mockQueryFallback.mockResolvedValue([{ Id: '003xx000004TMi9', Name: 'Ada' }]);

        await handler.handle(
          buildMsg('forge:preview', {
            recordId: '003xx000004TMi9',
            orgId: 'org-1',
          }),
        );
        await handler.handle(
          buildMsg('forge:preview', {
            recordId: '003xx000004TMi8',
            orgId: 'org-1',
          }),
        );

        const responseCalls = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.filter((call) => (call[0] as BaseMessage).type === 'forge:preview:response');
        expect(responseCalls).toHaveLength(2);
        const second = responseCalls[1][0] as BaseMessage & {
          payload: { objectApiName: string; objectLabel: string };
        };
        expect(second.payload.objectApiName).toBe('Contact');
        expect(second.payload.objectLabel).toBe('Contact');
      });

      it('reads the prefix table of an org again once told to forget it', async () => {
        // A refreshed sandbox is a new org behind the same id: the table its
        // old self answered with would be served for five more minutes.
        const mockConn = createPreviewConn();
        mockGetConn.mockResolvedValue(mockConn as never);
        mockQueryFallback.mockResolvedValue([{ Id: '001xx000003DGb1', Name: 'Acme' }]);
        const preview = () =>
          handler.handle(
            buildMsg('forge:preview', { recordId: '001xx000003DGb1', orgId: 'org-1' }),
          );

        await preview();
        handler.forgetOrg('org-1');
        await preview();

        expect(mockConn.describeGlobal).toHaveBeenCalledTimes(2);
      });

      it('drops the discovered graphs and describes of the org it forgets', () => {
        handler.forgetOrg('org-1');

        expect(orchestrator.clearDiscoveryCache).toHaveBeenCalledWith(['org-1']);
      });

      it('does not serve one org cached prefix table to another org', async () => {
        const orgOneConn = createPreviewConn();
        const orgTwoConn = {
          ...createPreviewConn(),
          describeGlobal: vi.fn().mockResolvedValue({
            sobjects: [{ name: 'Case', label: 'Case', keyPrefix: '001' }],
          }),
        };
        mockGetConn.mockImplementation(async (orgId: string) =>
          orgId === 'org-1' ? (orgOneConn as never) : (orgTwoConn as never),
        );
        mockQueryFallback.mockResolvedValue([{ Id: '001xx000003DGb1', Name: 'Acme' }]);

        await handler.handle(
          buildMsg('forge:preview', {
            recordId: '001xx000003DGb1',
            orgId: 'org-1',
          }),
        );
        await handler.handle(
          buildMsg('forge:preview', {
            recordId: '001xx000003DGb1',
            orgId: 'org-2',
          }),
        );

        expect(orgOneConn.describeGlobal).toHaveBeenCalledTimes(1);
        expect(orgTwoConn.describeGlobal).toHaveBeenCalledTimes(1);
        const responseCalls = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.filter((call) => (call[0] as BaseMessage).type === 'forge:preview:response');
        expect(responseCalls).toHaveLength(2);
        expect(
          (
            responseCalls[1][0] as BaseMessage & {
              payload: { objectApiName: string };
            }
          ).payload.objectApiName,
        ).toBe('Case');
      });
    });
  });
});
