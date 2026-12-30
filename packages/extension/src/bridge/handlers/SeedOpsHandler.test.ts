import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SeedOpsHandler } from './SeedOpsHandler.js';
import { withTheWayOut } from './stoppedRunEnd.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type {
  BaseMessage,
  DescribedSeedField,
  SeedExecutionResult,
  SeedTemplate,
} from '@sandforge/shared';
import {
  DEFAULT_ROBUSTNESS_CONFIG,
  describedFieldRule,
  seedTemplateFileText,
} from '@sandforge/shared';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { ChunkedBulkExecutor } from '../../core/engine/ChunkedBulkExecutor.js';
import { SeedOrchestrator } from '../../modules/seed/SeedOrchestrator.js';
import type { SeedOrchestratorDependencies } from '../../modules/seed/SeedOrchestrator.js';
import { nodeSeedRunCreations } from '../../modules/seed/SeedRunCreations.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/** What the model answers, for the tests that run the real AI client. */
const sdk = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class Anthropic {
    messages = { create: sdk.create };
  },
  APIUserAbortError: class APIUserAbortError extends Error {},
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { createAIClientFactory } from '../../adapters/ai/AIClientFactory.js';
import { englishErrorMessage } from '../../adapters/ai/errorMessages.js';
import type { StorageAdapter } from '../../adapters/storage/StorageAdapter.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { OfflineManager } from '../../core/connection/OfflineManager.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ErrorResolver } from '../../modules/ai/ErrorResolver.js';
import type { AIProvider } from '../../modules/ai/ErrorResolver.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { LineageStore } from '../../modules/audit/lineage.js';
import { runsNotedIn } from '../../modules/forge/storageWritten.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/** In-memory ConfigStore mock with real data tracking. */
function createMockConfigStoreWithData() {
  const data: Record<string, { value: string; category: string }> = {};

  return {
    get: vi.fn(<T>(key: string): T | undefined => {
      const entry = data[key];
      if (!entry) return undefined;
      return JSON.parse(entry.value) as T;
    }),
    set: vi.fn(<T>(key: string, value: T, category: string): void => {
      data[key] = { value: JSON.stringify(value), category };
    }),
    delete: vi.fn((key: string): boolean => {
      if (!(key in data)) return false;
      delete data[key];
      return true;
    }),
    has: vi.fn((key: string): boolean => key in data),
    getKeysByPrefix: vi.fn((prefix: string): string[] =>
      Object.keys(data).filter((k) => k.startsWith(prefix)),
    ),
    getByCategory: vi.fn((category: string): Record<string, unknown> => {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(data)) {
        if (entry.category === category) {
          result[key] = JSON.parse(entry.value);
        }
      }
      return result;
    }),
    getAllKeys: vi.fn((): string[] => Object.keys(data)),
    clearCategory: vi.fn(),
    clearAll: vi.fn(),
    initialize: vi.fn(),
  };
}

/**
 * Creates minimal mock deps for SeedOpsHandler tests.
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
    // A seed refuses to write without a Production Guard, and the extension
    // always injects one.
    infraServices: {
      // What a bare connection leaves unread of the org's automation is asked.
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

/**
 * The AI client the extension builds, with a key stored, over an SDK whose
 * every call answers `stopReason` with `text`: 100 tokens spent, HTTP 200.
 */
function aiClientAnswering(stopReason: string, text: string) {
  sdk.create.mockResolvedValue({
    content: text ? [{ type: 'text', text }] : [],
    usage: { input_tokens: 40, output_tokens: 60 },
    model: 'claude-sonnet-5',
    stop_reason: stopReason,
  });
  return createAIClientFactory({
    storage: {
      getSecret: vi.fn(async () => 'sk-ant-fake-test-key-1234567890'),
    } as unknown as StorageAdapter,
    getProvider: () => 'anthropic',
  });
}

/** Minimal seed template that passes the seed:execute payload validation. */
function validSeedTemplate(): Record<string, unknown> {
  return {
    id: 'tpl-1',
    name: 'seed-from-ui',
    description: 'test',
    version: 1,
    strategy: 'faker',
    objects: [
      {
        objectApiName: 'Account',
        recordCount: 5,
        batchSize: 200,
        insertOrder: 0,
        excludedFields: [],
        fieldRules: [],
      },
    ],
    tags: [],
    createdAt: '2026-03-01T00:00:00Z',
    updatedAt: '2026-03-01T00:00:00Z',
  };
}

/** What the orchestrator resolves for a run that created `created` records. */
function seedResult(created: number): SeedExecutionResult {
  return {
    templateId: 'tpl-1',
    operationId: 'op-1',
    status: created > 0 ? 'success' : 'failure',
    objectResults: [
      {
        objectApiName: 'Account',
        recordsCreated: created,
        recordsFailed: 0,
        createdIds: Array.from({ length: created }, (_, i) => `001${String(i).padStart(12, '0')}`),
        errors: [],
      },
    ],
    totalRecordsCreated: created,
    totalRecordsFailed: 0,
    duration: 10,
    timestamp: '2026-01-01T00:00:00.000Z',
  };
}

describe('SeedOpsHandler', () => {
  let handler: SeedOpsHandler;
  let deps: HandlerDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createMockDeps();
    handler = new SeedOpsHandler(deps);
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

  it('handles seed:describe-global and response includes correlationId', async () => {
    mockGetConn.mockResolvedValue({
      describeGlobal: vi.fn().mockResolvedValue({
        sobjects: [
          { name: 'Account', label: 'Account', createable: true },
          { name: 'Lead', label: 'Lead', createable: false },
        ],
      }),
    } as never);

    const msg: InboundRequest & { payload: { orgId: string } } = inboundRequest({
      id: 'req-100',
      type: 'seed:describe-global',
      timestamp: Date.now(),
      payload: { orgId: 'org-1' },
    });

    const result = await handler.handle(msg);
    expect(result).toBe(true);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    expect(postToWebview).toHaveBeenCalledTimes(1);

    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      correlationId?: string;
      payload: { objects: unknown[] };
    };
    expect(response.type).toBe('seed:describe-global:response');
    expect(response.correlationId).toBe('req-100');
    expect(response.payload.objects).toHaveLength(1);
    expect((response.payload.objects[0] as { apiName: string }).apiName).toBe('Account');
  });

  it('handles seed:describe-object and response includes correlationId', async () => {
    mockGetConn.mockResolvedValue({
      describe: vi.fn().mockResolvedValue({
        label: 'Account',
        fields: [
          {
            name: 'Name',
            label: 'Account Name',
            type: 'string',
            nillable: false,
            defaultedOnCreate: false,
            length: 255,
            createable: true,
          },
        ],
      }),
    } as never);

    const msg: InboundRequest & {
      payload: { orgId: string; objectApiName: string };
    } = inboundRequest({
      id: 'req-200',
      type: 'seed:describe-object',
      timestamp: Date.now(),
      payload: { orgId: 'org-1', objectApiName: 'Account' },
    });

    const result = await handler.handle(msg);
    expect(result).toBe(true);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    expect(postToWebview).toHaveBeenCalledTimes(1);

    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      correlationId?: string;
    };
    expect(response.type).toBe('seed:describe-object:response');
    expect(response.correlationId).toBe('req-200');
  });

  it('offers the wizard the active values of a picklist, none the org no longer takes', async () => {
    mockGetConn.mockResolvedValue({
      describe: vi.fn().mockResolvedValue({
        label: 'Account',
        fields: [
          {
            name: 'Industry',
            label: 'Industry',
            type: 'picklist',
            nillable: true,
            defaultedOnCreate: false,
            length: 255,
            createable: true,
            picklistValues: [
              { value: 'Energy', active: true },
              { value: 'Telegraph', active: false },
              { value: 'Retail' },
            ],
          },
        ],
      }),
    } as never);

    await handler.handle(
      inboundRequest({
        id: 'req-inactive',
        type: 'seed:describe-object',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objectApiName: 'Account' },
      }),
    );

    expect(vi.mocked(deps.broker.postToWebview).mock.calls[0][0]).toMatchObject({
      type: 'seed:describe-object:response',
      payload: { fields: [{ fieldApiName: 'Industry', picklistValues: ['Energy', 'Retail'] }] },
    });
  });

  it('tells the wizard how many digits each number field holds before its decimal point', async () => {
    // The wizard drew every default number up to 1000, and a real sandbox
    // refused every account on a two-digit score.
    const number = (name: string, type: string, extra: Record<string, number>) => ({
      name,
      label: name,
      type,
      nillable: true,
      defaultedOnCreate: false,
      length: 0,
      createable: true,
      ...extra,
    });
    mockGetConn.mockResolvedValue({
      describe: vi.fn().mockResolvedValue({
        label: 'Account',
        fields: [
          number('Score__c', 'double', { precision: 2, scale: 0, digits: 0 }),
          number('NumberOfEmployees', 'int', { precision: 0, scale: 0, digits: 8 }),
          number('AnnualRevenue', 'currency', { precision: 18, scale: 2, digits: 0 }),
          { ...number('Name', 'string', { precision: 0, scale: 0, digits: 0 }), length: 255 },
          { ...number('Number__c', 'string', {}), length: 20, unique: true },
        ],
      }),
    } as never);

    await handler.handle(
      inboundRequest({
        id: 'req-digits',
        type: 'seed:describe-object',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objectApiName: 'Account' },
      }),
    );

    const response = vi.mocked(deps.broker.postToWebview).mock.calls[0][0] as BaseMessage & {
      payload: { fields: Array<{ fieldApiName: string; integerDigits: number; unique?: boolean }> };
    };
    expect(
      Object.fromEntries(response.payload.fields.map((f) => [f.fieldApiName, f.integerDigits])),
    ).toEqual({ Score__c: 2, NumberOfEmployees: 8, AnnualRevenue: 16, Name: 0, Number__c: 0 });
    // A field the org holds unique is drawn a value no other record has.
    expect(response.payload.fields.filter((f) => f.unique).map((f) => f.fieldApiName)).toEqual([
      'Number__c',
    ]);
  });

  it('marks the required fields a record goes in without, as its describe gives them a default', async () => {
    // The map step of a CSV import asks for a column of each required field but these.
    const required = (name: string, defaultValue: unknown) => ({
      name,
      label: name,
      type: 'string',
      nillable: false,
      defaultedOnCreate: false,
      defaultValue,
      length: 80,
      createable: true,
    });
    mockGetConn.mockResolvedValue({
      describe: vi.fn().mockResolvedValue({
        label: 'Region',
        fields: [required('Name', null), required('Code__c', 'EU')],
      }),
    } as never);

    await handler.handle(
      inboundRequest({
        id: 'req-defaults',
        type: 'seed:describe-object',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objectApiName: 'Region__c' },
      }),
    );

    const response = vi.mocked(deps.broker.postToWebview).mock.calls[0][0] as BaseMessage & {
      payload: { fields: Array<{ fieldApiName: string; required: boolean; hasDefault?: true }> };
    };
    expect(response.payload.fields.map((f) => [f.fieldApiName, f.required, f.hasDefault])).toEqual([
      ['Name', true, undefined],
      ['Code__c', true, true],
    ]);
  });

  it("names the object on each field, so the wizard gives a contact's name field a person's name", async () => {
    // The wizard builds a field's first rule from the field this answers and
    // nothing else; without its object, a contact's nickname got a company.
    mockGetConn.mockResolvedValue({
      describe: vi.fn().mockResolvedValue({
        label: 'Contact',
        fields: [
          {
            name: 'Nickname__c',
            label: 'Nickname',
            type: 'string',
            nillable: true,
            defaultedOnCreate: false,
            length: 40,
            createable: true,
          },
        ],
      }),
    } as never);

    await handler.handle(
      inboundRequest({
        id: 'req-object',
        type: 'seed:describe-object',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objectApiName: 'Contact' },
      }),
    );

    const response = vi.mocked(deps.broker.postToWebview).mock.calls[0][0] as BaseMessage & {
      payload: { fields: DescribedSeedField[] };
    };
    const [nickname] = response.payload.fields;
    expect(nickname.objectApiName).toBe('Contact');
    expect(describedFieldRule(nickname)).toEqual({
      ruleType: 'faker',
      config: { fakerMethod: 'name', maxLength: 40 },
    });
  });

  it('error path sends error response via sendHandlerError', async () => {
    mockGetConn.mockRejectedValue(new Error('connection failed'));

    const msg: InboundRequest & { payload: { orgId: string } } = inboundRequest({
      id: 'req-300',
      type: 'seed:describe-global',
      timestamp: Date.now(),
      payload: { orgId: 'org-1' },
    });

    await handler.handle(msg);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    expect(postToWebview).toHaveBeenCalledTimes(1);

    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { message: string };
    };
    expect(response.type).toBe('seed:error');
    expect(response.payload.message).toBe('connection failed');
  });

  it('tells the model which module and object a failed seed run was on', async () => {
    // The prompt is all the model sees: an org error with no run behind it
    // gets an answer that fits any seed.
    const provider = vi.fn<AIProvider>(() =>
      Promise.resolve(JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 })),
    );
    deps.errorResolver = new ErrorResolver(provider);
    deps.broker = {
      postToWebview: vi.fn(),
      panelCount: 1,
      showFixSuggestion: vi.fn(),
    } as unknown as HandlerDeps['broker'];
    mockGetConn.mockRejectedValue(new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd'));

    await handler.handle(
      inboundRequest({
        id: 'req-seed-ctx',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', template: validSeedTemplate() },
      }),
    );
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));

    const [prompt] = provider.mock.calls[0];
    expect(prompt).toContain('Module: seed');
    expect(prompt).toContain('Operation: seed:execute');
    expect(prompt).toContain('Target object: Account');
    expect(prompt).toContain('Batch size: 200');
  });

  it('tells the model which object a seed that failed while writing was on', async () => {
    // A run that reaches the org and dies mid-write reports on the same
    // channel as one that never connected, and needs the same context.
    const provider = vi.fn<AIProvider>(() =>
      Promise.resolve(JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 })),
    );
    deps.errorResolver = new ErrorResolver(provider);
    deps.broker = {
      postToWebview: vi.fn(),
      panelCount: 1,
      showFixSuggestion: vi.fn(),
    } as unknown as HandlerDeps['broker'];
    deps.services = {
      isAIEnabled: () => false,
      getSandforgeSetting: vi.fn(() => 200),
      seedOrchestrator: vi.fn(() => ({
        execute: vi.fn().mockRejectedValue(new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd')),
      })),
    } as unknown as HandlerDeps['services'];
    mockGetConn.mockResolvedValue({} as never);

    await handler.handle(
      inboundRequest({
        id: 'req-seed-ctx-2',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
      }),
    );
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));

    const [prompt] = provider.mock.calls[0];
    expect(prompt).toContain('Module: seed');
    expect(prompt).toContain('Operation: seed:execute');
    expect(prompt).toContain('Target object: Account');
    expect(prompt).toContain('Batch size: 200');
  });

  describe('seed:execute dryRun', () => {
    it('refuses a dry run with an explicit error before touching the org', async () => {
      // A dry run used to answer `{ dryRun: true, insertedCount: 0, results: [] }`
      // before generating anything: it wrote nothing, but it previewed nothing
      // either, and a caller reading that answer was told a preview had passed.
      const msg = inboundRequest({
        id: 'req-dry-1',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: true,
        },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      expect(mockGetConn).not.toHaveBeenCalled();
      const posted = vi.mocked(deps.broker.postToWebview).mock.calls.map(
        (c) =>
          c[0] as BaseMessage & {
            correlationId?: string;
            payload?: { message?: string; code?: string };
          },
      );
      expect(posted.map((m) => m.type)).toEqual(['seed:error']);
      expect(posted[0].correlationId).toBe('req-dry-1');
      expect(posted[0].payload?.code).toBe('DRY_RUN_UNSUPPORTED');
      expect(posted[0].payload?.message).toMatch(/no dry run/i);
    });

    it('does not short-circuit when dryRun is false', async () => {
      mockGetConn.mockResolvedValue({} as never);

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'req-dry-2',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });

      await handler.handle(msg);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      // If a seed:execute:response was posted, it must NOT have the dryRun flag
      const executeResponses = postToWebview.mock.calls
        .map((c) => c[0] as BaseMessage & { payload?: { dryRun?: boolean } })
        .filter((r) => r.type === 'seed:execute:response');
      for (const r of executeResponses) {
        expect(r.payload?.dryRun).not.toBe(true);
      }
    });
  });

  describe('robustness integration', () => {
    it('wraps describe-global with TimeoutManager', async () => {
      const describeGlobalFn = vi.fn().mockResolvedValue({
        sobjects: [{ name: 'Account', label: 'Account', createable: true }],
      });
      mockGetConn.mockResolvedValue({
        describeGlobal: describeGlobalFn,
      } as never);

      const msg: InboundRequest & { payload: { orgId: string } } = inboundRequest({
        id: 'req-timeout-1',
        type: 'seed:describe-global',
        timestamp: Date.now(),
        payload: { orgId: 'org-1' },
      });

      await handler.handle(msg);

      // describeGlobal was called (wrapped inside TimeoutManager)
      expect(describeGlobalFn).toHaveBeenCalledTimes(1);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { objects: unknown[] };
      };
      expect(response.type).toBe('seed:describe-global:response');
      expect(response.payload.objects).toHaveLength(1);
    });

    it('wraps describe-object with TimeoutManager', async () => {
      const describeFn = vi.fn().mockResolvedValue({
        label: 'Account',
        fields: [
          {
            name: 'Name',
            label: 'Name',
            type: 'string',
            nillable: false,
            defaultedOnCreate: false,
            length: 255,
            createable: true,
          },
        ],
      });
      mockGetConn.mockResolvedValue({ describe: describeFn } as never);

      const msg: InboundRequest & {
        payload: { orgId: string; objectApiName: string };
      } = inboundRequest({
        id: 'req-timeout-2',
        type: 'seed:describe-object',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objectApiName: 'Account' },
      });

      await handler.handle(msg);

      expect(describeFn).toHaveBeenCalledTimes(1);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      expect(postToWebview.mock.calls[0][0].type).toBe('seed:describe-object:response');
    });

    /**
     * Hold a describe open and report the timeout the handler gave up after.
     * The handler catches the TimeoutError and answers `seed:error`, so the
     * message is read rather than the rejection.
     */
    async function timeoutAfter(advanceMs: number): Promise<string | undefined> {
      const describeGlobalFn = vi.fn().mockImplementation(
        () =>
          new Promise(() => {
            /* never resolves -- a hung API call */
          }),
      );
      mockGetConn.mockResolvedValue({ describeGlobal: describeGlobalFn } as never);

      vi.useFakeTimers();
      try {
        void handler.handle(
          inboundRequest({
            id: 'req-timeout-err',
            type: 'seed:describe-global',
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
        .find((m) => m.type === 'seed:error');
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

  describe('seed:list-personas', () => {
    it('returns 10 built-in personas', async () => {
      const msg: InboundRequest = inboundRequest({
        id: 'req-personas-1',
        type: 'seed:list-personas',
        timestamp: Date.now(),
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      expect(postToWebview).toHaveBeenCalledTimes(1);

      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        correlationId?: string;
        payload: {
          personas: Array<{ id: string; name: string; industry: string }>;
        };
      };
      expect(response.type).toBe('seed:list-personas:response');
      expect(response.correlationId).toBe('req-personas-1');
      expect(response.payload.personas).toHaveLength(10);
      expect(response.payload.personas[0].id).toBe('assureur-fr');
      expect(response.payload.personas[0].industry).toBe('Insurance');
    });
  });

  describe('seed:create-persona', () => {
    /** A vault that holds an Anthropic key, or none. */
    function vaultWithKey(stored: boolean): HandlerDeps['secretVault'] {
      return {
        hasSecret: vi.fn().mockResolvedValue(stored),
      } as unknown as HandlerDeps['secretVault'];
    }

    it('returns error when description is empty', async () => {
      const msg: InboundRequest & { payload: { description: string } } = inboundRequest({
        id: 'req-create-1',
        type: 'seed:create-persona',
        timestamp: Date.now(),
        payload: { description: '' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      expect(postToWebview).toHaveBeenCalledTimes(1);

      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { success: boolean; error?: string };
      };
      expect(response.type).toBe('seed:create-persona:response');
      expect(response.payload.success).toBe(false);
      expect(response.payload.error).toBe(englishErrorMessage('persona-not-described'));
    });

    it('returns error when description is whitespace only', async () => {
      const msg: InboundRequest & { payload: { description: string } } = inboundRequest({
        id: 'req-create-2',
        type: 'seed:create-persona',
        timestamp: Date.now(),
        payload: { description: '   ' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      expect(postToWebview).toHaveBeenCalledTimes(1);

      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { success: boolean; error?: string };
      };
      expect(response.type).toBe('seed:create-persona:response');
      expect(response.payload.success).toBe(false);
    });

    it('sends an explicit error when AI is disabled (no services injected)', async () => {
      // Default mock deps have no `services` — isAIEnabled() cannot be true.
      deps.secretVault = vaultWithKey(true);
      const msg: InboundRequest & { payload: { description: string } } = inboundRequest({
        id: 'req-create-3',
        type: 'seed:create-persona',
        timestamp: Date.now(),
        payload: { description: 'A veterinary clinic in Texas' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { message: string };
      };
      expect(response.type).toBe('seed:error');
      expect(response.payload.message).toBe(englishErrorMessage('off'));
    });

    it('sends an explicit error when sandforge.ai.enabled is false', async () => {
      deps.services = {
        isAIEnabled: () => false,
        aiClient: vi.fn(),
        aiErrorMessage: (kind: string) => `in the editor's language: ${kind}`,
      } as unknown as HandlerDeps['services'];
      deps.secretVault = vaultWithKey(false);
      handler = new SeedOpsHandler(deps);

      const msg: InboundRequest & { payload: { description: string } } = inboundRequest({
        id: 'req-create-4',
        type: 'seed:create-persona',
        timestamp: Date.now(),
        payload: { description: 'A veterinary clinic in Texas' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { message: string };
      };
      expect(response.type).toBe('seed:error');
      // No key is stored either: turning AI on is not all there is to do.
      expect(response.payload.message).toBe("in the editor's language: no-key");
    });

    it('creates a persona through the unified AI client when AI is enabled', async () => {
      const chat = vi.fn().mockResolvedValue({
        text: JSON.stringify({
          name: 'Custom Veterinary Clinic',
          description: 'Veterinary clinic with patients, owners, and appointments.',
          industry: 'Veterinary',
          locale: 'en-US',
          dataPatterns: {
            Pet_Name__c: {
              fieldType: 'string',
              generator: 'faker',
              params: { method: 'animal.petName' },
              examples: ['Buddy', 'Luna', 'Max'],
            },
          },
        }),
        usage: {
          input: 10,
          output: 20,
          cacheRead: 0,
          cacheCreate: 0,
          total: 30,
        },
        model: 'claude-sonnet-4-5-20250929',
        stopReason: 'end_turn',
      });
      const aiClient = vi.fn().mockReturnValue({ chat });
      deps.services = {
        isAIEnabled: () => true,
        aiClient,
      } as unknown as HandlerDeps['services'];
      handler = new SeedOpsHandler(deps);

      const msg: InboundRequest & { payload: { description: string } } = inboundRequest({
        id: 'req-create-5',
        type: 'seed:create-persona',
        timestamp: Date.now(),
        payload: { description: 'A veterinary clinic in Texas' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      // The prompt went through the unified client, not a stub
      expect(aiClient).toHaveBeenCalled();
      expect(chat).toHaveBeenCalledWith({
        messages: [{ role: 'user', content: expect.stringContaining('veterinary') }],
      });

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: {
          success: boolean;
          persona: { name: string; industry: string };
        };
      };
      expect(response.type).toBe('seed:create-persona:response');
      expect(response.payload.success).toBe(true);
      expect(response.payload.persona.name).toBe('Custom Veterinary Clinic');
      expect(response.payload.persona.industry).toBe('Veterinary');
    });

    it('surfaces the adapter error when the API key is missing', async () => {
      const chat = vi
        .fn()
        .mockRejectedValue(new Error('Anthropic API key not configured. Set it in Settings.'));
      deps.services = {
        isAIEnabled: () => true,
        aiClient: vi.fn().mockReturnValue({ chat }),
      } as unknown as HandlerDeps['services'];
      handler = new SeedOpsHandler(deps);

      const msg: InboundRequest & { payload: { description: string } } = inboundRequest({
        id: 'req-create-6',
        type: 'seed:create-persona',
        timestamp: Date.now(),
        payload: { description: 'A veterinary clinic in Texas' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { message: string };
      };
      expect(response.type).toBe('seed:error');
      expect(response.payload.message).toContain('API key not configured');
    });

    // Both came back as "AI response is not a valid JSON object. The AI model
    // returned an unexpected format", which sent the user to check a provider
    // configuration that had nothing wrong with it.
    it.each([
      ['a refusal', 'refusal', '', 'The model declined to answer this request.'],
      [
        'an answer cut off at max_tokens',
        'max_tokens',
        '{"name": "Veterinary clinic", "dataPatterns": {"Pet_Name__c": {"gen',
        'The model stopped at its length limit before the answer was complete',
      ],
    ])(
      'reports %s to a custom persona as such, not as a reply in the wrong format',
      async (_label, stopReason, text, expected) => {
        deps.services = {
          isAIEnabled: () => true,
          aiClient: aiClientAnswering(stopReason, text),
        } as unknown as HandlerDeps['services'];
        handler = new SeedOpsHandler(deps);

        await handler.handle(
          inboundRequest({
            id: 'req-create-7',
            type: 'seed:create-persona',
            timestamp: Date.now(),
            payload: { description: 'A veterinary clinic in Texas' },
          }),
        );

        const response = vi.mocked(deps.broker.postToWebview).mock.calls[0][0] as BaseMessage & {
          payload: { message: string };
        };
        expect(sdk.create).toHaveBeenCalledTimes(1);
        expect(response.type).toBe('seed:error');
        expect(response.payload.message).toContain(expected);
        expect(response.payload.message).not.toBe(englishErrorMessage('unreadable'));
      },
    );

    // Both were written in English whatever the editor's language, and the
    // second named a provider configuration with nothing wrong with it.
    it.each([
      ['a persona nobody described', '   ', 'persona-not-described'],
      ['an answer in another form', 'A veterinary clinic in Texas', 'unreadable'],
    ])("words %s in the editor's language", async (_what, description, kind) => {
      deps.services = {
        isAIEnabled: () => true,
        aiClient: aiClientAnswering('end_turn', 'Here is your persona: a clinic.'),
        aiErrorMessage: (asked: string) => `in the editor's language: ${asked}`,
      } as unknown as HandlerDeps['services'];
      handler = new SeedOpsHandler(deps);

      await handler.handle(
        inboundRequest({
          id: 'req-create-8',
          type: 'seed:create-persona',
          timestamp: Date.now(),
          payload: { description },
        }),
      );

      const response = vi.mocked(deps.broker.postToWebview).mock.calls[0][0] as BaseMessage & {
        payload: { message?: string; error?: string };
      };
      expect(response.payload.message ?? response.payload.error).toBe(
        `in the editor's language: ${kind}`,
      );
    });
  });

  describe('background operation registry', () => {
    it('registers operation in BackgroundOperationRegistry when registry is set', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);

      mockGetConn.mockResolvedValue({} as never);

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'bg-seed-1',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });

      await handler.handle(msg);

      // An operation should be registered in the registry
      const ops = registry.getActiveOperations();
      const seedOps = ops.filter((op) => op.module === 'seed');
      expect(seedOps.length).toBeGreaterThanOrEqual(1);
    });

    it('uses the request id as the operation id, so the page can stop the run it started', async () => {
      // The id used to be a random UUID the page never saw: Stop sent
      // execution:abort for whichever run had reported progress last.
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(
        inboundRequest({
          id: 'wv-seed-own-run',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate() },
        }),
      );

      const started = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((c) => c[0] as BaseMessage & { payload?: { operationId?: string } })
        .find((m) => m.type === 'operation:started');
      expect(started?.payload?.operationId).toBe('wv-seed-own-run');
      expect(registry.has('wv-seed-own-run')).toBe(true);
      registry.dispose();
    });

    it('registers nothing for a refused dry run', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);

      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(
        inboundRequest({
          id: 'bg-seed-dry',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: true },
        }),
      );

      expect(registry.getActiveOperations()).toHaveLength(0);
      const responses = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.filter((c) => (c[0] as BaseMessage).type === 'seed:execute:response');
      expect(responses).toHaveLength(0);
    });
  });

  describe('insert path by record count', () => {
    // The Bulk API paths are shown on Asset: the connections below answer no
    // duplicate rule, and Account, Contact and Lead, which the standard rules
    // watch, then go through REST whatever their count (`seedInsert`).
    /** Records above this count are streamed instead of sent as one job. */
    const STREAMING_THRESHOLD = 10_000;

    /** The insert function signature the orchestrator is handed. */
    type InsertFn = (
      orgId: string,
      objectApiName: string,
      records: Record<string, unknown>[],
      batchSize: number,
    ) => Promise<{ successIds: string[]; errors: string[] }>;

    function makeRecords(count: number): Record<string, unknown>[] {
      return Array.from({ length: count }, (_, i) => ({ Name: `Account ${i}` }));
    }

    /**
     * Run a seed and hand back the insert function the handler built, so the
     * routing it performs can be exercised with any record count. `conn` is
     * the connection the insert writes through.
     */
    async function captureInsert(conn: unknown = {}): Promise<InsertFn> {
      let captured: InsertFn | undefined;
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn((seedDeps: { insert: InsertFn }) => {
          captured = seedDeps.insert;
          return { execute: vi.fn().mockResolvedValue(seedResult(5)) };
        }),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue(conn as never);

      await handler.handle(
        inboundRequest({
          id: 'seed-insert-path',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        }),
      );

      if (!captured) throw new Error('the orchestrator was never given an insert function');
      return captured;
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('streams a record set above the threshold instead of loading one job with it', async () => {
      // One Bulk job of 10_001 records holds the whole set in memory and
      // reports nothing until it ends; above the threshold the work is chunked.
      const streamed = vi
        .spyOn(ChunkedBulkExecutor.prototype, 'executeChunked')
        .mockResolvedValue({ successIds: ['001stream'], errors: [] } as never);
      const oneJob = vi.spyOn(BulkApiExecutor.prototype, 'executeBulk');

      const insert = await captureInsert();
      const result = await insert('org-1', 'Asset', makeRecords(STREAMING_THRESHOLD + 1), 200);

      expect(oneJob).not.toHaveBeenCalled();
      expect(streamed).toHaveBeenCalledOnce();
      const [, objectApiName, operation, , totalRecords] = streamed.mock.calls[0];
      expect(objectApiName).toBe('Asset');
      expect(operation).toBe('insert');
      expect(totalRecords).toBe(STREAMING_THRESHOLD + 1);
      expect(result.successIds).toEqual(['001stream']);
    });

    it('sends a record set at the threshold as one job, returning the ids the org assigned', async () => {
      // At the threshold the streaming path must not kick in, and the ids
      // returned are the org's own — never a synthetic run of bulk-N strings.
      const streamed = vi.spyOn(ChunkedBulkExecutor.prototype, 'executeChunked');
      const oneJob = vi.spyOn(BulkApiExecutor.prototype, 'executeBulk').mockResolvedValue({
        successIds: ['001AAA', '001BBB'],
        failures: [{ recordIndex: 2, error: 'DUPLICATE_VALUE' }],
        outcomes: [],
      } as never);

      const insert = await captureInsert();
      const result = await insert('org-1', 'Asset', makeRecords(STREAMING_THRESHOLD), 200);

      expect(streamed).not.toHaveBeenCalled();
      expect(oneJob).toHaveBeenCalledOnce();
      expect(result.successIds).toEqual(['001AAA', '001BBB']);
      expect(result.errors).toEqual(['DUPLICATE_VALUE']);
    });

    it('answers a Bulk API job per record, with the fields its refusals named, when every row is laid on its record', async () => {
      // The panel sends an object of more than 200 records as a Bulk API job:
      // a phone rule of the target refused every seeded contact for good
      // without the fields read from `sf__Error`.
      vi.spyOn(BulkApiExecutor.prototype, 'executeBulk').mockResolvedValue({
        totalRecords: 300,
        successCount: 299,
        failureCount: 1,
        failures: [{ recordIndex: 1, error: 'x' }],
        jobId: 'job-1',
        usedBulkApi: true,
        successIds: [],
        outcomes: Array.from({ length: 300 }, (_, i) =>
          i === 1
            ? {
                recordIndex: i,
                success: false,
                error:
                  'FIELD_CUSTOM_VALIDATION_EXCEPTION:Phone must be written +33 X XX XX XX XX.:Phone --',
              }
            : { recordIndex: i, success: true, id: `003${String(i).padStart(15, '0')}` },
        ),
      });

      const insert = await captureInsert();
      const result = (await insert('org-1', 'Asset', makeRecords(300), 200)) as {
        rows?: Array<Record<string, unknown>>;
      };

      expect(result.rows).toHaveLength(300);
      expect(result.rows?.[0]).toEqual({ id: '003000000000000000' });
      expect(result.rows?.[1]).toEqual({
        error:
          'FIELD_CUSTOM_VALIDATION_EXCEPTION:Phone must be written +33 X XX XX XX XX.:Phone --',
        errorDetails: [
          {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            message: 'Phone must be written +33 X XX XX XX XX.',
            fields: ['Phone'],
          },
        ],
      });
    });

    it("writes a refused record's errors with their codes and the fields they named, as the Bulk API path does", async () => {
      // Only the message was kept: a run refused 50 times for one reason could
      // not be told from one refused for 50, and nothing said what to fix.
      const create = vi.fn(async (records: Record<string, unknown>[]) =>
        records.map((_, i) =>
          i === 0
            ? {
                success: false,
                errors: [
                  {
                    statusCode: 'REQUIRED_FIELD_MISSING',
                    message: 'Required fields are missing: [LastName]',
                    fields: ['LastName'],
                  },
                ],
              }
            : {
                success: false,
                errors: [
                  {
                    statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                    message: 'Phone must be written +33 X XX XX XX XX.',
                    fields: ['Phone'],
                  },
                  { statusCode: 'INVALID_EMAIL_ADDRESS', message: 'Email: invalid email address' },
                ],
              },
        ),
      );
      const insert = await captureInsert({ sobject: vi.fn(() => ({ create })) });
      const result = await insert('org-1', 'Contact', makeRecords(2), 200);

      expect(create).toHaveBeenCalledOnce();
      expect(result.errors).toEqual([
        'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33 X XX XX XX XX. [Phone]; INVALID_EMAIL_ADDRESS: Email: invalid email address',
      ]);
    });

    it('gives no answer per record for a Bulk API job one of whose rows matched no record', async () => {
      vi.spyOn(BulkApiExecutor.prototype, 'executeBulk').mockResolvedValue({
        totalRecords: 2,
        successCount: 2,
        failureCount: 0,
        failures: [],
        jobId: 'job-1',
        usedBulkApi: true,
        successIds: ['003000000000000001'],
        outcomes: [{ recordIndex: 0, success: true, id: '003000000000000000' }],
        unmatchedIds: ['003000000000000001'],
      });

      const insert = await captureInsert();
      const result = (await insert('org-1', 'Asset', makeRecords(300), 200)) as {
        rows?: unknown[];
      };

      expect(result.rows).toBeUndefined();
    });

    it('says the insert stopped when the cancel stopped a streamed upload', async () => {
      // The upload answers a cancel with nothing written; passed on as an
      // empty insert, the run went on to the next object.
      vi.spyOn(ChunkedBulkExecutor.prototype, 'executeChunked').mockResolvedValue({
        totalRecords: 2000,
        successCount: 0,
        failureCount: 0,
        successIds: [],
        errors: [],
        aborted: true,
      });

      const insert = await captureInsert();
      const result = await insert('org-1', 'Asset', makeRecords(STREAMING_THRESHOLD + 1), 200);

      expect(result).toEqual({ successIds: [], errors: [], stopped: true });
    });

    it("hands a Bulk API job the run's cancel, and says the insert stopped when it aborted the job", async () => {
      // The job used to be closed whatever the run said: a cancel during its
      // upload had every record of it created, and the run went on.
      const oneJob = vi.spyOn(BulkApiExecutor.prototype, 'executeBulk').mockResolvedValue({
        totalRecords: 300,
        successCount: 0,
        failureCount: 0,
        failures: [],
        jobId: 'job-1',
        usedBulkApi: true,
        successIds: [],
        outcomes: [],
        aborted: true,
      });

      const insert = await captureInsert();
      const result = await insert('org-1', 'Asset', makeRecords(300), 200);

      expect(oneJob.mock.calls[0][0].signal).toBeInstanceOf(AbortSignal);
      expect(result).toEqual({ successIds: [], errors: [], stopped: true });
    });

    it('stops a REST insert between two batches on the cancel, with what the batches before it created', async () => {
      // The rest of a large object used to be inserted after the seed was
      // cancelled.
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      let captured: InsertFn | undefined;
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn((seedDeps: { insert: InsertFn; signal: AbortSignal }) => {
          captured = seedDeps.insert;
          return {
            // Running until the cancel, as a seed does while it inserts.
            execute: vi.fn(
              () =>
                new Promise<SeedExecutionResult>((resolve) =>
                  seedDeps.signal.addEventListener('abort', () => resolve(seedResult(2))),
                ),
            ),
          };
        }),
      } as unknown as HandlerDeps['services'];
      const create = vi.fn(async (batch: unknown[]) => {
        registry.abort('seed-rest-cancel');
        return batch.map((_, i) => ({ success: true, id: `001REST${i}` }));
      });
      mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);

      await handler.handle(
        inboundRequest({
          id: 'seed-rest-cancel',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        }),
      );
      await vi.waitFor(() => expect(captured).toBeDefined());
      if (!captured) throw new Error('the orchestrator was never given an insert function');
      const result = await captured('org-1', 'Account', makeRecords(5), 2);

      expect(create).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        successIds: ['001REST0', '001REST1'],
        errors: [],
        rows: [{ id: '001REST0' }, { id: '001REST1' }],
        stopped: true,
      });
      registry.dispose();
    });

    describe('under a cancel', () => {
      /** The seed's operation, which Live Operations' Cancel names. */
      const OPERATION = 'seed-under-cancel';
      let registry: BackgroundOperationRegistry;

      afterEach(() => {
        registry.dispose();
      });

      /**
       * Start a seed over `conn` that runs until the cancel, as one does
       * while it inserts: the insert function the handler built for it, and
       * the cancel, as Live Operations sends it.
       */
      async function runningSeed(conn: unknown): Promise<{ insert: InsertFn; cancel: () => void }> {
        registry = new BackgroundOperationRegistry();
        handler.setRegistry(registry);
        let captured: InsertFn | undefined;
        deps.services = {
          isAIEnabled: () => false,
          getSandforgeSetting: vi.fn(() => 200),
          seedOrchestrator: vi.fn((seedDeps: { insert: InsertFn; signal: AbortSignal }) => {
            captured = seedDeps.insert;
            return {
              execute: vi.fn(
                () =>
                  new Promise<SeedExecutionResult>((resolve) =>
                    seedDeps.signal.addEventListener('abort', () => resolve(seedResult(0))),
                  ),
              ),
            };
          }),
        } as unknown as HandlerDeps['services'];
        mockGetConn.mockResolvedValue(conn as never);

        await handler.handle(
          inboundRequest({
            id: OPERATION,
            type: 'seed:execute',
            timestamp: Date.now(),
            payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
          }),
        );
        await vi.waitFor(() => expect(captured).toBeDefined());
        if (!captured) throw new Error('the orchestrator was never given an insert function');
        return { insert: captured, cancel: () => registry.abort(OPERATION) };
      }

      it('sends none of the REST batches of an insert it came before, the first included', async () => {
        // The run looks at the cancel before each insert, and the insert
        // before each batch but the first: a cancel that came between the
        // two still sent a batch.
        const create = vi.fn(async (batch: unknown[]) =>
          batch.map((_, i) => ({ success: true, id: `001REST${i}` })),
        );
        const { insert, cancel } = await runningSeed({ sobject: () => ({ create }) });
        cancel();

        const result = await insert('org-1', 'Account', makeRecords(5), 2);

        expect(create).not.toHaveBeenCalled();
        expect(result).toEqual({ successIds: [], errors: [], rows: [], stopped: true });
      });

      it('opens no Bulk API job for an insert it came before', async () => {
        // The job was created and opened, then aborted before its upload:
        // nothing written, but a job asked of the org for an insert that
        // never started.
        const oneJob = vi.spyOn(BulkApiExecutor.prototype, 'executeBulk').mockResolvedValue({
          totalRecords: 0,
          successCount: 0,
          failureCount: 0,
          failures: [],
          jobId: 'job-1',
          usedBulkApi: true,
          successIds: [],
          outcomes: [],
          aborted: true,
        });
        const { insert, cancel } = await runningSeed({});
        cancel();

        const result = await insert('org-1', 'Asset', makeRecords(300), 200);

        expect(oneJob).not.toHaveBeenCalled();
        expect(result).toEqual({ successIds: [], errors: [], stopped: true });
      });

      it('opens no job to stream an insert it came before', async () => {
        const streamed = vi
          .spyOn(ChunkedBulkExecutor.prototype, 'executeChunked')
          .mockResolvedValue({
            totalRecords: 0,
            successCount: 0,
            failureCount: 0,
            successIds: [],
            errors: [],
            aborted: true,
          });
        const { insert, cancel } = await runningSeed({});
        cancel();

        const result = await insert('org-1', 'Asset', makeRecords(STREAMING_THRESHOLD + 1), 200);

        expect(streamed).not.toHaveBeenCalled();
        expect(result).toEqual({ successIds: [], errors: [], stopped: true });
      });

      it('does not send again a batch the org failed on once it has come', async () => {
        // The batch went out once more after its backoff, the cancel come
        // during the wait: an insert after the seed had been stopped. The
        // first wait is 100 to 200 ms, the cancel comes after 5.
        deps.robustness = {
          ...DEFAULT_ROBUSTNESS_CONFIG,
          retry: { ...DEFAULT_ROBUSTNESS_CONFIG.retry, maxRetries: 2, initialDelay: 200 },
        };
        let cancel = (): void => undefined;
        const create = vi.fn(async () => {
          setTimeout(() => cancel(), 5);
          throw Object.assign(new Error('UNABLE_TO_LOCK_ROW'), {
            errorCode: 'UNABLE_TO_LOCK_ROW',
          });
        });
        const seed = await runningSeed({ sobject: () => ({ create }) });
        cancel = seed.cancel;

        const result = await seed.insert('org-1', 'Account', makeRecords(3), 3);

        expect(create).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ successIds: [], errors: [], rows: [], stopped: true });
      });
    });
  });

  describe('seed:template CRUD handlers', () => {
    it('handles seed:template:save for a new template and responds with success', async () => {
      const template = {
        name: 'New Template',
        description: 'desc',
        version: 1,
        strategy: 'faker',
        objects: [],
        tags: ['test'],
      };

      const msg: InboundRequest & {
        payload: { template: Record<string, unknown> };
      } = inboundRequest({
        id: 'req-tpl-save',
        type: 'seed:template:save',
        timestamp: Date.now(),
        payload: { template: template as unknown as Record<string, unknown> },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        correlationId?: string;
        payload: { success: boolean; id: string };
      };
      expect(response.type).toBe('seed:template:save:response');
      expect(response.correlationId).toBe('req-tpl-save');
      expect(response.payload.success).toBe(true);
      expect(response.payload.id).toBeDefined();
    });

    it('handles seed:template:list and responds with summaries', async () => {
      // Save first
      await handler.handle(
        inboundRequest({
          id: 'save-1',
          type: 'seed:template:save',
          timestamp: Date.now(),
          payload: {
            template: {
              name: 'T1',
              description: 'd1',
              version: 1,
              strategy: 'faker',
              objects: [
                {
                  objectApiName: 'Account',
                  recordCount: 10,
                  fieldRules: [],
                  excludedFields: [],
                  insertOrder: 1,
                  batchSize: 200,
                },
              ],
              tags: ['a'],
            },
          },
        } as BaseMessage & { payload: { template: Record<string, unknown> } }),
      );

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      postToWebview.mockClear();

      const msg: InboundRequest = inboundRequest({
        id: 'req-tpl-list',
        type: 'seed:template:list',
        timestamp: Date.now(),
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: {
          templates: Array<{
            id: string;
            name: string;
            objectCount: number;
            totalRecords: number;
          }>;
        };
      };
      expect(response.type).toBe('seed:template:list:response');
      expect(response.payload.templates).toHaveLength(1);
      expect(response.payload.templates[0].name).toBe('T1');
      expect(response.payload.templates[0].objectCount).toBe(1);
      expect(response.payload.templates[0].totalRecords).toBe(10);
    });

    it('handles seed:template:load for non-existent returns null', async () => {
      const msg: InboundRequest & { payload: { id: string } } = inboundRequest({
        id: 'req-tpl-load',
        type: 'seed:template:load',
        timestamp: Date.now(),
        payload: { id: 'ghost' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { template: unknown };
      };
      expect(response.type).toBe('seed:template:load:response');
      expect(response.payload.template).toBeNull();
    });

    it('handles seed:template:delete for non-existent returns false', async () => {
      const msg: InboundRequest & { payload: { id: string } } = inboundRequest({
        id: 'req-tpl-del',
        type: 'seed:template:delete',
        timestamp: Date.now(),
        payload: { id: 'ghost' },
      });

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const response = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { success: boolean };
      };
      expect(response.type).toBe('seed:template:delete:response');
      expect(response.payload.success).toBe(false);
    });
  });

  describe('seed:template:import', () => {
    /** Import a file's text, and what the host answered. */
    async function importing(content: string): Promise<{
      answer: Record<string, unknown>;
      saved: () => Promise<Array<{ id: string; name: string; objectCount: number }>>;
    }> {
      const post = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      post.mockClear();
      await handler.handle(
        inboundRequest({
          id: 'req-import',
          type: 'seed:template:import',
          timestamp: Date.now(),
          payload: { fileName: 'accounts.sandforge-seed.json', content },
        } as BaseMessage),
      );
      const answer = (post.mock.calls[0]?.[0] as BaseMessage & { payload: Record<string, unknown> })
        .payload;
      const saved = async () => {
        post.mockClear();
        await handler.handle(
          inboundRequest({ id: 'req-list', type: 'seed:template:list', timestamp: Date.now() }),
        );
        return (
          post.mock.calls[0]?.[0] as BaseMessage & {
            payload: { templates: Array<{ id: string; name: string; objectCount: number }> };
          }
        ).payload.templates;
      };
      return { answer, saved };
    }

    it('saves the template a file holds among the gallery’s, as Export wrote it', async () => {
      const { answer, saved } = await importing(
        seedTemplateFileText(validSeedTemplate() as unknown as SeedTemplate),
      );
      expect(answer).toEqual({
        success: true,
        id: expect.any(String),
        name: 'seed-from-ui',
        replaced: false,
      });
      expect(await saved()).toEqual([
        expect.objectContaining({ name: 'seed-from-ui', objectCount: 1 }),
      ]);
    });

    it('refuses a file a key of which no run reads, naming the one that was meant, and saves nothing', async () => {
      const template = JSON.parse(
        seedTemplateFileText(validSeedTemplate() as unknown as SeedTemplate),
      ) as { objects: Array<{ objectApiName: string; fieldRules: unknown[] }> };
      template.objects[0]!.fieldRules = [
        { fieldApiName: 'Name', ruleType: 'static', config: { value: 'Acme' } },
      ];
      const { answer, saved } = await importing(JSON.stringify(template));
      expect(answer).toEqual({
        success: false,
        issues: [
          `objects.0.fieldRules.0.config.value: ${template.objects[0]!.objectApiName}.Name: ` +
            '"value" is not a key of a static rule’s config, which takes staticValue, maxLength. ' +
            'Write staticValue in its place.',
        ],
      });
      expect(await saved()).toEqual([]);
    });

    it('takes a field left blank on purpose, and names it', async () => {
      const template = JSON.parse(
        seedTemplateFileText(validSeedTemplate() as unknown as SeedTemplate),
      ) as { objects: Array<{ objectApiName: string; fieldRules: unknown[] }> };
      const [object] = template.objects;
      object!.fieldRules.push({ fieldApiName: 'Fax', ruleType: 'static', config: {} });
      const { answer } = await importing(JSON.stringify(template));
      expect(answer).toMatchObject({
        success: true,
        blankFields: [`${object!.objectApiName}.Fax`],
      });
    });

    it('replaces the saved template of the same id: the file wins', async () => {
      const first = await importing(
        seedTemplateFileText(validSeedTemplate() as unknown as SeedTemplate),
      );
      const id = first.answer['id'] as string;
      const again = await importing(
        seedTemplateFileText({
          ...validSeedTemplate(),
          id,
          name: 'renamed in the file',
        } as unknown as SeedTemplate),
      );
      expect(again.answer).toEqual({
        success: true,
        id,
        name: 'renamed in the file',
        replaced: true,
      });
      expect(await again.saved()).toEqual([
        expect.objectContaining({ id, name: 'renamed in the file' }),
      ]);
    });

    it('keeps the id of a teammate’s file, so the file imported again replaces the template', async () => {
      // A file exported on another machine: no template here holds its id.
      const first = await importing(
        seedTemplateFileText({
          ...validSeedTemplate(),
          id: 'tpl-teammate',
        } as unknown as SeedTemplate),
      );
      expect(first.answer).toMatchObject({ success: true, id: 'tpl-teammate', replaced: false });

      const again = await importing(
        seedTemplateFileText({
          ...validSeedTemplate(),
          id: 'tpl-teammate',
          name: 'counts changed by the teammate',
        } as unknown as SeedTemplate),
      );
      expect(again.answer).toEqual({
        success: true,
        id: 'tpl-teammate',
        name: 'counts changed by the teammate',
        replaced: true,
      });
      expect(await again.saved()).toEqual([
        expect.objectContaining({ id: 'tpl-teammate', name: 'counts changed by the teammate' }),
      ]);
    });

    it('saves a file exported from a built-in template under an id of its own, never the built-in’s', async () => {
      const { answer } = await importing(
        seedTemplateFileText({
          ...validSeedTemplate(),
          id: 'prebuilt-crm-starter',
        } as unknown as SeedTemplate),
      );
      expect(answer).toMatchObject({ success: true, replaced: false });
      expect(answer['id']).not.toBe('prebuilt-crm-starter');
      expect(String(answer['id']).startsWith('prebuilt-')).toBe(false);
    });

    it('refuses a file a seed run would refuse, saying where, and saves nothing', async () => {
      const template = validSeedTemplate();
      (template.objects as Array<Record<string, unknown>>)[0]!.objectApiName = "Account' OR '1'='1";
      const { answer, saved } = await importing(JSON.stringify(template));
      expect(answer).toEqual({
        success: false,
        issues: [expect.stringMatching(/^objects\.0\.objectApiName: /)],
      });
      expect(await saved()).toEqual([]);
    });

    it('refuses a file that is not JSON, or holds no objects', async () => {
      expect((await importing('{')).answer).toEqual({
        success: false,
        issues: ['the file is not JSON'],
      });
      expect((await importing('{"name":"x"}')).answer).toEqual({
        success: false,
        issues: ['the file holds no objects: it is not a seed template'],
      });
    });
  });

  describe('payload validation', () => {
    it('rejects seed:execute with an injection-shaped objectApiName before touching the org', async () => {
      const template = validSeedTemplate();
      (template.objects as Array<Record<string, unknown>>)[0].objectApiName = "Account' OR '1'='1";

      const msg = inboundRequest({
        id: 'bad-seed',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', template },
      } as BaseMessage);

      const result = await handler.handle(msg);
      expect(result).toBe(true);
      expect(mockGetConn).not.toHaveBeenCalled();

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as {
        type: string;
        payload: { code: string };
      };
      expect(errMsg.type).toBe('seed:error');
      expect(errMsg.payload.code).toBe('INVALID_PAYLOAD');
    });

    it('rejects seed:execute with absurd recordCount', async () => {
      const template = validSeedTemplate();
      (template.objects as Array<Record<string, unknown>>)[0].recordCount = 99_000_000;

      const msg = inboundRequest({
        id: 'bad-seed-2',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', template },
      } as BaseMessage);

      await handler.handle(msg);
      expect(mockGetConn).not.toHaveBeenCalled();

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as {
        payload: { code: string };
      };
      expect(errMsg.payload.code).toBe('INVALID_PAYLOAD');
    });
  });

  describe('relations', () => {
    /** Accounts and contacts, the contacts spread over accounts as `relation` says. */
    function templateWith(relation: Record<string, unknown>): Record<string, unknown> {
      const template = validSeedTemplate();
      template.objects = [
        {
          objectApiName: 'Account',
          recordCount: 5,
          batchSize: 200,
          insertOrder: 0,
          excludedFields: [],
          fieldRules: [{ fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'A' } }],
        },
        {
          objectApiName: 'Contact',
          recordCount: 15,
          batchSize: 200,
          insertOrder: 1,
          excludedFields: [],
          fieldRules: [
            { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Doe' } },
          ],
        },
      ];
      template.relations = [relation];
      return template;
    }

    const contactsUnderExistingAccounts = {
      childObject: 'Contact',
      lookupField: 'AccountId',
      parentObject: 'Account',
      parents: { kind: 'existing', where: "Industry = 'Energy'", limit: 10 },
      distribution: { mode: 'perParent', count: 3 },
    };

    /** The orchestrator deps and template of one seed:execute carrying `template`. */
    async function run(
      template: Record<string, unknown>,
      conn: Record<string, unknown> = {},
    ): Promise<{
      seedDeps?: {
        readExistingParentIds?: (o: string, w: string | undefined, l: number) => Promise<string[]>;
      };
      template?: { relations?: unknown[] };
    }> {
      const seen: Awaited<ReturnType<typeof run>> = {};
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn((seedDeps) => {
          seen.seedDeps = seedDeps;
          return {
            execute: vi.fn(async (sent) => {
              seen.template = sent;
              return seedResult(15);
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue(conn as never);
      await handler.handle(
        inboundRequest({
          id: 'seed-relations',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template },
        }),
      );
      return seen;
    }

    /** The seed:error the handler posted, if any. */
    function refusal(): { code: string; message: string } | undefined {
      const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        (call) => call[0] as { type: string; payload: { code: string; message: string } },
      );
      return posted.find((m) => m.type === 'seed:error')?.payload;
    }

    it('hands the relations of the template to the run', async () => {
      const seen = await run(templateWith(contactsUnderExistingAccounts));

      expect(seen.template?.relations).toEqual([contactsUnderExistingAccounts]);
      expect(refusal()).toBeUndefined();
    });

    it('reads the parents a relation draws from the org it seeds', async () => {
      const query = vi.fn(async () => ({
        records: [{ Id: '001000000000001AAA' }, { Id: '001000000000002AAA' }],
        done: true,
        totalSize: 2,
      }));
      const seen = await run(templateWith(contactsUnderExistingAccounts), { query });

      const ids = await seen.seedDeps?.readExistingParentIds?.(
        'Account',
        "Industry = 'Energy'",
        10,
      );

      expect(query).toHaveBeenCalledWith(
        "SELECT Id FROM Account WHERE Industry = 'Energy' LIMIT 10",
      );
      expect(ids).toEqual(['001000000000001AAA', '001000000000002AAA']);
    });

    it('hands the run a reader of the records a relation names by id, and of the key prefix of their object', async () => {
      const query = vi.fn(async () => ({
        records: [{ Id: '001000000000001AAA' }],
        done: true,
        totalSize: 1,
      }));
      const describe = vi.fn(async () => ({ fields: [], keyPrefix: '001' }));
      const relation = {
        ...contactsUnderExistingAccounts,
        parents: { kind: 'records', ids: ['001000000000001AAA'] },
      };
      const seen = (await run(templateWith(relation), { query, describe })) as {
        seedDeps?: {
          readPresentParentIds?: (o: string, ids: readonly string[]) => Promise<string[]>;
          describeKeyPrefix?: (o: string) => Promise<string | undefined>;
        };
        template?: { relations?: unknown[] };
      };

      expect(seen.template?.relations).toEqual([relation]);
      expect(
        await seen.seedDeps?.readPresentParentIds?.('Account', ['001000000000001AAA']),
      ).toEqual(['001000000000001AAA']);
      expect(query).toHaveBeenCalledWith(
        "SELECT Id FROM Account WHERE Id IN ('001000000000001AAA')",
      );
      expect(await seen.seedDeps?.describeKeyPrefix?.('Account')).toBe('001');
    });

    it('refuses a relation naming parents by what is not a record id, before touching the org', async () => {
      await run(
        templateWith({
          ...contactsUnderExistingAccounts,
          parents: { kind: 'records', ids: ["001' OR Name != '"] },
        }),
      );

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(refusal()?.code).toBe('INVALID_PAYLOAD');
    });

    it('refuses a relation whose filter goes on past the filter, before touching the org', async () => {
      await run(
        templateWith({
          ...contactsUnderExistingAccounts,
          parents: { kind: 'existing', where: 'Id != null LIMIT 1', limit: 10 },
        }),
      );

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(refusal()?.code).toBe('INVALID_PAYLOAD');
    });

    it('refuses a relation naming a field that is not an API name, before touching the org', async () => {
      await run(
        templateWith({ ...contactsUnderExistingAccounts, lookupField: "AccountId' OR '1'='1" }),
      );

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(refusal()?.code).toBe('INVALID_PAYLOAD');
    });

    it('refuses a relation reading parents from the org without a bound', async () => {
      await run(
        templateWith({
          ...contactsUnderExistingAccounts,
          parents: { kind: 'existing', where: "Industry = 'Energy'" },
        }),
      );

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(refusal()?.code).toBe('INVALID_PAYLOAD');
    });
  });

  describe('live operation tracker', () => {
    it('registers the operation and marks it failed when execution fails', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);

      // Connection succeeds but executeSeed throws: no composition-root
      // services are injected in this test setup.
      mockGetConn.mockResolvedValue({} as never);

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'seed-live-1',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });

      await handler.handle(msg);

      const ops = tracker.getAll();
      expect(ops).toHaveLength(1);
      expect(ops[0].module).toBe('seed');
      expect(ops[0].status).toBe('failed');
      expect(ops[0].error).toContain('composition-root services not injected');
      // Planned total comes from the template's recordCount (5 in validSeedTemplate).
      expect(ops[0].totalRecords).toBe(5);
      tracker.dispose();
    });

    it('registers the operation and completes it on success', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);

      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({
          execute: vi.fn().mockResolvedValue(seedResult(2)),
        })),
      } as unknown as HandlerDeps['services'];

      mockGetConn.mockResolvedValue({} as never);

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'seed-live-2',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });

      await handler.handle(msg);

      const ops = tracker.getAll();
      expect(ops).toHaveLength(1);
      expect(ops[0].module).toBe('seed');
      expect(ops[0].status).toBe('completed');
      expect(ops[0].percentage).toBe(100);
      tracker.dispose();
    });

    it('lists a seed the org refused part of as partial', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);

      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({
          execute: vi.fn().mockResolvedValue({ ...seedResult(2), status: 'partial' }),
        })),
      } as unknown as HandlerDeps['services'];

      mockGetConn.mockResolvedValue({} as never);

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'seed-live-partial',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });

      await handler.handle(msg);

      expect(tracker.getAll()).toEqual([
        expect.objectContaining({ module: 'seed', status: 'partial' }),
      ]);
      tracker.dispose();
    });

    it('does NOT register a refused dry run', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);

      mockGetConn.mockResolvedValue({} as never);

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'seed-live-dry',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: true,
        },
      });

      await handler.handle(msg);

      expect(tracker.getAll()).toHaveLength(0);
      tracker.dispose();
    });
  });

  describe('offline handling (no auto-replay)', () => {
    function wireOfflineManager(): OfflineManager {
      const offlineManager = new OfflineManager(deps.configStore);
      deps.infraServices = {
        performanceTracker: undefined,
        // What a bare connection leaves unread of the org's automation is asked.
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
        offlineManager,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      return offlineManager;
    }

    function lastOperationFailedPayload(): Record<string, unknown> | undefined {
      const calls = vi.mocked(deps.broker.postToWebview).mock.calls;
      const failed = calls
        .map((c) => c[0] as { type: string; payload?: Record<string, unknown> })
        .filter((m) => m.type === 'operation:failed');
      return failed.at(-1)?.payload;
    }

    it('does NOT enqueue on network error — the failure payload carries a manual-retry hint', async () => {
      const offlineManager = wireOfflineManager();

      mockGetConn.mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), {
          code: 'ECONNREFUSED',
        }),
      );

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'seed-offline-1',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });

      await handler.handle(msg);

      // Seeds are inserts: auto-replay could duplicate records, so nothing is
      // queued — the user re-runs the template manually.
      expect(offlineManager.getQueueSize()).toBe(0);

      const payload = lastOperationFailedPayload();
      expect(payload).toBeDefined();
      expect(payload?.offlineReplayAvailable).toBe(false);
      expect(String(payload?.retryHint)).toContain('manually');
      expect(String(payload?.error)).toContain('ECONNREFUSED');
    });

    it('does NOT enqueue (and no hint) when the failure is a Salesforce API error', async () => {
      const offlineManager = wireOfflineManager();

      mockGetConn.mockRejectedValue(new Error('STORAGE_LIMIT_EXCEEDED: org is full'));

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'seed-offline-2',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });

      await handler.handle(msg);

      expect(offlineManager.getQueueSize()).toBe(0);

      const payload = lastOperationFailedPayload();
      expect(payload).toBeDefined();
      expect(payload?.offlineReplayAvailable).toBeUndefined();
      expect(payload?.retryHint).toBeUndefined();
    });
  });

  describe('seed:error channel', () => {
    function postedMessages(): Array<BaseMessage & { payload?: Record<string, unknown> }> {
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      return postToWebview.mock.calls.map((c) => c[0]);
    }

    function executeMsg(id: string): InboundRequest & {
      payload: {
        orgId: string;
        template: Record<string, unknown>;
        dryRun: boolean;
      };
    } {
      return inboundRequest({
        id,
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });
    }

    it('emits seed:error with the retryHint on a pre-flight network failure', async () => {
      mockGetConn.mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), {
          code: 'ECONNREFUSED',
        }),
      );

      await handler.handle(executeMsg('seed-err-1'));

      // useBridgeMutation only settles on seed:execute:response / seed:error —
      // without this message the user stared at the 120 s timeout.
      const seedErrors = postedMessages().filter((m) => m.type === 'seed:error');
      expect(seedErrors).toHaveLength(1);
      expect(seedErrors[0].payload?.message).toContain('ECONNREFUSED');
      expect(String(seedErrors[0].payload?.retryHint)).toContain('manually');
      expect(seedErrors[0].payload?.offlineReplayAvailable).toBe(false);
      // The operation:failed lifecycle message is preserved alongside.
      expect(postedMessages().filter((m) => m.type === 'operation:failed')).toHaveLength(1);
      // And no fake success response.
      expect(postedMessages().filter((m) => m.type === 'seed:execute:response')).toHaveLength(0);
    });

    it('emits seed:error exactly once on an execution failure (no hint for API errors)', async () => {
      // Connection succeeds but executeSeed throws: no composition-root
      // services are injected in this test setup.
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(executeMsg('seed-err-2'));

      const seedErrors = postedMessages().filter((m) => m.type === 'seed:error');
      expect(seedErrors).toHaveLength(1);
      expect(seedErrors[0].payload?.message).toContain('composition-root services not injected');
      expect(seedErrors[0].payload?.retryHint).toBeUndefined();
      expect(postedMessages().filter((m) => m.type === 'operation:failed')).toHaveLength(1);
    });

    it('emits seed:error with the retryHint when the orchestrator hits a network error', async () => {
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({
          execute: vi.fn().mockRejectedValue(
            Object.assign(new Error('connect ETIMEDOUT 10.0.0.1:443'), {
              code: 'ETIMEDOUT',
            }),
          ),
        })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(executeMsg('seed-err-3'));

      const seedErrors = postedMessages().filter((m) => m.type === 'seed:error');
      expect(seedErrors).toHaveLength(1);
      expect(seedErrors[0].payload?.message).toContain('ETIMEDOUT');
      expect(String(seedErrors[0].payload?.retryHint)).toContain('manually');
    });

    it('emits seed:error (correlated) when the user declines the production confirmation', async () => {
      const confirmIfNeeded = vi.fn().mockResolvedValue(false);
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: true,
            impactSummary: 'writes to production',
          }),
          confirmIfNeeded,
        },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(executeMsg('seed-err-4'));

      // The confirmation was requested and refused.
      expect(confirmIfNeeded).toHaveBeenCalledTimes(1);

      // useBridgeMutation only settles on seed:execute:response / seed:error —
      // without this message the declined confirmation spun for 120 s.
      const seedErrors = postedMessages().filter((m) => m.type === 'seed:error');
      expect(seedErrors).toHaveLength(1);
      expect(seedErrors[0].payload?.message).toBe(
        'Operation cancelled by user (confirmation declined).',
      );
      expect(seedErrors[0].payload?.retryable).toBe(false);
      expect(seedErrors[0].correlationId).toBe('seed-err-4');
      // The operation:failed lifecycle message is preserved alongside.
      const opFailed = postedMessages().filter((m) => m.type === 'operation:failed');
      expect(opFailed).toHaveLength(1);
      expect(opFailed[0].payload?.retryable).toBe(false);
      // No fake success response, and the background execution never started.
      expect(postedMessages().filter((m) => m.type === 'seed:execute:response')).toHaveLength(0);
      expect(postedMessages().filter((m) => m.type === 'operation:started')).toHaveLength(0);
    });
  });

  describe('background operation registry status', () => {
    it('marks the operation failed (not completed) when execution fails', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);

      // Connection succeeds but executeSeed throws (no services injected).
      mockGetConn.mockResolvedValue({} as never);

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'seed-reg-1',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });

      await handler.handle(msg);

      // The seed operationId is the request id, as for sync — read it from the
      // operation:started lifecycle message all the same.
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const started = postToWebview.mock.calls
        .map((c) => c[0] as BaseMessage & { payload?: { operationId?: string } })
        .find((m) => m.type === 'operation:started');
      const operationId = started?.payload?.operationId;
      expect(operationId).toBeDefined();

      // executeSeed resolves a { status: 'failure' } result (same contract as
      // executeSync) — the registry must surface 'failed', never a lying
      // 'completed' + "seed completed" notification.
      await vi.waitFor(() => expect(registry.get(operationId!)?.status).toBe('failed'));
      registry.dispose();
    });

    it('reports a run that wrote nothing as failed, everywhere a run is shown', async () => {
      // The orchestrator answers a refused template, or one whose every record
      // the org turned down, with a failure-status result. It was announced as
      // completed: Live Operations listed it done, "seed completed" popped up,
      // and Home showed a success.
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      const refused: SeedExecutionResult = {
        ...seedResult(0),
        objectResults: [
          {
            objectApiName: 'Account',
            recordsCreated: 0,
            recordsFailed: 2,
            createdIds: [],
            errors: ['REQUIRED_FIELD_MISSING: Name', 'REQUIRED_FIELD_MISSING: Name'],
          },
        ],
        totalRecordsFailed: 2,
      };
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({ execute: vi.fn().mockResolvedValue(refused) })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(
        inboundRequest({
          id: 'seed-reg-nothing',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        }),
      );

      await vi.waitFor(() => expect(registry.get('seed-reg-nothing')?.status).toBe('failed'));
      const live = tracker.getAll().find((op) => op.operationId === 'seed-reg-nothing');
      expect(live?.status).toBe('failed');
      const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0] as BaseMessage & { payload?: Record<string, unknown> },
      );
      const completed = posted.find((m) => m.type === 'operation:completed');
      expect(completed?.payload?.result).toEqual({ status: 'failure', totalRecords: 0 });
      // The page still gets the result, with what each object was refused for.
      expect(posted.some((m) => m.type === 'seed:execute:response')).toBe(true);
      registry.dispose();
      tracker.dispose();
    });

    it('reports a run that wrote part of its records as partial', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({
          execute: vi
            .fn()
            .mockResolvedValue({ ...seedResult(1), status: 'partial', totalRecordsFailed: 1 }),
        })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(
        inboundRequest({
          id: 'seed-reg-partial',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        }),
      );

      await vi.waitFor(() => expect(registry.get('seed-reg-partial')?.status).toBe('completed'));
      const completed = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map((c) => c[0] as BaseMessage & { payload?: Record<string, unknown> })
        .find((m) => m.type === 'operation:completed');
      expect(completed?.payload?.result).toEqual({ status: 'partial', totalRecords: 1 });
      registry.dispose();
    });

    it('still marks the operation completed on success', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);

      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({
          execute: vi.fn().mockResolvedValue(seedResult(1)),
        })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);

      const msg: InboundRequest & {
        payload: {
          orgId: string;
          template: Record<string, unknown>;
          dryRun: boolean;
        };
      } = inboundRequest({
        id: 'seed-reg-2',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          template: validSeedTemplate(),
          dryRun: false,
        },
      });

      await handler.handle(msg);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const started = postToWebview.mock.calls
        .map((c) => c[0] as BaseMessage & { payload?: { operationId?: string } })
        .find((m) => m.type === 'operation:started');
      const operationId = started?.payload?.operationId;
      expect(operationId).toBeDefined();

      await vi.waitFor(() => expect(registry.get(operationId!)?.status).toBe('completed'));
      registry.dispose();
    });
  });

  describe('a seed a cancel stopped', () => {
    /** Settles once the signal is aborted, at once when it already is. */
    function whenAborted(signal: AbortSignal): Promise<void> {
      if (signal.aborted) return Promise.resolve();
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve()));
    }

    /** What the orchestrator answers for a run stopped after its first object. */
    const stoppedAfterAccount: SeedExecutionResult = {
      ...seedResult(5),
      status: 'partial',
      cancelled: true,
    };

    /** An orchestrator that runs until the cancel, then does what `onCancel` says. */
    function orchestratorUntilTheCancel(onCancel: () => unknown): {
      signal: () => AbortSignal | undefined;
    } {
      let handed: AbortSignal | undefined;
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn((seedDeps: { signal?: AbortSignal }) => {
          handed = seedDeps.signal;
          return {
            execute: vi.fn(async () => {
              if (!handed) throw new Error('the run was handed no signal');
              await whenAborted(handed);
              return onCancel();
            }),
          };
        }),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);
      return { signal: () => handed };
    }

    function posted(): Array<BaseMessage & { payload: Record<string, unknown> }> {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> });
    }

    /** The `operation:*` messages that ended the run: completed or failed. */
    function runEnds(): Array<BaseMessage & { payload: Record<string, unknown> }> {
      return posted().filter(
        (m) => m.type === 'operation:completed' || m.type === 'operation:failed',
      );
    }

    function startSeed(id: string): Promise<boolean> {
      return handler.handle(
        inboundRequest({
          id,
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        }),
      );
    }

    it('says its run is running while it writes, under the id its creations are kept by, and not once it ended', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      let runId: string | undefined;
      let whileWriting: boolean | undefined;
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({
          execute: vi.fn(async (_template: unknown, _org: string, id: string) => {
            runId = id;
            whileWriting = handler.isRunning(id);
            return seedResult(1);
          }),
        })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);

      await startSeed('seed-running');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      expect(whileWriting).toBe(true);
      expect(handler.isRunning(runId ?? '')).toBe(false);
    });

    it('hands the orchestrator the signal a Cancel from the Seed page aborts', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      const run = orchestratorUntilTheCancel(() => stoppedAfterAccount);

      await startSeed('seed-cancel-signal');
      await vi.waitFor(() => expect(run.signal()).toBeDefined());
      expect(run.signal()?.aborted).toBe(false);

      // What execution:abort does with the id the Seed page sends.
      registry.abort('seed-cancel-signal');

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

      await startSeed('seed-cancel-ends');
      registry.abort('seed-cancel-ends');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      // What the recent operations and Home read: aborted, with the records
      // it did create, never the status of the objects it reached.
      expect(runEnds()[0]).toMatchObject({
        type: 'operation:completed',
        payload: { operationId: 'seed-cancel-ends', result: { aborted: true, totalRecords: 5 } },
      });
      expect(registry.get('seed-cancel-ends')?.status).toBe('aborted');
      expect(registryEvents).toEqual(['started', 'aborted']);
      expect(tracker.get('seed-cancel-ends')).toMatchObject({
        status: 'cancelled',
        atEnd: { records: 5 },
      });
      // No bar at 100% for a run that stopped.
      expect(posted().some((m) => m.payload.currentStep === 'Seed complete')).toBe(false);
      // The page still hears what was inserted before the stop, and the audit
      // trail keeps it: those records stay in the org.
      expect(posted().find((m) => m.type === 'seed:execute:response')?.payload).toMatchObject({
        cancelled: true,
        totalRecordsCreated: 5,
      });
      // Cancelled, as a Sync run the user stopped: partial read as a seed the
      // org had refused records of.
      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          operationId: 'seed-cancel-ends',
          outcome: 'cancelled',
          objects: [expect.objectContaining({ objectApiName: 'Account', created: 5 })],
        }),
      ]);
      tracker.dispose();
    });

    it('records a seed stopped before its first record as stopped, under the code of a cancel', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      orchestratorUntilTheCancel(() => ({ ...seedResult(0), status: 'partial', cancelled: true }));

      await startSeed('seed-cancel-early');
      registry.abort('seed-cancel-early');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          operationId: 'seed-cancel-early',
          outcome: 'stopped',
          details: expect.objectContaining({ code: 'RUN_CANCELLED' }),
        }),
      ]);
    });

    /** A seed that ends as `result` with no cancel, its run file refusing every line as `refusal` says. */
    function seedItsFileStops(
      result: SeedExecutionResult,
      refusal: string,
      callBroke = false,
    ): LiveOperationTracker {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      handler.setRunCreations({
        recorder: () => ({
          note: () => undefined,
          sending: () => undefined,
          answered: () => undefined,
          unwritten: async () => refusal,
          callBroke: () => callBroke,
          end: async () => undefined,
        }),
      } as unknown as Parameters<typeof handler.setRunCreations>[0]);
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({ execute: vi.fn(async () => result) })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);
      return tracker;
    }

    it('lists a seed its own file stopped, no cancel asked for, as partial with why, and records it so', async () => {
      const registry = new BackgroundOperationRegistry();
      const registryEvents: string[] = [];
      registry.onEvent((_id, type) => registryEvents.push(type));
      handler.setRegistry(registry);
      const tracker = seedItsFileStops(stoppedAfterAccount, 'ENOSPC: no space left on device');

      await startSeed('seed-file-refused');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      // Nobody cancelled it: neither Home, Live Operations nor the registry says so.
      expect(runEnds()[0]).toMatchObject({
        type: 'operation:completed',
        payload: { result: { status: 'partial', totalRecords: 5 } },
      });
      expect(runEnds()[0].payload.result).not.toHaveProperty('aborted');
      expect(tracker.get('seed-file-refused')).toMatchObject({
        status: 'partial',
        error: withTheWayOut(
          "The run's file could not take the line of a call (ENOSPC: no space left on device): " +
            'the call was not sent, nor any after it, and the run stopped there.',
        ),
        atEnd: { records: 5 },
      });
      await vi.waitFor(() => expect(registry.get('seed-file-refused')?.status).toBe('completed'));
      expect(registryEvents).not.toContain('aborted');
      expect(posted().some((m) => m.payload.currentStep === 'Seed complete')).toBe(false);
      tracker.dispose();
      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          operationId: 'seed-file-refused',
          outcome: 'partial',
          details: expect.objectContaining({ code: 'RUN_FILE_UNWRITTEN' }),
        }),
      ]);
    });

    it('lists as failed, with why, a seed its own file stopped before it wrote a record', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      const tracker = seedItsFileStops(
        { ...seedResult(0), status: 'partial', cancelled: true },
        'EACCES: permission denied',
      );

      await startSeed('seed-file-first');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      expect(runEnds()[0]).toMatchObject({
        type: 'operation:completed',
        payload: { result: { status: 'failure', totalRecords: 0 } },
      });
      expect(tracker.get('seed-file-first')).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('EACCES: permission denied'),
        atEnd: { records: 0 },
      });
      await vi.waitFor(() => expect(registry.get('seed-file-first')?.status).toBe('failed'));
      // The page is answered the same: it was told partial of a seed listed failed.
      expect(posted().find((m) => m.type === 'seed:execute:response')?.payload).toMatchObject({
        status: 'failure',
        cancelled: true,
      });
      tracker.dispose();
    });

    it('lists as partial a seed its own file stopped after a call whose answer never came back, whose records the org may hold', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      const tracker = seedItsFileStops(
        { ...seedResult(0), status: 'failure', cancelled: true },
        'ENOSPC: no space left on device',
        true,
      );

      await startSeed('seed-answer-lost');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      expect(runEnds()[0]).toMatchObject({ payload: { result: { status: 'partial' } } });
      expect(tracker.get('seed-answer-lost')).toMatchObject({ status: 'partial' });
      expect(posted().find((m) => m.type === 'seed:execute:response')?.payload).toMatchObject({
        status: 'partial',
      });
      await vi.waitFor(() => expect(registry.get('seed-answer-lost')?.status).toBe('completed'));
      tracker.dispose();
    });

    it('still ends as failed when the run fails while the cancel is pending', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      orchestratorUntilTheCancel(() => {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      });

      await startSeed('seed-cancel-fails');
      registry.abort('seed-cancel-fails');
      await vi.waitFor(() => expect(runEnds()).toHaveLength(1));

      expect(runEnds()[0]).toMatchObject({
        type: 'operation:failed',
        payload: {
          operationId: 'seed-cancel-fails',
          error: 'INVALID_SESSION_ID: Session expired or invalid',
        },
      });
    });
  });

  describe('seed:execute response and progress', () => {
    function postedMessages(): Array<BaseMessage & { payload?: Record<string, unknown> }> {
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      return postToWebview.mock.calls.map((c) => c[0]);
    }

    function runWith(
      execute: (
        seedDeps: { onProgress?: (event: Record<string, unknown>) => void },
        runId: string,
      ) => unknown,
    ): Promise<boolean> {
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn((seedDeps) => ({
          execute: vi.fn(async (_template: unknown, _orgId: string, runId: string) =>
            execute(seedDeps, runId),
          ),
        })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);
      return handler.handle(
        inboundRequest({
          id: 'seed-size-1',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        }),
      );
    }

    it('caps the created ids and errors posted per object, keeping the counts and flagging the cut', async () => {
      const createdIds = Array.from(
        { length: 5000 },
        (_, i) => `003${String(i).padStart(12, '0')}`,
      );
      await runWith(() => ({
        templateId: 'tpl-1',
        operationId: 'op-1',
        status: 'partial',
        objectResults: [
          {
            objectApiName: 'Contact',
            recordsCreated: 5000,
            recordsFailed: 2,
            createdIds,
            errors: ['REQUIRED_FIELD_MISSING', 'REQUIRED_FIELD_MISSING'],
          },
        ],
        totalRecordsCreated: 5000,
        totalRecordsFailed: 2,
        duration: 10,
        timestamp: '2026-01-01T00:00:00.000Z',
      }));

      const response = postedMessages().find((m) => m.type === 'seed:execute:response');
      const objectResult = (
        response?.payload?.objectResults as Array<Record<string, unknown>> | undefined
      )?.[0];
      expect(objectResult?.createdIds).toEqual(createdIds.slice(0, 1000));
      expect(objectResult?.recordsCreated).toBe(5000);
      expect(objectResult?.errors).toHaveLength(2);
      expect(objectResult?.truncated).toBe(true);
      expect(response?.payload?.totalRecordsCreated).toBe(5000);
    });

    it('keeps every id the run created for its removal, not the thousand the page gets', async () => {
      // A removal of the cut list would leave four thousand seeded contacts
      // in the org with nothing to tell them from the org's own.
      const storage = mkdtempSync(join(tmpdir(), 'sandforge-seed-kept-'));
      const runs = nodeSeedRunCreations(storage);
      handler.setRunCreations(runs);
      const createdIds = Array.from(
        { length: 5000 },
        (_, i) => `003${String(i).padStart(12, '0')}`,
      );
      await runWith((_seedDeps, runId) => ({
        templateId: 'tpl-1',
        operationId: runId,
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Contact',
            recordsCreated: 5000,
            recordsFailed: 0,
            createdIds,
            errors: [],
          },
        ],
        totalRecordsCreated: 5000,
        totalRecordsFailed: 0,
        duration: 10,
        timestamp: '2026-01-01T00:00:00.000Z',
      }));

      // Read back by a store over the same storage, as after a reload, under
      // the id the page's removal names.
      const response = postedMessages().find((m) => m.type === 'seed:execute:response');
      const kept = await nodeSeedRunCreations(storage).get(String(response?.payload?.operationId));
      rmSync(storage, { recursive: true, force: true });
      expect(kept?.targetOrgId).toBe('org-1');
      expect(kept?.created).toEqual([{ objectApiName: 'Contact', ids: createdIds }]);
    });

    it('keeps what a run inserted as each insert returns, so a run whose window closed under it stays removable', async () => {
      // Kept once the run ended, a seed whose window closed part way left the
      // records it had inserted with nothing to take them back from.
      const storage = mkdtempSync(join(tmpdir(), 'sandforge-seed-kept-'));
      handler.setRunCreations(nodeSeedRunCreations(storage));
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      const create = vi.fn(async (batch: unknown[]) =>
        batch.map((_, i) => ({ success: true, id: `001${String(i + 1).padStart(12, '0')}` })),
      );
      mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);
      let ran: string | undefined;
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn((seedDeps: SeedOrchestratorDependencies) => ({
          execute: vi.fn(async (_template: unknown, _orgId: string, runId: string) => {
            await seedDeps.insert('org-1', 'Account', [{ Name: 'a' }, { Name: 'b' }], 200);
            ran = runId;
            // The window closes here: the run never ends.
            return new Promise<SeedExecutionResult>(() => undefined);
          }),
        })),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'seed-window-closed',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        }),
      );
      await vi.waitFor(() => expect(ran).toBeDefined());

      // What the next window reads, over the same storage.
      await vi.waitFor(async () =>
        expect(await nodeSeedRunCreations(storage).list()).toHaveLength(1),
      );
      const [kept] = await nodeSeedRunCreations(storage).list();
      registry.dispose();
      rmSync(storage, { recursive: true, force: true });
      expect(kept.runId).toBe(ran);
      expect(kept.targetOrgId).toBe('org-1');
      expect(kept.end).toBeUndefined();
      expect(kept.created).toEqual([
        { objectApiName: 'Account', ids: ['001000000000001', '001000000000002'] },
      ]);
    });

    it('is noted by the id of its file, for its own removal from a terminal', async () => {
      // Noted by its operation's id alone, the removal of the run by its file
      // took it for another run of the extension beside it, and left what
      // came late.
      const org = '00D000000000084AAA';
      const storage = mkdtempSync(join(tmpdir(), 'sandforge-seed-kept-'));
      handler.setRunCreations(nodeSeedRunCreations(storage));
      const create = vi.fn(async (batch: unknown[]) =>
        batch.map((_, i) => ({ success: true, id: `003${String(i + 1).padStart(12, '0')}` })),
      );
      mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn((seedDeps: SeedOrchestratorDependencies) => ({
          execute: vi.fn(async () => {
            await seedDeps.insert(org, 'Contact', [{ LastName: 'a' }], 200);
            throw new Error('socket hang up');
          }),
        })),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'seed-noted',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: org, template: validSeedTemplate(), dryRun: false },
        }),
      );

      const [kept] = await nodeSeedRunCreations(storage).list();
      rmSync(storage, { recursive: true, force: true });
      expect(runsNotedIn(org)).toEqual([
        expect.objectContaining({ id: kept.runId, action: 'seed_execute', ended: true }),
      ]);
    });

    it('keeps what each call of an insert created as it answers, when the window closes during the insert', async () => {
      // An object a duplicate rule sends through REST goes in many calls of
      // one insert: kept once the insert returned, a window closed during it
      // kept none of the calls already answered.
      const storage = mkdtempSync(join(tmpdir(), 'sandforge-seed-kept-'));
      handler.setRunCreations(nodeSeedRunCreations(storage));
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      let calls = 0;
      const create = vi.fn(async (batch: unknown[]) => {
        calls++;
        // The window closes during the second call: it never answers.
        if (calls === 2) return new Promise(() => undefined);
        return batch.map((_, i) => ({
          success: true,
          id: `001${String(i + 1).padStart(12, '0')}`,
        }));
      });
      mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn((seedDeps: SeedOrchestratorDependencies) => ({
          execute: vi.fn(async () => {
            await seedDeps.insert(
              'org-1',
              'Account',
              [{ Name: 'a' }, { Name: 'b' }, { Name: 'c' }],
              2,
            );
            return new Promise<SeedExecutionResult>(() => undefined);
          }),
        })),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'seed-closed-mid-insert',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        }),
      );
      await vi.waitFor(() => expect(calls).toBe(2));

      await vi.waitFor(async () =>
        expect(await nodeSeedRunCreations(storage).list()).toHaveLength(1),
      );
      const [kept] = await nodeSeedRunCreations(storage).list();
      registry.dispose();
      rmSync(storage, { recursive: true, force: true });
      expect(kept.end).toBeUndefined();
      expect(kept.created).toEqual([
        { objectApiName: 'Account', ids: ['001000000000001', '001000000000002'] },
      ]);
    });

    it('keeps what a run inserted before it threw, ended as failed', async () => {
      const storage = mkdtempSync(join(tmpdir(), 'sandforge-seed-kept-'));
      handler.setRunCreations(nodeSeedRunCreations(storage));
      const create = vi.fn(async (batch: unknown[]) =>
        batch.map((_, i) => ({ success: true, id: `003${String(i + 1).padStart(12, '0')}` })),
      );
      mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn((seedDeps: SeedOrchestratorDependencies) => ({
          execute: vi.fn(async () => {
            await seedDeps.insert('org-1', 'Contact', [{ LastName: 'a' }], 200);
            throw new Error('socket hang up');
          }),
        })),
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'seed-threw',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        }),
      );

      const [kept] = await nodeSeedRunCreations(storage).list();
      rmSync(storage, { recursive: true, force: true });
      expect(kept?.end).toMatchObject({ status: 'failure' });
      expect(kept?.created).toEqual([{ objectApiName: 'Contact', ids: ['003000000000001'] }]);
      expect(postedMessages().some((m) => m.type === 'seed:error')).toBe(true);
    });

    it('does not flag an object whose ids all fit', async () => {
      await runWith(() => ({
        templateId: 'tpl-1',
        operationId: 'op-1',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Contact',
            recordsCreated: 1,
            recordsFailed: 0,
            createdIds: ['003000000000001'],
            errors: [],
          },
        ],
        totalRecordsCreated: 1,
        totalRecordsFailed: 0,
        duration: 10,
        timestamp: '2026-01-01T00:00:00.000Z',
      }));

      const response = postedMessages().find((m) => m.type === 'seed:execute:response');
      const objectResult = (
        response?.payload?.objectResults as Array<Record<string, unknown>> | undefined
      )?.[0];
      expect(objectResult).toEqual({
        objectApiName: 'Contact',
        recordsCreated: 1,
        recordsFailed: 0,
        createdIds: ['003000000000001'],
        errors: [],
      });
    });

    it('completes with the records the run created, not zero', async () => {
      const update = vi.fn();
      deps.infraServices = {
        performanceTracker: { start: vi.fn(), update, complete: vi.fn() },
        // What a bare connection leaves unread of the org's automation is asked.
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await runWith(() => ({
        templateId: 'tpl-1',
        operationId: 'op-1',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Contact',
            recordsCreated: 3,
            recordsFailed: 0,
            createdIds: ['003000000000001', '003000000000002', '003000000000003'],
            errors: [],
          },
        ],
        totalRecordsCreated: 3,
        totalRecordsFailed: 0,
        duration: 10,
        timestamp: '2026-01-01T00:00:00.000Z',
      }));

      const completed = postedMessages().find((m) => m.type === 'operation:completed');
      expect(completed?.payload?.result).toEqual({ status: 'success', totalRecords: 3 });
      expect(update).toHaveBeenCalledWith(expect.any(String), 3, 1);
    });

    it('relays each object the orchestrator reaches as operation:progress', async () => {
      await runWith((seedDeps) => {
        seedDeps.onProgress?.({
          objectApiName: 'Contact',
          processedRecords: 40,
          totalRecords: 100,
          percentage: 40,
        });
        return { objectResults: [], totalRecordsCreated: 0 };
      });

      const progress = postedMessages()
        .filter((m) => m.type === 'operation:progress')
        .map((m) => m.payload);
      expect(progress).toContainEqual(
        expect.objectContaining({
          percentage: 40,
          processedRecords: 40,
          totalRecords: 100,
          currentStep: 'Insert Contact',
        }),
      );
    });
  });

  describe('audit trail', () => {
    function seedExecute(id: string): InboundRequest {
      return inboundRequest({
        id,
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
      });
    }

    function orchestratorAnswers(execute: () => Promise<unknown>): void {
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({ execute: vi.fn(execute) })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);
    }

    it('records a finished seed once: what it created and lost per object, from the template', async () => {
      orchestratorAnswers(async () => ({
        ...seedResult(4),
        status: 'partial',
        objectResults: [
          {
            objectApiName: 'Account',
            recordsCreated: 4,
            recordsFailed: 1,
            createdIds: ['001000000000001'],
            errors: ['REQUIRED_FIELD_MISSING'],
          },
        ],
      }));

      await handler.handle(seedExecute('seed-audit-1'));

      const { entries } = new AuditTrailStore(deps.configStore).list();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: 'seed_execute',
        module: 'seed',
        operationId: 'seed-audit-1',
        orgId: 'org-1',
        outcome: 'partial',
        objects: [{ objectApiName: 'Account', created: 4, updated: 0, deleted: 0, failed: 1 }],
      });
      // Generated records came from the template, not from another org.
      const lineage = new LineageStore(deps.configStore).get('seed-audit-1');
      expect(lineage?.nodes[0]).toMatchObject({
        type: 'source',
        origin: 'generator',
        label: 'seed-from-ui',
      });
      expect(JSON.stringify(deps.configStore.get('audit:trail'))).not.toContain('001000000000001');
    });

    it('records a seed that threw as failed', async () => {
      orchestratorAnswers(async () => {
        throw new Error('INVALID_SESSION_ID');
      });

      await handler.handle(seedExecute('seed-audit-2'));

      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({ operationId: 'seed-audit-2', outcome: 'failure', objects: [] }),
      ]);
    });

    it('records a seed whose production confirmation was declined as stopped', async () => {
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        id: 'org-1',
        orgType: 'Production',
      });
      deps.infraServices = {
        productionGuard: new ProductionGuard({ requestConfirmation: async () => false }),
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      orchestratorAnswers(async () => seedResult(1));

      await handler.handle(seedExecute('seed-audit-3'));

      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({ outcome: 'stopped', guard: 'declined' }),
      ]);
    });
  });

  describe('a run the wizard sends, through the orchestrator the extension builds', () => {
    /** The createable fields of the org, by object: what its describe answers. */
    const ORG_FIELDS: Record<string, string[]> = {
      Account: ['Name', 'Phone', 'Description'],
      Contact: ['LastName', 'Email', 'AccountId'],
      Opportunity: ['Name', 'CloseDate', 'StageName', 'AccountId'],
    };

    /** A field as `seed:describe-object` reports it to the wizard. */
    function field(
      fieldApiName: string,
      type: string,
      extra: Partial<DescribedSeedField> = {},
    ): DescribedSeedField {
      return { fieldApiName, type, picklistValues: [], referenceTo: [], length: 0, ...extra };
    }

    /** An object as the wizard sends it when nobody changed a rule. */
    function wizardObject(
      objectApiName: string,
      fields: DescribedSeedField[],
      insertOrder: number,
    ): Record<string, unknown> {
      return {
        objectApiName,
        recordCount: 2,
        batchSize: 200,
        insertOrder,
        excludedFields: [],
        fieldRules: fields.map((f) => ({
          fieldApiName: f.fieldApiName,
          fieldType: f.type,
          ...describedFieldRule(f),
        })),
      };
    }

    /** Account, Contact and Opportunity with the rules their describes give. */
    function threeObjectTemplate(): Record<string, unknown> {
      return {
        ...validSeedTemplate(),
        objects: [
          wizardObject(
            'Account',
            [field('Name', 'string', { length: 255 }), field('Phone', 'phone', { length: 40 })],
            0,
          ),
          wizardObject(
            'Contact',
            [
              field('LastName', 'string', { length: 80 }),
              field('Email', 'email', { length: 80 }),
              field('AccountId', 'reference', { referenceTo: ['Account'], length: 18 }),
            ],
            1,
          ),
          wizardObject(
            'Opportunity',
            [
              field('Name', 'string', { length: 120 }),
              field('CloseDate', 'date'),
              field('StageName', 'picklist', { picklistValues: ['Prospecting'], length: 255 }),
            ],
            2,
          ),
        ],
      };
    }

    /**
     * An org that describes the fields above, answers each insert, refusing
     * every record of the objects `refused` names, and keeps what it was sent.
     */
    function fakeOrg(refused: readonly string[] = []) {
      const sent: Array<{ objectApiName: string; records: Record<string, unknown>[] }> = [];
      let ids = 0;
      const conn = {
        describe: vi.fn(async (objectApiName: string) => ({
          fields: (ORG_FIELDS[objectApiName] ?? []).map((name) => ({ name, createable: true })),
        })),
        sobject: vi.fn((objectApiName: string) => ({
          create: vi.fn(async (records: Record<string, unknown>[]) => {
            sent.push({ objectApiName, records });
            return records.map(() =>
              refused.includes(objectApiName)
                ? { success: false, errors: [{ message: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY' }] }
                : {
                    success: true,
                    id: `${objectApiName.slice(0, 3)}${String(++ids).padStart(12, '0')}`,
                  },
            );
          }),
        })),
      };
      return { conn, sent };
    }

    /**
     * Send `template` as the wizard does and return what the run answered. With
     * `partitioned`, the settings switch the partitioned path on for any size;
     * with `aiClient`, AI is on and AI rules ask that client.
     */
    async function run(
      template: Record<string, unknown>,
      conn: unknown,
      partitioned = false,
      aiClient?: unknown,
    ): Promise<SeedExecutionResult | undefined> {
      const settings: Record<string, unknown> = partitioned
        ? { 'grappe.enabled': true, 'grappe.autoActivateThreshold': 1 }
        : {};
      deps.services = {
        isAIEnabled: () => aiClient !== undefined,
        aiClient,
        getSandforgeSetting: vi.fn((key: string, fallback: unknown) =>
          key in settings ? settings[key] : fallback,
        ),
        seedOrchestrator: (seedDeps: SeedOrchestratorDependencies) =>
          new SeedOrchestrator(seedDeps),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue(conn as never);

      await handler.handle(
        inboundRequest({
          id: 'wizard-run',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template },
        }),
      );

      const response = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map((c) => c[0] as BaseMessage & { payload?: unknown })
        .find((m) => m.type === 'seed:execute:response');
      return response?.payload as SeedExecutionResult | undefined;
    }

    it('writes each of three objects nobody configured with the rules its describe gave', async () => {
      const org = fakeOrg();

      const result = await run(threeObjectTemplate(), org.conn);

      expect(result?.status).toBe('success');
      expect(org.sent.map((call) => call.objectApiName)).toEqual([
        'Account',
        'Contact',
        'Opportunity',
      ]);
      const [accounts, contacts, opportunities] = org.sent.map((call) => call.records);
      expect(accounts.every((r) => typeof r['Name'] === 'string' && r['Name'] !== '')).toBe(true);
      const accountIds = result?.objectResults[0].createdIds ?? [];
      expect(contacts.every((r) => accountIds.includes(String(r['AccountId'])))).toBe(true);
      expect(opportunities.every((r) => r['StageName'] === 'Prospecting')).toBe(true);
    });

    it('refuses the same run sent with no rule, as the wizard sent it when it skipped Configure', async () => {
      // The control of the test above: what the wizard used to send.
      const template = threeObjectTemplate();
      for (const object of template.objects as Array<Record<string, unknown>>) {
        object.fieldRules = [];
      }
      const org = fakeOrg();

      const result = await run(template, org.conn);

      expect(org.sent).toEqual([]);
      expect(result?.status).toBe('failure');
      expect(result?.objectResults[0].errors[0]).toContain('names no field to fill');
    });

    it('writes no child of an object the org refused, on the partitioned path the settings switch on', async () => {
      const org = fakeOrg(['Account']);

      const result = await run(threeObjectTemplate(), org.conn, true);

      expect(org.sent.map((call) => call.objectApiName)).toEqual(['Account', 'Opportunity']);
      const contact = result?.objectResults.find((r) => r.objectApiName === 'Contact');
      expect(contact?.errors).toEqual([
        'Skipped: Account wrote no records, so there is nothing for Contact to point at.',
      ]);
    });

    it('leaves out a field the org does not have, on the partitioned path too', async () => {
      const template = threeObjectTemplate();
      const [account] = template.objects as Array<{ fieldRules: unknown[] }>;
      account.fieldRules.push({
        fieldApiName: 'AnnualRevenue',
        fieldType: 'currency',
        ...describedFieldRule(field('AnnualRevenue', 'currency')),
      });
      const org = fakeOrg();

      const result = await run(template, org.conn, true);

      const accounts = org.sent.find((call) => call.objectApiName === 'Account')?.records ?? [];
      expect(accounts).toHaveLength(2);
      expect(accounts.some((r) => 'AnnualRevenue' in r)).toBe(false);
      expect(result?.objectResults[0].notes).toEqual([
        'Written without AnnualRevenue: this org does not have that field, or field-level security hides it from the user SandForge connects as.',
      ]);
    });

    // Neither is JSON. The run failed on "The AI reply is not valid JSON.",
    // after writing whatever came before the object that asked.
    it.each([
      ['an answer cut off at max_tokens', 'max_tokens', '[{"Description": "A regional clinic tha'],
      ['a refusal', 'refusal', ''],
    ])(
      'writes generated sentences in an AI field after %s, and says so',
      async (_label, stopReason, text) => {
        const template = {
          ...validSeedTemplate(),
          objects: [wizardObject('Account', [field('Name', 'string', { length: 255 })], 0)],
        };
        const [account] = template.objects as Array<{ fieldRules: unknown[] }>;
        account.fieldRules.push({
          fieldApiName: 'Description',
          fieldType: 'textarea',
          ruleType: 'ai_generate',
          config: { aiPrompt: 'What the company does, in one line', maxLength: 255 },
        });
        const org = fakeOrg();

        const result = await run(template, org.conn, false, aiClientAnswering(stopReason, text));

        expect(sdk.create).toHaveBeenCalledTimes(1);
        // One user turn: a request ending on the assistant's is refused by Claude Sonnet 5.
        expect((sdk.create.mock.calls[0][0] as { messages: unknown[] }).messages).toEqual([
          { role: 'user', content: expect.stringContaining('Description') },
        ]);
        expect(result?.status).toBe('success');
        expect(result?.objectResults[0].aiFallback).toEqual({
          fields: ['Description'],
          reason: 'no-answer',
        });
        const [accounts] = org.sent.map((call) => call.records);
        expect(accounts).toHaveLength(2);
        expect(
          accounts.every((r) => typeof r['Description'] === 'string' && r['Description']),
        ).toBe(true);
      },
    );
  });

  describe('production guard record count', () => {
    /** Two-object template: 120 000 + 80 000 = 200 000 records planned. */
    function bigSeedTemplate(): Record<string, unknown> {
      const template = validSeedTemplate();
      template.objects = [
        {
          objectApiName: 'Account',
          recordCount: 120_000,
          batchSize: 200,
          insertOrder: 0,
          excludedFields: [],
          fieldRules: [],
        },
        {
          objectApiName: 'Contact',
          recordCount: 80_000,
          batchSize: 200,
          insertOrder: 1,
          excludedFields: [],
          fieldRules: [],
        },
      ];
      return template;
    }

    it('confirms the template total, not a hardcoded single record', async () => {
      // Real guard: the modal text is the one the user actually reads.
      const requestConfirmation = vi.fn<(impactSummary: string) => Promise<boolean>>();
      requestConfirmation.mockResolvedValue(false);
      const guard = new ProductionGuard({ requestConfirmation });
      const check = vi.spyOn(guard, 'check');
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        id: 'org-1',
        orgType: 'Production',
      });
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: guard,
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(
        inboundRequest({
          id: 'seed-guard-1',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: {
            orgId: 'org-1',
            template: bigSeedTemplate(),
            dryRun: false,
          },
        } as BaseMessage),
      );

      expect(requestConfirmation).toHaveBeenCalledTimes(1);
      const summary = requestConfirmation.mock.calls[0][0];
      expect(summary).toContain('INSERT 200000 SeedData record(s)');
      expect(summary).not.toContain('INSERT 1 SeedData');

      // The guard judges the 200 000 records, not a one-row insert.
      const [request] = check.mock.calls[0];
      const result = check.mock.results[0]?.value;
      expect(request.recordCount).toBe(200_000);
      expect(result?.warnings.join(' ')).toContain('200000 records');
    });
  });

  describe('production guard tier', () => {
    it('asks before seeding an org stored with a type outside OrgType, and seeds nothing when declined', async () => {
      // The connection only opens for an org the registry holds, and the
      // registry hands back whatever type was stored: it loads orgs without a
      // shape check. A type outside OrgType shows nothing of a sandbox; it was
      // classed as development, and the seed ran without a word to the user.
      const requestConfirmation = vi.fn<(impactSummary: string) => Promise<boolean>>();
      requestConfirmation.mockResolvedValue(false);
      const guard = new ProductionGuard({ requestConfirmation });
      const check = vi.spyOn(guard, 'check');
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        id: 'org-1',
        orgType: 'Unknown',
      });
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: guard,
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      const execute = vi.fn();
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({ execute })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(
        inboundRequest({
          id: 'seed-guard-2',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        } as BaseMessage),
      );

      expect(requestConfirmation).toHaveBeenCalledWith(
        'INSERT 5 SeedData record(s) on production org org-1 [module: seed]',
        'production',
      );
      expect(check.mock.calls.map(([request]) => request.orgTier)).toEqual(['production']);
      expect(execute).not.toHaveBeenCalled();
      const seedErrors = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map((c) => c[0] as BaseMessage & { payload?: Record<string, unknown> })
        .filter((m) => m.type === 'seed:error');
      expect(seedErrors).toHaveLength(1);
      // The code every write path declines with, which the page translates.
      expect(seedErrors[0].payload?.code).toBe('GUARD_DECLINED');
    });

    it('answers a seed the guard refuses on seed:error with GUARD_BLOCKED, and seeds nothing', async () => {
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        id: 'org-1',
        orgType: 'Production',
      });
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: false,
            requiresConfirmation: false,
            blockedReason: 'insert is not allowed on production org org-1',
            warnings: [],
            impactSummary: '',
          }),
          confirmIfNeeded: vi.fn(),
        },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      const execute = vi.fn();
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({ execute })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(
        inboundRequest({
          id: 'seed-guard-blocked',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        } as BaseMessage),
      );

      expect(execute).not.toHaveBeenCalled();
      const seedErrors = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map((c) => c[0] as BaseMessage & { payload?: Record<string, unknown> })
        .filter((m) => m.type === 'seed:error');
      expect(seedErrors).toHaveLength(1);
      expect(seedErrors[0].payload).toMatchObject({
        code: 'GUARD_BLOCKED',
        message:
          'Operation blocked by Production Guard: insert is not allowed on production org org-1',
      });
    });

    it('refuses with NOT_INITIALIZED, and seeds nothing, when no Production Guard was injected', async () => {
      // A host that never wired the guard used to skip it and seed on.
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        id: 'org-1',
        orgType: 'Production',
      });
      deps.infraServices = undefined;
      const execute = vi.fn();
      deps.services = {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn(() => 200),
        seedOrchestrator: vi.fn(() => ({ execute })),
      } as unknown as HandlerDeps['services'];
      mockGetConn.mockResolvedValue({} as never);

      await handler.handle(
        inboundRequest({
          id: 'seed-guard-3',
          type: 'seed:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', template: validSeedTemplate(), dryRun: false },
        } as BaseMessage),
      );

      expect(execute).not.toHaveBeenCalled();
      const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0] as BaseMessage & { payload?: Record<string, unknown> },
      );
      const seedErrors = posted.filter((m) => m.type === 'seed:error');
      expect(seedErrors).toHaveLength(1);
      expect(seedErrors[0]).toMatchObject({
        correlationId: 'seed-guard-3',
        payload: { code: 'NOT_INITIALIZED' },
      });
      expect(posted.filter((m) => m.type === 'operation:failed')).toHaveLength(1);
      // Recorded as the guard's own refusals are, with the code that says why.
      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          action: 'seed_execute',
          operationId: 'seed-guard-3',
          outcome: 'stopped',
          details: { code: 'NOT_INITIALIZED' },
        }),
      ]);
    });
  });
});
