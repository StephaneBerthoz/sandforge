import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataOpsHandler } from './DataOpsHandler.js';
import { OrgConnectionError } from '../../core/connection/OrgConnectionError.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { AuditLogEntry, BaseMessage } from '@sandforge/shared';
import { inboundRequest } from '../../test/mockFactories.js';
import { ErrorResolver } from '../../modules/ai/ErrorResolver.js';
import type { AIProvider } from '../../modules/ai/ErrorResolver.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { ConfigEntry } from '../../core/storage/ConfigStoreBackend.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { LineageStore } from '../../modules/audit/lineage.js';
import { StepCancelledError } from '../../modules/automation/StepExecutor.js';
import { auditedRunsOf, otherRunsInSweep } from './removalSweep.js';
import { SENT_TWICE, SENT_TWICE_MESSAGE } from './sentTwice.js';
import { AnonymizationEngine } from '../../modules/dataops/AnonymizationEngine.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import {
  MaskingCheckpointStore,
  maskingFingerprint,
} from '../../modules/dataops/MaskingCheckpointStore.js';
import { ANONYMIZATION_TEMPLATES } from '../templates/anonymizationTemplates.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import {
  editStoppingPoint,
  keptByEarlierVersion,
  stoppingPointOf,
} from '../../test/keptMaskings.js';

// What the org runs as a masking or a restore writes its records: nothing,
// as an org without flows or triggers on them answers. The gate reads it
// before every write; a test of what it refuses gives a reader of its own.
vi.mock('../../modules/forge/TargetAutomationReader.js', () => ({
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      return Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
  targetAutomationQueries: () => ({}),
}));

/**
 * The fields the GDPR template names on `object`, or on every object: a
 * describe that lists fewer gets its run refused, as an org that hid them would.
 */
function gdprFields(object?: string): string[] {
  const [gdpr] = ANONYMIZATION_TEMPLATES;
  const fields = gdpr.rules
    .map((rule) => rule.fieldPattern.split('.') as [string, string])
    .filter(([ruleObject]) => object === undefined || ruleObject === object)
    .map(([, field]) => field);
  return [...new Set(fields)];
}

/* The connection helper is replaced for the whole file: vi.mock is hoisted above
   the imports whichever block it is written in, so one factory is all there
   ever was. Each test sets the behaviour it needs on getJsforceConnection. */
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/**
 * Creates minimal mock deps for DataOpsHandler tests.
 */
/** The creation date every object of an org has, which nobody writes. */
/** A count of the records of another object tied to those a masking masks. */
const TIED_COUNT = /^SELECT COUNT.* FROM (Task|Event|Case|EmailMessage(Relation)?) /;

const CREATED_DATE = {
  name: 'CreatedDate',
  label: 'Created Date',
  type: 'datetime',
  createable: false,
  updateable: false,
};

function createMockDeps(): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn(),
      set: vi.fn(),
      // Answered, not left undefined: retention reads it after every backup,
      // and a store that throws there is a different test from the one each
      // case here is written for.
      getKeysByPrefix: vi.fn(() => [] as string[]),
      has: vi.fn(() => false),
      // The template list reads the templates the user saved from here.
      getByCategory: vi.fn(() => ({})),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    // A restore or a masking run refuses to write without a Production Guard,
    // and the extension always injects one.
    infraServices: {
      productionGuard: new ProductionGuard(),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

/**
 * A query answer as the org gives one: the rows, and how many there are —
 * which is all a masking run reads of its `SELECT COUNT()`.
 */
function answer(records: Array<Record<string, unknown>>) {
  return { records, done: true, totalSize: records.length };
}

describe('DataOpsHandler', () => {
  let handler: DataOpsHandler;
  let deps: HandlerDeps;

  beforeEach(() => {
    deps = createMockDeps();
    handler = new DataOpsHandler(deps);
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
    const msg: InboundRequest & { payload: Record<string, unknown> } = inboundRequest({
      id: 'req-dataops-1',
      type: 'dataops:anonymization-templates',
      timestamp: Date.now(),
      payload: {},
    });
    const result = await handler.handle(msg);
    expect(result).toBe(true);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    expect(postToWebview).toHaveBeenCalledTimes(1);

    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      correlationId?: string;
    };
    expect(response.type).toBe('dataops:anonymization-templates:response');
    expect(response.correlationId).toBe('req-dataops-1');
  });

  describe('race condition guard', () => {
    it('rejects concurrent backup operations on the same org', async () => {
      // Simulate a long-running backup by making getJsforceConnection hang
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');

      const mockGetConn = vi.mocked(getJsforceConnection);
      let resolveFirst: (() => void) | undefined;
      const firstCallPromise = new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });

      const mockConn = {
        query: vi.fn().mockResolvedValue({ records: [] }),
      };

      // First call hangs until we resolve it
      mockGetConn.mockImplementationOnce(
        () => firstCallPromise.then(() => mockConn) as ReturnType<typeof getJsforceConnection>,
      );

      const makeMsg = (
        id: string,
      ): InboundRequest & { payload: { orgId: string; objects: string[] } } =>
        inboundRequest({
          id,
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-123', objects: ['Account'] },
        });

      // Start first backup (will hang on connection)
      const first = handler.handle(makeMsg('1'));

      // Attempt second backup on same org - should be rejected
      await handler.handle(makeMsg('2'));

      // Verify the second call was rejected with a warning
      expect(deps.log).toHaveBeenCalledWith(
        expect.stringContaining('already running for org org-123'),
      );

      // Resolve the first call to clean up
      resolveFirst?.();
      await first;

      vi.restoreAllMocks();
    });

    it('allows backup operations on different orgs concurrently', async () => {
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }] }),
        query: vi.fn().mockResolvedValue({ records: [] }),
      } as never);

      const makeMsg = (
        orgId: string,
        id: string,
      ): InboundRequest & { payload: { orgId: string; objects: string[] } } =>
        inboundRequest({
          id,
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId, objects: ['Account'] },
        });

      // Both should proceed without blocking (distinct message ids, like the real webview)
      await Promise.all([
        handler.handle(makeMsg('org-A', 'msg-a')),
        handler.handle(makeMsg('org-B', 'msg-b')),
      ]);

      // No warning should have been logged
      const warnCalls = (deps.log as ReturnType<typeof vi.fn>).mock.calls.filter((c: string[]) =>
        c[0].includes('[WARN]'),
      );
      expect(warnCalls).toHaveLength(0);

      vi.restoreAllMocks();
    });

    it('says a backup sent twice in a sentence, under its code, and with no internal id', async () => {
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }] }),
        query: vi.fn().mockResolvedValue({ records: [] }),
      } as never);
      const msg = inboundRequest({
        id: 'msg-1',
        type: 'backup:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-123', objects: ['Account'] },
      });
      await handler.handle(msg);
      vi.mocked(deps.broker.postToWebview).mockClear();

      await handler.handle(msg);

      const said = vi.mocked(deps.broker.postToWebview).mock.calls.map(([message]) => message);
      expect(said).toEqual([
        expect.objectContaining({
          type: 'dataops:error',
          payload: { message: SENT_TWICE_MESSAGE, code: SENT_TWICE, retryable: false },
        }),
        expect.objectContaining({
          type: 'operation:failed',
          payload: { operationId: 'msg-1', error: SENT_TWICE_MESSAGE, retryable: false },
        }),
      ]);

      vi.restoreAllMocks();
    });

    it('releases the lock after a failed backup', async () => {
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockRejectedValue(new Error('connection failed'));

      const makeMsg = (
        id: string,
      ): InboundRequest & { payload: { orgId: string; objects: string[] } } =>
        inboundRequest({
          id,
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-123', objects: ['Account'] },
        });

      // First backup fails
      await handler.handle(makeMsg('msg-1'));

      // Second backup should NOT be blocked (lock was released in finally);
      // the retry arrives with a fresh message id, like the real webview.
      await handler.handle(makeMsg('msg-2'));

      const warnCalls = (deps.log as ReturnType<typeof vi.fn>).mock.calls.filter((c: string[]) =>
        c[0].includes('[WARN]'),
      );
      expect(warnCalls).toHaveLength(0);

      vi.restoreAllMocks();
    });
  });

  describe('dataops:error channel', () => {
    /** Extracts all messages posted to the webview. */
    function postedMessages(): Array<
      BaseMessage & { payload: { message?: string; error?: string; code?: string } }
    > {
      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      return postToWebview.mock.calls.map((c) => c[0]);
    }

    /**
     * An org that answers each object's `SELECT COUNT()` with its count, lets
     * the user update every object, and lists no field: a masking run the
     * guard lets go ahead stops at its first read, having written nothing.
     */
    async function countingOrg(counts: Record<string, number>) {
      const query = vi.fn(async (soql: string) => {
        const object = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql)?.[1];
        if (object === undefined) throw new Error(`Unexpected query: ${soql}`);
        return { totalSize: counts[object] ?? 0, records: [], done: true };
      });
      const sobject = vi.fn();
      const conn = {
        query,
        describe: vi.fn().mockResolvedValue({
          name: 'Contact',
          createable: true,
          updateable: true,
          deletable: true,
          queryable: true,
          fields: [
            { name: 'Id', type: 'id', createable: false, updateable: false },
            ...gdprFields().map((name) => ({
              name,
              type: 'string',
              createable: true,
              updateable: true,
            })),
          ],
        }),
        sobject,
      };
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockClear();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      return { query, sobject, getJsforceConnection };
    }

    it('emits dataops:error with the real message exactly once when backup fails', async () => {
      // Pin the connection mock explicitly — this file registers several
      // hoisted vi.mock factories for ConnectionHelper, so the resolved
      // implementation is set per-test rather than via a new factory
      // (same rule as the backup-retention test below).
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockRejectedValue(new Error('connection failed'));

      const msg: InboundRequest & {
        payload: { orgId: string; objects: string[] };
      } = inboundRequest({
        id: 'msg-b1',
        type: 'backup:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-123', objects: ['Account'] },
      });

      await handler.handle(msg);

      const posted = postedMessages();
      const errors = posted.filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toBe('connection failed');
      // The operation:failed lifecycle message is preserved alongside.
      const opFailed = posted.filter((m) => m.type === 'operation:failed');
      expect(opFailed).toHaveLength(1);
      expect(opFailed[0].payload.error).toBe('connection failed');

      vi.restoreAllMocks();
    });

    it('tells the model which module and request a failed backup came from', async () => {
      // The prompt is all the model sees: an org error with no run behind it
      // gets an answer that fits any operation.
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockRejectedValue(
        new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd'),
      );
      const provider = vi.fn<AIProvider>(() =>
        Promise.resolve(JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 })),
      );
      deps.errorResolver = new ErrorResolver(provider);
      deps.broker = {
        postToWebview: vi.fn(),
        panelCount: 1,
        showFixSuggestion: vi.fn(),
      } as unknown as HandlerDeps['broker'];

      await handler.handle(
        inboundRequest({
          id: 'msg-b2',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-123', objects: ['Account'] },
        }),
      );
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));

      const [prompt] = provider.mock.calls[0];
      expect(prompt).toContain('Module: dataops');
      expect(prompt).toContain('Operation: backup:execute');

      vi.restoreAllMocks();
    });

    it('names the object a backup was reading when it failed, not the whole request', async () => {
      // A backup walks its objects one at a time, so a failure has one object
      // behind it — the run's list would point the answer at the wrong one.
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }] }),
        query: vi.fn((soql: string) =>
          soql.includes('FROM Contact')
            ? Promise.reject(new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd'))
            : Promise.resolve({ records: [], done: true }),
        ),
      } as never);
      const provider = vi.fn<AIProvider>(() =>
        Promise.resolve(JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 })),
      );
      deps.errorResolver = new ErrorResolver(provider);
      deps.broker = {
        postToWebview: vi.fn(),
        panelCount: 1,
        showFixSuggestion: vi.fn(),
      } as unknown as HandlerDeps['broker'];

      await handler.handle(
        inboundRequest({
          id: 'msg-b3',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-123', objects: ['Account', 'Contact'] },
        }),
      );
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));

      const [prompt] = provider.mock.calls[0];
      expect(prompt).toContain('Target object: Contact');
      expect(prompt).not.toContain('Target object: Account');

      vi.restoreAllMocks();
    });

    it('names the objects a masking run addresses to the production guard, and the rows they hold', async () => {
      await countingOrg({ Account: 3, Contact: 1220 });
      const check = vi.fn().mockReturnValue({
        allowed: true,
        requiresConfirmation: false,
        warnings: [],
        impactSummary: '',
      });
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: { check, confirmIfNeeded: vi.fn() },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(
        inboundRequest({
          id: 'msg-a2',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: {
            orgId: 'org-123',
            templateId: 'tpl-gdpr-standard',
            objects: ['Account', 'Contact'],
          },
        } as BaseMessage),
      );

      // Counted before the guard is asked: it was asked with 'unknown', and a
      // production confirmation said 'an unknown number of records'.
      expect(check.mock.calls[0][0]).toMatchObject({
        operation: 'update',
        objectName: 'Account, Contact',
        recordCount: 1223,
        module: 'dataops',
      });
    });

    it('names the objects of the template to the production guard when the request lists none', async () => {
      await countingOrg({ Contact: 1220, Lead: 0, Account: 3 });
      const check = vi.fn().mockReturnValue({
        allowed: true,
        requiresConfirmation: false,
        warnings: [],
        impactSummary: '',
      });
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: { check, confirmIfNeeded: vi.fn() },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(
        inboundRequest({
          id: 'msg-a3',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-123', templateId: 'tpl-gdpr-standard' },
        } as BaseMessage),
      );

      // The GDPR template masks Contact, then Lead, then Account fields.
      expect(check.mock.calls[0][0]).toMatchObject({
        operation: 'update',
        objectName: 'Contact, Lead, Account',
        recordCount: 1223,
        module: 'dataops',
      });
    });

    it('emits dataops:error once when anonymize is declined at the production guard, having written nothing', async () => {
      const { sobject } = await countingOrg({ Account: 3 });
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: {
          check: vi.fn().mockReturnValue({ allowed: true }),
          confirmIfNeeded: vi.fn().mockResolvedValue(false),
        },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      const msg: InboundRequest & {
        payload: { orgId: string; templateId: string; objects: string[] };
      } = inboundRequest({
        id: 'msg-a1',
        type: 'dataops:anonymize',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-123',
          templateId: 'tpl-gdpr-standard',
          objects: ['Account'],
        },
      });

      await handler.handle(msg);

      const posted = postedMessages();
      const errors = posted.filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toBe(
        'Operation cancelled by user (confirmation declined).',
      );
      // The code the page says it by, in the interface language.
      expect(errors[0].payload.code).toBe('GUARD_DECLINED');
      expect(posted.filter((m) => m.type === 'operation:failed')).toHaveLength(1);
      expect(sobject).not.toHaveBeenCalled();
    });

    it('refuses a masking run with NOT_INITIALIZED, and opens no connection, when no Production Guard was injected', async () => {
      // A host that never wired the guard used to skip it and mask on.
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockClear();
      deps.infraServices = undefined;

      await handler.handle(
        inboundRequest({
          id: 'msg-a5',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-prod', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );

      expect(getJsforceConnection).not.toHaveBeenCalled();
      const errors = postedMessages().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({
        correlationId: 'msg-a5',
        payload: { code: 'NOT_INITIALIZED' },
      });
      expect(postedMessages().filter((m) => m.type === 'operation:failed')).toHaveLength(1);
      // Recorded as the guard's own refusals are, with the code that says why.
      const trail = vi
        .mocked(deps.configStore.set)
        .mock.calls.filter(([key]) => key === 'audit:trail');
      expect(trail.at(-1)?.[1]).toEqual([
        expect.objectContaining({
          action: 'anonymize_execute',
          outcome: 'stopped',
          details: { code: 'NOT_INITIALIZED' },
        }),
      ]);
    });

    it('asks before masking an org the registry does not know, saying how many records, and writes nothing when declined', async () => {
      // A real guard, and getOrg left unstubbed: nothing shows 'org-unknown'
      // is a sandbox. It was classed as development, so the masking started
      // without a word to the user.
      const { query, sobject } = await countingOrg({ Contact: 1220 });
      const requestConfirmation = vi.fn().mockResolvedValue(false);
      const guard = new ProductionGuard({ requestConfirmation });
      const check = vi.spyOn(guard, 'check');
      deps.infraServices = {
        performanceTracker: undefined,
        productionGuard: guard,
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(
        inboundRequest({
          id: 'msg-a4',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-unknown', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );

      // The rows are counted first, so the question says how many records
      // the run writes over; a declined run has counted and written nothing.
      expect(requestConfirmation).toHaveBeenCalledWith(
        'UPDATE 1220 Contact record(s) on production org org-unknown [module: dataops]',
        'production',
      );
      expect(check.mock.calls.map(([request]) => request.orgTier)).toEqual(['production']);
      expect(query.mock.calls.map(([soql]) => soql)).toEqual(['SELECT COUNT() FROM Contact']);
      expect(sobject).not.toHaveBeenCalled();
      const errors = postedMessages().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toBe(
        'Operation cancelled by user (confirmation declined).',
      );
    });

    it('sends no update when the guard refuses the counted run, and says only why', async () => {
      const { sobject } = await countingOrg({ Contact: 1220 });
      const check = vi.fn().mockReturnValue({
        allowed: false,
        requiresConfirmation: false,
        blockedReason: 'update is not allowed on production org org-prod',
        warnings: [],
        impactSummary: '',
      });
      deps.infraServices = {
        productionGuard: { check, confirmIfNeeded: vi.fn() },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(
        inboundRequest({
          id: 'msg-a6',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-prod', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );

      expect(check.mock.calls[0][0]).toMatchObject({ recordCount: 1220 });
      expect(sobject).not.toHaveBeenCalled();
      const errors = postedMessages().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      // Nothing was masked, so nothing is said about rows left as they were.
      expect(errors[0].payload.message).toBe(
        'Operation blocked by Production Guard: update is not allowed on production org org-prod',
      );
      expect(errors[0].payload.code).toBe('GUARD_BLOCKED');
    });

    it('records a run whose count the org refused, before the guard is asked, as a failure with the object and the org’s code', async () => {
      // The counts come before the guard: a count that failed ended the run
      // with no entry in the audit trail, the guard never asked, nothing
      // written.
      const { query, sobject } = await countingOrg({});
      query.mockRejectedValue(
        Object.assign(new Error("sObject type 'Contact' is not supported."), {
          errorCode: 'INVALID_TYPE',
        }),
      );
      const check = vi.fn();
      deps.infraServices = {
        productionGuard: { check, confirmIfNeeded: vi.fn() },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(
        inboundRequest({
          id: 'msg-a8',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );

      expect(check).not.toHaveBeenCalled();
      expect(sobject).not.toHaveBeenCalled();
      const errors = postedMessages().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toContain("sObject type 'Contact' is not supported.");
      // The code its dry run says it is refused with.
      expect(errors[0].payload.code).toBe('COUNT_FAILED');
      const trail = vi
        .mocked(deps.configStore.set)
        .mock.calls.filter(([key]) => key === 'audit:trail');
      expect(trail).toHaveLength(1);
      expect(trail[0][1]).toEqual([
        expect.objectContaining({
          action: 'anonymize_execute',
          orgId: 'org-1',
          outcome: 'failure',
          objects: [{ objectApiName: 'Contact', created: 0, updated: 0, deleted: 0, failed: 0 }],
          // The org's code, never its message, which can quote a value.
          details: { code: 'COUNT_FAILED', reason: 'INVALID_TYPE' },
        }),
      ]);
      expect(trail[0][1]).not.toHaveProperty([0, 'guard']);
    });

    it('answers a connection lost as it counts under its own code, which offers the reconnect', async () => {
      const { query } = await countingOrg({});
      query.mockRejectedValue(
        new OrgConnectionError('ORG_AUTH_EXPIRED', 'org-1', 'the session of the org expired.'),
      );
      deps.infraServices = {
        productionGuard: { check: vi.fn(), confirmIfNeeded: vi.fn() },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(
        inboundRequest({
          id: 'msg-a8b',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );

      const [error] = postedMessages().filter((m) => m.type === 'dataops:error');
      expect(error?.payload).toMatchObject({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-1' });
    });

    it('says a session that ended as it counts under the code that offers the reconnect, in the history too', async () => {
      // It said the count had failed, in Salesforce's words alone.
      const { query, sobject } = await countingOrg({});
      query.mockRejectedValue(
        Object.assign(new Error('INVALID_SESSION_ID: Session expired or invalid'), {
          errorCode: 'INVALID_SESSION_ID',
        }),
      );
      deps.infraServices = {
        productionGuard: { check: vi.fn(), confirmIfNeeded: vi.fn() },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(
        inboundRequest({
          id: 'msg-a8c',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );

      expect(sobject).not.toHaveBeenCalled();
      const [error] = postedMessages().filter((m) => m.type === 'dataops:error');
      expect(error?.payload).toMatchObject({
        code: 'ORG_AUTH_EXPIRED',
        orgId: 'org-1',
        sessionEnded: true,
      });
      const trail = vi
        .mocked(deps.configStore.set)
        .mock.calls.filter(([key]) => key === 'audit:trail');
      expect(trail[0]?.[1]).toEqual([
        expect.objectContaining({
          outcome: 'failure',
          details: { code: 'ORG_AUTH_EXPIRED', reason: 'INVALID_SESSION_ID' },
        }),
      ]);
    });

    it('says what narrows a count the org gave up on, on the page and on a command line', async () => {
      // A count of a large table that ran out of time ended the run on the
      // org's words alone, and running it again timed out the same way.
      const timedOut = () =>
        Object.assign(new Error('QUERY_TIMEOUT: Your query request was running for too long.'), {
          errorCode: 'QUERY_TIMEOUT',
        });
      const { query } = await countingOrg({});
      query.mockRejectedValue(timedOut());
      deps.infraServices = {
        productionGuard: { check: vi.fn(), confirmIfNeeded: vi.fn() },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      const ask = (id: string, where?: string) =>
        handler.handle(
          inboundRequest({
            id,
            type: 'dataops:anonymize',
            timestamp: Date.now(),
            payload: {
              orgId: 'org-1',
              templateId: 'tpl-gdpr-standard',
              objects: ['Contact'],
              ...(where ? { where } : {}),
            },
          } as BaseMessage),
        );

      await ask('msg-a9');
      const onPage = String(
        postedMessages().filter((m) => m.type === 'dataops:error')[0]?.payload.message,
      );
      expect(onPage).toContain('QUERY_TIMEOUT');
      expect(onPage).toContain(
        'The org gave up counting the Contact records the run would mask: mask in slices, which ' +
          "reads the object a slice at a time by Id and plans on the org's own figure when no " +
          'count comes, or narrow the run from the command line with sandforge dataops anonymize ' +
          '--object Contact --where on an indexed field, such as a range of CreatedDate. Nothing ' +
          'was masked.',
      );

      handler.setOnCommandLine(true);
      await ask('msg-a10', "LastName LIKE 'S%'");
      const onCommandLine = String(
        postedMessages().filter((m) => m.type === 'dataops:error')[1]?.payload.message,
      );
      expect(onCommandLine).toContain(
        'The org gave up counting the Contact records the run would mask: give --slices, which ' +
          "reads the object a slice at a time by Id and plans on the org's own figure when no " +
          'count comes, or narrow --where to an indexed field, such as a range of CreatedDate. ' +
          'Nothing was masked.',
      );
    });

    it('warns of a run past 50 000 rows on a sandbox, whose tier asks nothing', async () => {
      // The guard was asked with no count, which it weighs as none: the
      // warning past 50 000 rows never fired on a sandbox.
      await countingOrg({ Contact: 60_000 });
      const guard = new ProductionGuard();
      const check = vi.spyOn(guard, 'check');
      deps.infraServices = {
        productionGuard: guard,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

      await handler.handle(
        inboundRequest({
          id: 'msg-a7',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );

      expect(check.mock.results[0]?.value).toMatchObject({
        allowed: true,
        warnings: ['Large volume operation: 60000 records on development org'],
      });
      expect(vi.mocked(deps.log).mock.calls.map(([line]) => line)).toContainEqual(
        expect.stringContaining('Large volume operation: 60000 records on development org'),
      );
    });

    it('opens no connection for a template it does not hold', async () => {
      const { getJsforceConnection } = await countingOrg({});
      const check = vi.fn();
      deps.infraServices = {
        productionGuard: { check, confirmIfNeeded: vi.fn() },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(
        inboundRequest({
          id: 'msg-a8',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gone' },
        } as BaseMessage),
      );

      expect(getJsforceConnection).not.toHaveBeenCalled();
      expect(check).not.toHaveBeenCalled();
    });

    it.each(['dataops:anonymize', 'dataops:anonymize:coverage', 'dataops:anonymize:preview'])(
      'answers %s naming a template it does not hold on dataops:error, with a code, so the page stops waiting',
      async (type) => {
        await countingOrg({});

        await handler.handle(
          inboundRequest({
            id: 'msg-tpl-gone',
            type,
            timestamp: Date.now(),
            payload: { orgId: 'org-1', templateId: 'tpl-gone' },
          } as BaseMessage),
        );

        const errors = postedMessages().filter((m) => m.type === 'dataops:error');
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatchObject({
          correlationId: 'msg-tpl-gone',
          payload: { code: 'TEMPLATE_NOT_FOUND' },
        });
        expect(errors[0].payload.message).toContain('Template "tpl-gone" not found');
        // Said once, where the page shows it: not again in a notification of its own.
        expect(postedMessages().some((m) => m.type === 'notification')).toBe(false);
      },
    );
  });

  describe('payload validation', () => {
    it('rejects backup:execute with injection-shaped object names', async () => {
      const msg = inboundRequest({
        id: 'bad-backup',
        type: 'backup:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objects: ['Account; DROP TABLE'] },
      } as BaseMessage);

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as {
        type: string;
        payload: { code: string };
      };
      expect(errMsg.type).toBe('dataops:error');
      expect(errMsg.payload.code).toBe('INVALID_PAYLOAD');
    });

    it('rejects dataops:rollback without operationId', async () => {
      const msg = inboundRequest({
        id: 'bad-rollback',
        type: 'dataops:rollback',
        timestamp: Date.now(),
        payload: { orgId: 'org-1' },
      } as BaseMessage);

      await handler.handle(msg);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as {
        payload: { code: string };
      };
      expect(errMsg.payload.code).toBe('INVALID_PAYLOAD');
    });

    it('rejects precheck:pii-scan with empty object list', async () => {
      const msg = inboundRequest({
        id: 'bad-pii',
        type: 'precheck:pii-scan',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objectNames: [] },
      } as BaseMessage);

      await handler.handle(msg);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as {
        payload: { code: string };
      };
      expect(errMsg.payload.code).toBe('INVALID_PAYLOAD');
    });
  });

  describe('backup retention (backup.maxCount)', () => {
    function createInMemoryConfigStore() {
      const data: Record<string, { value: string; category: string }> = {};
      return {
        get: vi.fn(<T>(key: string): T | undefined => {
          const entry = data[key];
          return entry ? (JSON.parse(entry.value) as T) : undefined;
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
        getByCategory: vi.fn(),
        getAllKeys: vi.fn(() => Object.keys(data)),
        clearCategory: vi.fn(),
        clearAll: vi.fn(),
        initialize: vi.fn(),
      };
    }

    it('prunes oldest backups beyond sandforge.backup.maxCount for the org', async () => {
      // Pin the connection mock explicitly — this file registers several
      // hoisted vi.mock factories for ConnectionHelper, so the resolved
      // implementation is set per-test rather than via a new factory.
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }, { name: 'Name' }] }),
        query: vi.fn().mockResolvedValue({ records: [] }),
      } as never);

      const configStore = createInMemoryConfigStore();
      // Two pre-existing backups for org-1 (older timestamps) + one for org-2.
      configStore.set(
        'backup:old-1',
        {
          operationId: 'old-1',
          orgId: 'org-1',
          objects: [{ objectApiName: 'Account', recordCount: 1 }],
          timestamp: '2026-01-01T00:00:00.000Z',
          totalRecords: 1,
        },
        'backups',
      );
      configStore.set('backup:old-1:Account', [{ Id: 'r1' }], 'backups');
      configStore.set(
        'backup:old-2',
        {
          operationId: 'old-2',
          orgId: 'org-1',
          objects: [{ objectApiName: 'Contact', recordCount: 1 }],
          timestamp: '2026-02-01T00:00:00.000Z',
          totalRecords: 1,
        },
        'backups',
      );
      configStore.set('backup:old-2:Contact', [{ Id: 'r2' }], 'backups');
      configStore.set(
        'backup:other-org',
        {
          operationId: 'other-org',
          orgId: 'org-2',
          objects: [],
          timestamp: '2025-01-01T00:00:00.000Z',
          totalRecords: 0,
        },
        'backups',
      );

      deps.configStore = configStore as unknown as HandlerDeps['configStore'];
      deps.services = {
        // The count alone: the age retention would take these dated backups
        // first (`sandforge.backup.maxAgeDays`, tested with the backup files).
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key === 'backup.maxCount' ? 2 : key === 'backup.maxAgeDays' ? 0 : fallback,
      } as unknown as HandlerDeps['services'];

      const msg: InboundRequest & {
        payload: { orgId: string; objects: string[] };
      } = inboundRequest({
        id: 'new-backup',
        type: 'backup:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objects: ['Account'] },
      });
      await handler.handle(msg);

      // maxCount=2: oldest org-1 backup (old-1) pruned with its record payload;
      // newest (old-2) + the fresh one kept; other org untouched.
      expect(configStore.has('backup:old-1')).toBe(false);
      expect(configStore.has('backup:old-1:Account')).toBe(false);
      expect(configStore.has('backup:old-2')).toBe(true);
      expect(configStore.has('backup:new-backup')).toBe(true);
      expect(configStore.has('backup:other-org')).toBe(true);

      vi.restoreAllMocks();
    });

    it('never prunes what a Sync run wrote over, which only its age takes', async () => {
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }, { name: 'Name' }] }),
        query: vi.fn().mockResolvedValue({ records: [] }),
      } as never);
      const configStore = createInMemoryConfigStore();
      const meta = (operationId: string, timestamp: string, sync = false) => ({
        operationId,
        orgId: 'org-1',
        objects: [{ objectApiName: 'Account', recordCount: 1 }],
        timestamp,
        totalRecords: 1,
        ...(sync ? { origin: 'sync', runId: 'run-1' } : {}),
      });
      // The oldest of the org's: a Sync run's, then two DataOps backups.
      configStore.set(
        'backup:sync-before-run-1',
        meta('sync-before-run-1', '2025-12-01T00:00:00.000Z', true),
        'backups',
      );
      configStore.set('backup:old-1', meta('old-1', '2026-01-01T00:00:00.000Z'), 'backups');
      configStore.set('backup:old-2', meta('old-2', '2026-02-01T00:00:00.000Z'), 'backups');
      deps.configStore = configStore as unknown as HandlerDeps['configStore'];
      deps.services = {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key === 'backup.maxCount' ? 2 : key === 'backup.maxAgeDays' ? 0 : fallback,
      } as unknown as HandlerDeps['services'];

      await handler.handle(
        inboundRequest({
          id: 'new-backup',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        }),
      );

      // Two DataOps backups kept, the newest; the Sync run's kept beside them.
      expect(configStore.has('backup:sync-before-run-1')).toBe(true);
      expect(configStore.has('backup:old-1')).toBe(false);
      expect(configStore.has('backup:old-2')).toBe(true);
      expect(configStore.has('backup:new-backup')).toBe(true);

      vi.restoreAllMocks();
    });
  });

  describe('background registry', () => {
    let registry: BackgroundOperationRegistry;
    /** Lifecycle events the registry emitted, in order. */
    let events: string[];

    beforeEach(() => {
      registry = new BackgroundOperationRegistry();
      events = [];
      registry.onEvent((_operationId, type) => events.push(type));
      // The registry reaches a handler through the shared infra bundle, the
      // way composition supplies it.
      deps.infraServices = {
        backgroundRegistry: registry,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
    });

    it('stops a backup before the next object when the registry is disposed', async () => {
      const describe = vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }] });
      // The first object's read is what the dispose lands in the middle of.
      let disposed = false;
      const query = vi.fn(async () => {
        if (!disposed) {
          registry.dispose();
          disposed = true;
        }
        return { records: [{ Id: '001' }], done: true };
      });
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({ query, describe } as never);
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

      await handler.handle(
        inboundRequest({
          id: 'bk-dispose',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account', 'Contact', 'Opportunity'] },
        } as BaseMessage),
      );

      // Only the object that was already under way was read.
      expect(query).toHaveBeenCalledTimes(1);
      const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0] as BaseMessage,
      );
      expect(posted.filter((m) => m.type === 'dataops:backup:response')).toHaveLength(0);
      expect(posted.filter((m) => m.type === 'dataops:error')).toHaveLength(1);
      // Nothing reached storage: the snapshot is written after the last object.
      expect(deps.configStore.set).not.toHaveBeenCalledWith(
        expect.stringMatching(/^backup:/),
        expect.anything(),
        expect.anything(),
      );
    });

    it('lists a backup that errored as failed, not as completed', async () => {
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }] }),
        query: vi.fn().mockRejectedValue(new Error('INVALID_TYPE: Account is not queryable')),
      } as never);
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

      await handler.handle(
        inboundRequest({
          id: 'bk-failed',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );

      expect(events).toEqual(['started', 'failed']);
    });

    it('lists a backup in Live Operations while it reads, under its request, and ends it there', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      /** How Live Operations listed the backup while its first page was read. */
      let whileReading: unknown;
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }] }),
        query: vi.fn(async () => {
          whileReading ??= { ...tracker.get('bk-live') };
          return { records: [{ Id: '001' }], done: true };
        }),
      } as never);
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

      await handler.handle(
        inboundRequest({
          id: 'bk-live',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account', 'Contact'] },
        } as BaseMessage),
      );

      expect(whileReading).toMatchObject({
        module: 'dataops',
        description: 'Backup 2 object(s)',
        status: 'running',
      });
      expect(tracker.get('bk-live')).toMatchObject({
        status: 'completed',
        percentage: 100,
        // The records it read, where its progress counted its two objects.
        atEnd: { records: 2 },
      });
      tracker.dispose();
    });

    it('lists a backup that failed as failed in Live Operations, with the reason', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }] }),
        query: vi.fn().mockRejectedValue(new Error('INVALID_TYPE: Account is not queryable')),
      } as never);
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

      await handler.handle(
        inboundRequest({
          id: 'bk-live-failed',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );

      expect(tracker.get('bk-live-failed')?.status).toBe('failed');
      expect(tracker.get('bk-live-failed')?.error).toContain('INVALID_TYPE');
      tracker.dispose();
    });
  });

  describe('rollback safety', () => {
    /**
     * Describe fixture where only `Name` is writable; system fields are not.
     *
     * `permissionable` is carried deliberately, and it is what a real describe
     * returns: FLS cannot be set on Id or on the audit datetimes, so Salesforce
     * reports them `permissionable: false`. Leaving it out is what made an
     * earlier version of this fixture unable to distinguish "nobody may write
     * this" from "this org may not write this" — the very distinction the
     * restore depends on.
     */
    const accountDescribe = {
      name: 'Account',
      label: 'Account',
      labelPlural: 'Accounts',
      keyPrefix: '001',
      custom: false,
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: [
        {
          name: 'Id',
          label: 'Id',
          type: 'id',
          createable: false,
          updateable: false,
          permissionable: false,
        },
        {
          name: 'Name',
          label: 'Name',
          type: 'string',
          createable: true,
          updateable: true,
          permissionable: true,
        },
        {
          name: 'CreatedDate',
          label: 'Created Date',
          type: 'datetime',
          createable: false,
          updateable: false,
          permissionable: false,
        },
        {
          name: 'LastModifiedDate',
          label: 'Last Modified Date',
          type: 'datetime',
          createable: false,
          updateable: false,
          permissionable: false,
        },
        {
          name: 'SystemModstamp',
          label: 'System Modstamp',
          type: 'datetime',
          createable: false,
          updateable: false,
          permissionable: false,
        },
      ],
      recordTypeInfos: [],
      childRelationships: [],
    };

    /** A backup record as `SELECT FIELDS(ALL)` returns it — system fields included. */
    const backedUpRecord = {
      attributes: { type: 'Account', url: '/x' },
      Id: '001000000000001',
      Name: 'Acme',
      CreatedDate: '2026-01-01T00:00:00.000Z',
      LastModifiedDate: '2026-01-02T00:00:00.000Z',
      SystemModstamp: '2026-01-02T00:00:00.000Z',
    };

    /** Wires a connection whose describe/upsert are observable. */
    async function mockConnection(describe: Record<string, unknown> = accountDescribe): Promise<{
      upsert: ReturnType<typeof vi.fn>;
      describe: ReturnType<typeof vi.fn>;
    }> {
      const upsert = vi.fn().mockResolvedValue([{ success: true, id: '001000000000001' }]);
      const describeFn = vi.fn().mockResolvedValue(describe);
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: describeFn,
        sobject: vi.fn(() => ({ upsert })),
      } as never);
      return { upsert, describe: describeFn };
    }

    /**
     * ConfigStore stub holding one backup (meta + records) for `metaOrgId`,
     * taken from the org `organizationId` names when one is given.
     */
    function configStoreWithBackup(
      metaOrgId: string,
      records: Record<string, unknown>[] = [backedUpRecord],
      organizationId?: string,
    ): HandlerDeps['configStore'] {
      const entries: Record<string, unknown> = {
        'backup:bk-1': {
          operationId: 'bk-1',
          orgId: metaOrgId,
          ...(organizationId !== undefined ? { organizationId } : {}),
          objects: [{ objectApiName: 'Account', recordCount: records.length }],
          totalRecords: records.length,
        },
        'backup:bk-1:Account': records,
      };
      return {
        get: vi.fn((key: string) => entries[key]),
        set: vi.fn(),
        delete: vi.fn(),
        has: vi.fn((key: string) => key in entries),
        getKeysByPrefix: vi.fn((prefix: string) =>
          Object.keys(entries).filter((k) => k.startsWith(prefix)),
        ),
      } as unknown as HandlerDeps['configStore'];
    }

    /** Rollback message targeting `orgId` with the stored backup. */
    function rollbackMsg(orgId: string, id = 'msg-rb'): InboundRequest {
      return inboundRequest({
        id,
        type: 'dataops:rollback',
        timestamp: Date.now(),
        payload: { orgId, operationId: 'bk-1' },
      } as BaseMessage);
    }

    /** All messages posted to the webview. */
    function posted(): Array<BaseMessage & { payload: { message?: string; error?: string } }> {
      return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    }

    it('brings a record deleted since the snapshot back from the recycle bin before restoring it', async () => {
      // Run for real: "204 restored, 1 rejected — entity is deleted", the one
      // record the user had lost.
      const upsert = vi.fn().mockResolvedValue([{ success: true, id: '001000000000001' }]);
      const query = vi.fn().mockResolvedValue({ records: [{ Id: '001000000000001' }] });
      const undelete = vi.fn().mockResolvedValue([{ success: true, id: '001000000000001' }]);
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue(accountDescribe),
        sobject: vi.fn(() => ({ upsert })),
        query,
        soap: { undelete },
      } as never);
      deps.configStore = configStoreWithBackup('org-A');
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

      await handler.handle(rollbackMsg('org-A'));

      expect(query).toHaveBeenCalledWith(
        "SELECT Id FROM Account WHERE Id IN ('001000000000001') AND IsDeleted = true",
        { scanAll: true },
      );
      expect(undelete).toHaveBeenCalledWith(['001000000000001']);
      expect(undelete.mock.invocationCallOrder[0]).toBeLessThan(upsert.mock.invocationCallOrder[0]);
      const response = posted().find((m) => m.type === 'dataops:rollback:response') as unknown as {
        payload: { totalRestored: number; totalFailed: number };
      };
      expect(response.payload).toMatchObject({ totalRestored: 1, totalFailed: 0 });
    });

    it('restores with duplicate rules waived and the assignment rules off', async () => {
      // A restore writes the backed-up rows over REST, and REST has the
      // target's assignment rules reassign a case or a lead it writes unless
      // the write says not to: a restore gives back the owner it saved.
      const upsert = vi.fn().mockResolvedValue([{ success: true, id: '001000000000001' }]);
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue(accountDescribe),
        sobject: vi.fn(() => ({ upsert })),
        query: vi.fn().mockResolvedValue({ records: [] }),
      } as never);
      deps.configStore = configStoreWithBackup('org-A');
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

      await handler.handle(rollbackMsg('org-A'));

      const options = upsert.mock.calls[0]?.[2] as { headers?: Record<string, string> } | undefined;
      expect(options?.headers).toEqual({
        'Sforce-Duplicate-Rule-Header': 'allowSave=true',
        'Sforce-Auto-Assign': 'FALSE',
      });
    });

    it('refuses to restore a backup taken from another org', async () => {
      const { upsert } = await mockConnection();
      deps.configStore = configStoreWithBackup('org-B');

      await handler.handle(rollbackMsg('org-A'));

      expect(upsert).not.toHaveBeenCalled();
      const errors = posted().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toContain('was taken from org org-B');
      expect(errors[0].payload.message).toContain('cannot be restored into org org-A');
    });

    it('says why a backup goes back into its own org alone, and what copies its records into another', async () => {
      // The refusal stopped there: nothing said a restore writes by Id, nor
      // what does carry records from one org to the other.
      await mockConnection();
      deps.configStore = configStoreWithBackup('org-B');
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockImplementation((id: string) =>
        id === 'org-B'
          ? { alias: 'UAT', username: 'uat@example.com', orgType: 'Sandbox' }
          : { alias: 'DEV', username: 'dev@example.com', orgType: 'Sandbox' },
      );

      await handler.handle(rollbackMsg('org-A'));

      const message = String(
        posted().find((m) => m.type === 'dataops:error')?.payload.message ?? '',
      );
      expect(message).toContain(
        'A restore writes back by record Id, and an Id belongs to the org that holds it: to ' +
          'bring these records from UAT into DEV, copy them with Forge or Sync.',
      );
    });

    describe('into an org a refresh replaced since the backup', () => {
      // Org ids in the shape `Organization.Id` answers with: 18 characters.
      const BACKED_UP_FROM = '00DXX00000AbCdE2A1';
      const REFRESHED_INTO = '00Dxx00000FgHiJ3B2';

      /** A connection to an org that answers as `organizationId`, its upserts observable. */
      async function orgAnsweringAs(organizationId: string): Promise<ReturnType<typeof vi.fn>> {
        const upsert = vi.fn().mockResolvedValue([{ success: true, id: '001000000000001' }]);
        const query = vi.fn(async (soql: string) =>
          soql === 'SELECT Id FROM Organization'
            ? { records: [{ Id: organizationId }] }
            : { records: [] },
        );
        const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
        vi.mocked(getJsforceConnection).mockResolvedValue({
          describe: vi.fn().mockResolvedValue(accountDescribe),
          sobject: vi.fn(() => ({ upsert })),
          query,
        } as never);
        return upsert;
      }

      /** Wire a restore confirmation answering `answer`, beside the guard. */
      function confirmation(answer: boolean): ReturnType<typeof vi.fn> {
        const ask = vi.fn().mockResolvedValue(answer);
        deps.infraServices = {
          productionGuard: new ProductionGuard(),
          confirmRestoreIntoReplacedOrg: ask,
        } as unknown as NonNullable<HandlerDeps['infraServices']>;
        return ask;
      }

      beforeEach(() => {
        (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
          alias: 'uat',
          orgType: 'Sandbox',
        });
      });

      it('asks before restoring, naming both orgs, and writes nothing when declined', async () => {
        const upsert = await orgAnsweringAs(REFRESHED_INTO);
        deps.configStore = configStoreWithBackup('org-A', [backedUpRecord], BACKED_UP_FROM);
        const ask = confirmation(false);

        await handler.handle(rollbackMsg('org-A'));

        expect(ask).toHaveBeenCalledWith({
          alias: 'uat',
          backedUpFrom: BACKED_UP_FROM,
          now: REFRESHED_INTO,
        });
        expect(upsert).not.toHaveBeenCalled();
        const errors = posted().filter((m) => m.type === 'dataops:error');
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatchObject({
          correlationId: 'msg-rb',
          payload: { code: 'ORG_REPLACED_SINCE_BACKUP' },
        });
        expect(errors[0].payload.message).toContain(`answers as org ${REFRESHED_INTO}`);
        // Recorded as the guard's own refusals are, with the code that says why.
        const trail = vi
          .mocked(deps.configStore.set)
          .mock.calls.filter(([key]) => key === 'audit:trail');
        expect(trail.at(-1)?.[1]).toEqual([
          expect.objectContaining({
            action: 'backup_restore',
            outcome: 'stopped',
            details: { code: 'ORG_REPLACED_SINCE_BACKUP' },
          }),
        ]);
      });

      it('restores into the org it is now once the user says to', async () => {
        const upsert = await orgAnsweringAs(REFRESHED_INTO);
        deps.configStore = configStoreWithBackup('org-A', [backedUpRecord], BACKED_UP_FROM);
        const ask = confirmation(true);

        await handler.handle(rollbackMsg('org-A'));

        expect(ask).toHaveBeenCalledTimes(1);
        expect(upsert).toHaveBeenCalledTimes(1);
        expect(posted().filter((m) => m.type === 'dataops:rollback:response')).toHaveLength(1);
      });

      it('refuses, writing nothing, when nothing can ask', async () => {
        const upsert = await orgAnsweringAs(REFRESHED_INTO);
        deps.configStore = configStoreWithBackup('org-A', [backedUpRecord], BACKED_UP_FROM);

        await handler.handle(rollbackMsg('org-A'));

        expect(upsert).not.toHaveBeenCalled();
        const errors = posted().filter((m) => m.type === 'dataops:error');
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatchObject({ payload: { code: 'ORG_REPLACED_SINCE_BACKUP' } });
      });

      it('does not ask when the org answers as the one the backup recorded, in either id form', async () => {
        const upsert = await orgAnsweringAs(BACKED_UP_FROM);
        deps.configStore = configStoreWithBackup(
          'org-A',
          [backedUpRecord],
          BACKED_UP_FROM.slice(0, 15),
        );
        const ask = confirmation(false);

        await handler.handle(rollbackMsg('org-A'));

        expect(ask).not.toHaveBeenCalled();
        expect(upsert).toHaveBeenCalledTimes(1);
      });

      it('does not ask about a backup taken before the org id was recorded', async () => {
        const upsert = await orgAnsweringAs(REFRESHED_INTO);
        deps.configStore = configStoreWithBackup('org-A');
        const ask = confirmation(false);

        await handler.handle(rollbackMsg('org-A'));

        expect(ask).not.toHaveBeenCalled();
        expect(upsert).toHaveBeenCalledTimes(1);
      });
    });

    it('refuses a restore with NOT_INITIALIZED, writing nothing, when no Production Guard was injected', async () => {
      // A host that never wired the guard used to skip it and restore on.
      const { upsert } = await mockConnection();
      deps.configStore = configStoreWithBackup('org-prod');
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Production',
      });
      deps.infraServices = undefined;

      await handler.handle(rollbackMsg('org-prod'));

      expect(upsert).not.toHaveBeenCalled();
      const errors = posted().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({
        correlationId: 'msg-rb',
        payload: { code: 'NOT_INITIALIZED' },
      });
      expect(posted().filter((m) => m.type === 'operation:failed')).toHaveLength(1);
      // Recorded as the guard's own refusals are, with the code that says why.
      const trail = vi
        .mocked(deps.configStore.set)
        .mock.calls.filter(([key]) => key === 'audit:trail');
      expect(trail.at(-1)?.[1]).toEqual([
        expect.objectContaining({
          action: 'backup_restore',
          outcome: 'stopped',
          details: { code: 'NOT_INITIALIZED' },
        }),
      ]);
    });

    it('blocks a rollback the Production Guard refuses', async () => {
      const { upsert } = await mockConnection();
      deps.configStore = configStoreWithBackup('org-prod');
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Production',
      });
      const check = vi.fn().mockReturnValue({
        allowed: false,
        requiresConfirmation: false,
        blockedReason: 'Production writes are blocked',
        warnings: [],
        impactSummary: '',
      });
      deps.infraServices = {
        productionGuard: { check, confirmIfNeeded: vi.fn() },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(rollbackMsg('org-prod'));

      expect(upsert).not.toHaveBeenCalled();
      expect(check).toHaveBeenCalledWith(
        expect.objectContaining({
          orgTier: 'production',
          operation: 'upsert',
          module: 'dataops',
        }),
      );
      expect(check).toHaveBeenCalledTimes(1);
      const errors = posted().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toContain('Production writes are blocked');
      expect(errors[0].payload).toMatchObject({ code: 'GUARD_BLOCKED' });
    });

    it('aborts a rollback when the production confirmation is declined', async () => {
      const { upsert } = await mockConnection();
      deps.configStore = configStoreWithBackup('org-prod');
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Production',
      });
      deps.infraServices = {
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: 'upsert 1 record',
          }),
          confirmIfNeeded: vi.fn().mockResolvedValue(false),
        },
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(rollbackMsg('org-prod'));

      expect(upsert).not.toHaveBeenCalled();
      const errors = posted().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toBe(
        'Operation cancelled by user (confirmation declined).',
      );
      expect(errors[0].payload).toMatchObject({ code: 'GUARD_DECLINED' });
      expect(posted().filter((m) => m.type === 'operation:failed')).toHaveLength(1);
    });

    it('asks before restoring into an org stored with a type outside OrgType, and restores nothing when declined', async () => {
      // The connection only opens for an org the registry holds, and the
      // registry hands back whatever type was stored: it loads orgs without a
      // shape check. A type outside OrgType shows nothing of a sandbox; it was
      // classed as development, and the restore wrote over live data unasked.
      const { upsert } = await mockConnection();
      deps.configStore = configStoreWithBackup('org-A');
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Unknown' });
      const requestConfirmation = vi.fn().mockResolvedValue(false);
      const guard = new ProductionGuard({ requestConfirmation });
      const check = vi.spyOn(guard, 'check');
      deps.infraServices = {
        productionGuard: guard,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(rollbackMsg('org-A'));

      expect(requestConfirmation).toHaveBeenCalledWith(
        'UPSERT 1 Account record(s) on production org org-A [module: dataops]',
        'production',
      );
      expect(check.mock.calls.map(([request]) => request.orgTier)).toEqual(['production']);
      expect(upsert).not.toHaveBeenCalled();
      const errors = posted().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toBe(
        'Operation cancelled by user (confirmation declined).',
      );
    });

    it('tells the model the object and batch size a restore was writing with', async () => {
      // The write loop is where a restore meets the org: the answer is only
      // useful if it knows which object, and how many records went per call.
      const { upsert } = await mockConnection();
      upsert.mockRejectedValue(new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd'));
      deps.configStore = configStoreWithBackup('org-1');
      const provider = vi.fn<AIProvider>(() =>
        Promise.resolve(JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 })),
      );
      deps.errorResolver = new ErrorResolver(provider);
      deps.broker = {
        postToWebview: vi.fn(),
        panelCount: 1,
        showFixSuggestion: vi.fn(),
      } as unknown as HandlerDeps['broker'];

      await handler.handle(rollbackMsg('org-1'));
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));

      const [prompt] = provider.mock.calls[0];
      expect(prompt).toContain('Module: dataops');
      expect(prompt).toContain('Operation: dataops:rollback');
      expect(prompt).toContain('Target object: Account');
      expect(prompt).toContain('Batch size: 200');
    });

    it('strips system fields from the payload instead of failing the FLS check', async () => {
      const { upsert } = await mockConnection();
      deps.configStore = configStoreWithBackup('org-1');

      await handler.handle(rollbackMsg('org-1'));

      // The restore runs: system fields never reach the write, `Id` stays as
      // the upsert match key, and no FLS error is emitted.
      expect(posted().filter((m) => m.type === 'dataops:error')).toHaveLength(0);
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert.mock.calls[0][0]).toEqual([{ Id: '001000000000001', Name: 'Acme' }]);
      expect(upsert.mock.calls[0][1]).toBe('Id');
      const response = posted().find((m) => m.type === 'dataops:rollback:response');
      expect(response).toBeDefined();
    });

    /**
     * A restore counted only `r.success`. The rejects — validation rules,
     * required fields, triggers — were filtered out and never looked at again,
     * although the local result type already declared their `errors`. So a
     * restore where the org refused 900 records out of 1000 reported
     * "Rollback completed: 100 records restored", `status: 'success'`, and no
     * error anywhere: the user believed the sandbox was back.
     */
    describe('a partly rejected restore', () => {
      /** Three backed-up rows, so a mixed upsert result has something to map to. */
      const threeRecords = ['001000000000001', '001000000000002', '001000000000003'].map((id) => ({
        ...backedUpRecord,
        Id: id,
      }));

      /** The rollback response payload, whatever fields it carries. */
      function rollbackPayload(): Record<string, unknown> | undefined {
        const m = posted().find((x) => x.type === 'dataops:rollback:response');
        return m?.payload as unknown as Record<string, unknown> | undefined;
      }

      /** One row lands, two are refused by the org. */
      async function mixedRestore(): Promise<void> {
        const { upsert } = await mockConnection();
        upsert.mockResolvedValue([
          { success: true, id: '001000000000001' },
          {
            success: false,
            errors: [{ message: 'REQUIRED_FIELD_MISSING: [Industry]' }],
          },
          {
            success: false,
            errors: [{ message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Rating' }],
          },
        ]);
        deps.configStore = configStoreWithBackup('org-1', threeRecords);
        await handler.handle(rollbackMsg('org-1'));
      }

      it('counts the failures instead of dropping them', async () => {
        await mixedRestore();

        expect(rollbackPayload()?.totalRestored).toBe(1);
        expect(rollbackPayload()?.totalFailed).toBe(2);
      });

      it('calls a partly rejected restore partial, not a success', async () => {
        const tracker = new LiveOperationTracker();
        handler.setLiveOperationTracker(tracker);

        await mixedRestore();

        expect(tracker.get('msg-rb')).toMatchObject({ status: 'partial', atEnd: { records: 3 } });
        tracker.dispose();

        // Same three words Seed and Sync use for a run that did not fully land.
        expect(rollbackPayload()?.status).toBe('partial');
        expect(rollbackPayload()?.message).toContain('2');
        expect(rollbackPayload()?.message).not.toBe('Rollback completed: 1 records restored');
      });

      it('carries a sample of what the org said, each with its record', async () => {
        await mixedRestore();

        expect(rollbackPayload()?.errors).toEqual([
          {
            objectApiName: 'Account',
            id: '001000000000002',
            message: 'REQUIRED_FIELD_MISSING: [Industry]',
          },
          {
            objectApiName: 'Account',
            id: '001000000000003',
            message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Rating',
          },
        ]);
      });

      it('tells the user, who only ever sees the error and notification channels', async () => {
        await mixedRestore();

        const notes = posted().filter((m) => m.type === 'notification');
        expect(notes).toHaveLength(1);
        expect(notes[0].payload.message).toContain('REQUIRED_FIELD_MISSING');
      });

      it('calls a restore the org refused outright a failure', async () => {
        const { upsert } = await mockConnection();
        upsert.mockResolvedValue([
          { success: false, errors: [{ message: 'ENTITY_IS_DELETED' }] },
          { success: false, errors: [{ message: 'ENTITY_IS_DELETED' }] },
          { success: false, errors: [{ message: 'ENTITY_IS_DELETED' }] },
        ]);
        deps.configStore = configStoreWithBackup('org-1', threeRecords);

        await handler.handle(rollbackMsg('org-1'));

        expect(rollbackPayload()?.status).toBe('failure');
        expect(rollbackPayload()?.totalRestored).toBe(0);
        expect(rollbackPayload()?.totalFailed).toBe(3);
      });

      it('leaves a clean restore saying success', async () => {
        await mockConnection();
        deps.configStore = configStoreWithBackup('org-1');

        await handler.handle(rollbackMsg('org-1'));

        expect(rollbackPayload()?.status).toBe('success');
        expect(rollbackPayload()?.totalFailed).toBe(0);
        expect(posted().filter((m) => m.type === 'notification')).toHaveLength(0);
      });

      it('reads again what the org said it saved, and calls partial, by object and field, what its automation set otherwise', async () => {
        // A before-save flow forces the name of one account: the org answers
        // success for the three, and holds that one otherwise after the write.
        const names = new Map(threeRecords.map((r) => [r.Id, 'Changed since']));
        const upsert = vi.fn(async (rows: Array<{ Id: string; Name: string }>) =>
          rows.map((row) => {
            names.set(row.Id, row.Id.endsWith('2') ? 'Forced by the flow' : row.Name);
            return { success: true, id: row.Id };
          }),
        );
        const query = vi.fn(async (soql: string) => {
          if (soql.includes('IsDeleted = true')) return { totalSize: 0, records: [] };
          const records = [...names].map(([Id, Name]) => ({ Id, Name }));
          return { totalSize: records.length, records };
        });
        const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
        vi.mocked(getJsforceConnection).mockResolvedValue({
          describe: vi.fn().mockResolvedValue(accountDescribe),
          sobject: vi.fn(() => ({ upsert })),
          query,
          soap: { undelete: vi.fn().mockResolvedValue([]) },
        } as never);
        deps.configStore = configStoreWithBackup('org-1', threeRecords);

        await handler.handle(rollbackMsg('org-1'));

        expect(rollbackPayload()).toMatchObject({
          status: 'partial',
          totalRestored: 2,
          totalFailed: 0,
          notHeld: {
            total: 1,
            objects: [{ objectApiName: 'Account', count: 1, fields: ['Name'] }],
          },
        });
        expect(rollbackPayload()?.message).toContain(
          '1 written back that the org holds otherwise after the write',
        );
        expect(JSON.stringify(rollbackPayload())).not.toContain('Forced by the flow');
        const notes = posted().filter((m) => m.type === 'notification');
        expect(notes).toHaveLength(1);
      });
    });

    describe('audit trail', () => {
      /** A real store holding one backup, taken at a known time, that also records the run. */
      function storeWithBackup(records: Record<string, unknown>[]): ConfigStore {
        const store = new ConfigStore(new InMemoryConfigStoreBackend());
        store.initialize();
        store.set(
          'backup:bk-1',
          {
            operationId: 'bk-1',
            orgId: 'org-1',
            objects: [{ objectApiName: 'Account', recordCount: records.length }],
            totalRecords: records.length,
            timestamp: '2026-09-20T10:00:00.000Z',
          },
          'backups',
        );
        store.set('backup:bk-1:Account', records, 'backups');
        deps.configStore = store;
        return store;
      }

      it('records a restore once: what it wrote over, what the org refused, from which backup', async () => {
        const { upsert } = await mockConnection();
        upsert.mockResolvedValue([
          { success: true, id: '001000000000001' },
          { success: false, errors: [{ message: 'REQUIRED_FIELD_MISSING: [Industry]' }] },
        ]);
        const store = storeWithBackup([
          backedUpRecord,
          { ...backedUpRecord, Id: '001000000000002' },
        ]);

        await handler.handle(rollbackMsg('org-1'));

        const { entries } = new AuditTrailStore(store).list();
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({
          action: 'backup_restore',
          module: 'dataops',
          operationId: 'msg-rb',
          orgId: 'org-1',
          outcome: 'partial',
          objects: [{ objectApiName: 'Account', created: 0, updated: 1, deleted: 0, failed: 1 }],
        });
        expect(new LineageStore(store).get('msg-rb')?.nodes[0]).toMatchObject({
          type: 'source',
          origin: 'backup',
          label: '2026-09-20 10:00',
        });
        const trail = JSON.stringify(store.get('audit:trail'));
        expect(trail).not.toContain('001000000000002');
        expect(trail).not.toContain('Industry');
      });

      it('dates a restore from its first write, so that the sweep of a clone it began beside sees it, ended an hour later', async () => {
        // Dated by its end alone, it was no run of the clone's window, and
        // --sweep-late took what its records had the org make.
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-15T09:04:00.000Z') });
        const { upsert } = await mockConnection();
        upsert.mockImplementation(async () => {
          vi.setSystemTime(new Date('2026-10-15T10:04:00.000Z'));
          return [{ success: true, id: '001000000000001' }];
        });
        const store = storeWithBackup([backedUpRecord]);

        await handler.handle(rollbackMsg('org-1')).finally(() => vi.useRealTimers());

        const { entries } = new AuditTrailStore(store).list();
        expect(entries).toEqual([
          expect.objectContaining({
            outcome: 'success',
            timestamp: '2026-10-15T10:04:00.000Z',
            details: { startedAt: '2026-10-15T09:04:00.000Z' },
          }),
        ]);
        const cloned = { first: '2026-10-15T09:00:00.000Z', last: '2026-10-15T09:05:00.000Z' };
        expect(otherRunsInSweep(cloned, auditedRunsOf(entries))).toEqual([
          {
            ids: [],
            idsUntold: true,
            action: 'backup_restore',
            objects: ['Account'],
            from: Date.parse('2026-10-15T09:04:00.000Z'),
            to: Date.parse('2026-10-15T10:04:00.000Z'),
          },
        ]);
      });

      it('stops a restore cancelled through its registry entry before its next batch, and records it cancelled with what it wrote', async () => {
        const { upsert } = await mockConnection();
        const registry = new BackgroundOperationRegistry();
        deps.infraServices = { ...deps.infraServices, backgroundRegistry: registry } as never;
        upsert.mockImplementation(async (batch: Array<{ Id: string }>) => {
          // The Cancel comes while the first batch is written.
          for (const operation of registry.getRunning()) registry.abort(operation.operationId);
          return batch.map((row) => ({ success: true, id: row.Id }));
        });
        const store = storeWithBackup(
          Array.from({ length: 450 }, (_, i) => ({
            ...backedUpRecord,
            Id: `001000000000${String(i).padStart(3, '0')}`,
          })),
        );

        await handler.handle(rollbackMsg('org-1'));

        expect(upsert).toHaveBeenCalledTimes(1);
        const answer = posted().find((m) => m.type === 'dataops:rollback:response')?.payload;
        expect(answer).toMatchObject({ totalRestored: 200, cancelled: true });
        expect(answer?.message).toContain(
          'Rollback cancelled: 200 records restored before the cancel',
        );
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'backup_restore',
            outcome: 'cancelled',
            objects: [expect.objectContaining({ objectApiName: 'Account', updated: 200 })],
          }),
        ]);
      });

      it('lists a restore in Live Operations, where its Cancel stops it, and ends it there cancelled', async () => {
        const { upsert } = await mockConnection();
        const registry = new BackgroundOperationRegistry();
        deps.infraServices = { ...deps.infraServices, backgroundRegistry: registry } as never;
        const tracker = new LiveOperationTracker();
        handler.setLiveOperationTracker(tracker);
        /** How Live Operations listed the restore while its first batch was written. */
        let whileWriting: unknown;
        upsert.mockImplementation(async (batch: Array<{ Id: string }>) => {
          whileWriting ??= { ...tracker.get('msg-rb') };
          // Live Operations' Cancel goes through the registry entry under the same id.
          registry.abort('msg-rb');
          return batch.map((row) => ({ success: true, id: row.Id }));
        });
        storeWithBackup(
          Array.from({ length: 450 }, (_, i) => ({
            ...backedUpRecord,
            Id: `001000000000${String(i).padStart(3, '0')}`,
          })),
        );

        await handler.handle(rollbackMsg('org-1'));

        expect(whileWriting).toMatchObject({
          module: 'dataops',
          description: 'Rollback 1 object(s)',
          status: 'running',
        });
        expect(upsert).toHaveBeenCalledTimes(1);
        expect(tracker.get('msg-rb')).toMatchObject({
          status: 'cancelled',
          atEnd: { records: 200 },
        });
        tracker.dispose();
      });

      it('refuses a restore of an object it may not write before Live Operations lists it', async () => {
        await mockConnection({
          ...accountDescribe,
          fields: accountDescribe.fields.map((f) =>
            f.name === 'Name' ? { ...f, createable: false, updateable: false } : f,
          ),
        });
        storeWithBackup([backedUpRecord]);
        const tracker = new LiveOperationTracker();
        handler.setLiveOperationTracker(tracker);

        await handler.handle(rollbackMsg('org-1'));

        expect(tracker.get('msg-rb')).toBeUndefined();
        expect(posted().some((m) => m.type === 'operation:started')).toBe(false);
        tracker.dispose();
      });

      it('records a restore refused for an object it may not write as stopped, under the code that says why', async () => {
        await mockConnection({
          ...accountDescribe,
          fields: accountDescribe.fields.map((f) =>
            f.name === 'Name' ? { ...f, createable: false, updateable: false } : f,
          ),
        });
        const store = storeWithBackup([backedUpRecord]);

        await handler.handle(rollbackMsg('org-1'));

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'backup_restore',
            outcome: 'stopped',
            details: { code: 'CRUD_FLS_DENIED' },
          }),
        ]);
      });
    });

    it('still refuses the rollback when no field of the backup is one its user may write', async () => {
      const readOnlyName = {
        ...accountDescribe,
        fields: accountDescribe.fields.map((f) =>
          f.name === 'Name' ? { ...f, createable: false, updateable: false } : f,
        ),
      };
      const { upsert } = await mockConnection(readOnlyName);
      deps.configStore = configStoreWithBackup('org-1');

      await handler.handle(rollbackMsg('org-1'));

      expect(upsert).not.toHaveBeenCalled();
      const errors = posted().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toContain("fields [Name] of 'Account' are not updateable");
      expect((errors[0].payload as { code?: string }).code).toBe('CRUD_FLS_DENIED');
    });

    it('refuses a restore once, naming every object it may not write, before it restores the first', async () => {
      // Checked as the restore reached each object, the accounts were
      // restored, then the restore stopped at the contacts and named only them.
      const upsert = vi.fn().mockResolvedValue([{ success: true, id: '001000000000001' }]);
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn(async (name: string) =>
          name === 'Contact'
            ? { ...accountDescribe, name: 'Contact', createable: false }
            : name === 'Lead'
              ? { ...accountDescribe, name: 'Lead', updateable: false }
              : accountDescribe,
        ),
        sobject: vi.fn(() => ({ upsert })),
      } as never);
      const entries: Record<string, unknown> = {
        'backup:bk-1': {
          operationId: 'bk-1',
          orgId: 'org-1',
          objects: ['Account', 'Contact', 'Lead'].map((objectApiName) => ({
            objectApiName,
            recordCount: 1,
          })),
          totalRecords: 3,
        },
        'backup:bk-1:Account': [backedUpRecord],
        'backup:bk-1:Contact': [{ ...backedUpRecord, Id: '003000000000001' }],
        'backup:bk-1:Lead': [{ ...backedUpRecord, Id: '00Q000000000001' }],
      };
      deps.configStore = {
        get: vi.fn((key: string) => entries[key]),
        set: vi.fn(),
        delete: vi.fn(),
        has: vi.fn((key: string) => key in entries),
        getKeysByPrefix: vi.fn((prefix: string) =>
          Object.keys(entries).filter((k) => k.startsWith(prefix)),
        ),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(rollbackMsg('org-1'));

      expect(upsert).not.toHaveBeenCalled();
      expect(posted().some((m) => m.type === 'operation:started')).toBe(false);
      const errors = posted().filter((m) => m.type === 'dataops:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.message).toBe(
        'CRUD_FLS_DENIED: nothing was written, as the connected user may not write all it ' +
          "would: User lacks 'upsert' permission on 'Contact'; User lacks 'upsert' permission " +
          "on 'Lead'.",
      );
    });
  });

  describe('backup query validity', () => {
    /**
     * `SELECT FIELDS(ALL) ... LIMIT 2000` is not a query Salesforce runs:
     * FIELDS(ALL) is capped at LIMIT 200, so the org rejected the backup query
     * for every object and the records only arrived through
     * queryWithFieldsFallback's describe-and-retry — three round trips to do
     * the work of two. The connection below answers exactly like the org.
     */
    function mockOrg(records: Record<string, unknown>[], fields: string[]) {
      const query = vi.fn(async (soql: string) => {
        if (soql.includes('FIELDS(')) {
          throw new Error(
            'MALFORMED_QUERY: The SOQL FIELDS function must have a LIMIT of at most 200',
          );
        }
        return answer(records);
      });
      const describe = vi.fn().mockResolvedValue({ fields: fields.map((name) => ({ name })) });
      return {
        query,
        describe,
        sobject: vi.fn(() => ({ update: vi.fn(), upsert: vi.fn() })),
      };
    }

    /** All messages posted to the webview. */
    function posted(): Array<BaseMessage & { payload: Record<string, unknown> }> {
      return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    }

    beforeEach(() => {
      // Sandbox tier → defaultQueryLimit 2000, ten times the FIELDS(ALL) cap.
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Sandbox',
      });
    });

    it('backs up each object with one query the org accepts, not a rejected FIELDS(ALL)', async () => {
      const conn = mockOrg(
        [{ Id: '001', Name: 'Acme', Custom__c: 'x' }],
        ['Id', 'Name', 'Custom__c'],
      );
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      // The default stub has no getKeysByPrefix, which retention needs.
      deps.configStore = {
        get: vi.fn(() => undefined),
        set: vi.fn(),
        delete: vi.fn(),
        getKeysByPrefix: vi.fn(() => []),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'bk-query',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );

      // One describe + one query per object: no rejected first attempt. The
      // two others ask which org the records came from, and whether the user
      // they were read as sees every record.
      expect(conn.query.mock.calls.map(([soql]) => soql)).toEqual([
        'SELECT Id, Name, Custom__c FROM Account',
        'SELECT Id FROM Organization',
        'SELECT PermissionsViewAllData FROM UserPermissionAccess',
      ]);
      expect(conn.describe).toHaveBeenCalledTimes(1);
      // The columns are unchanged; no LIMIT, as the snapshot reads every page.
      expect(posted().filter((m) => m.type === 'dataops:error')).toHaveLength(0);
      const response = posted().find((m) => m.type === 'dataops:backup:response');
      expect(response?.payload.totalRecords).toBe(1);
    });

    it.each([
      ['its user reads masked', undefined],
      ['of a user the org would not answer for, in its words', 'ECONNRESET'],
    ])('keeps no encrypted field %s, and says so in the backup it lists', async (_of, unread) => {
      // Kept, the mask was the value from before, and a restore wrote it
      // back over the real one.
      const conn = mockOrg([{ Id: '001', Name: 'Acme' }], []);
      conn.describe.mockResolvedValue({
        fields: [
          { name: 'Id', type: 'id' },
          { name: 'Name', type: 'string' },
          { name: 'Tax_Id__c', type: 'encryptedstring' },
        ],
      });
      conn.query.mockImplementation(async (soql: string) => {
        if (!soql.includes('UserPermissionAccess')) return answer([{ Id: '001', Name: 'Acme' }]);
        if (unread !== undefined) throw new Error(unread);
        return answer([{ PermissionsViewEncryptedData: false }]);
      });
      const why = unread === undefined ? {} : { encryptedUnread: unread };
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const stored = new Map<string, unknown>();
      deps.configStore = {
        get: vi.fn((key: string) => stored.get(key)),
        set: vi.fn((key: string, value: unknown) => {
          stored.set(key, value);
        }),
        delete: vi.fn(),
        getKeysByPrefix: vi.fn((prefix: string) =>
          [...stored.keys()].filter((key) => key.startsWith(prefix)),
        ),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'bk-encrypted',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );

      expect(conn.query.mock.calls.map(([soql]) => soql)).toContain('SELECT Id, Name FROM Account');
      expect(stored.get('backup:bk-encrypted')).toMatchObject({
        objects: [{ objectApiName: 'Account', recordCount: 1, notKept: ['Tax_Id__c'], ...why }],
      });
      await handler.handle(
        inboundRequest({
          id: 'bk-list',
          type: 'backup:list',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        } as BaseMessage),
      );
      const listed = posted().find((m) => m.type === 'backup:list:result');
      const [held] = (listed?.payload.backups as Array<{ objectResults: unknown[] }>)[0]
        .objectResults;
      expect(held).toMatchObject({ objectApiName: 'Account', notKept: ['Tax_Id__c'], ...why });
      if (unread === undefined) expect(held).not.toHaveProperty('encryptedUnread');
    });

    it('keeps an encrypted field as any other when its user reads it in clear', async () => {
      const conn = mockOrg([{ Id: '001', Name: 'Acme', Tax_Id__c: '123-45-6789' }], []);
      conn.describe.mockResolvedValue({
        fields: [
          { name: 'Id', type: 'id' },
          { name: 'Name', type: 'string' },
          { name: 'Tax_Id__c', type: 'encryptedstring' },
        ],
      });
      conn.query.mockImplementation(async (soql: string) =>
        soql.includes('UserPermissionAccess')
          ? answer([{ PermissionsViewEncryptedData: true }])
          : answer([]),
      );
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      deps.configStore = {
        get: vi.fn(() => undefined),
        set: vi.fn(),
        delete: vi.fn(),
        getKeysByPrefix: vi.fn(() => []),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'bk-clear',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );

      expect(conn.query.mock.calls.map(([soql]) => soql)).toContain(
        'SELECT Id, Name, Tax_Id__c FROM Account',
      );
    });

    it('backs up every field of every row of an object too wide to name them in one query', async () => {
      // Named in one statement, 700 fields make a URL the org refuses (414):
      // the backup failed before its first row.
      const fields = [
        'Id',
        ...Array.from({ length: 700 }, (_, i) => `Custom_Field_${String(i).padStart(3, '0')}__c`),
      ];
      const ids = Array.from({ length: 250 }, (_, i) => `001${String(i).padStart(12, '0')}AAA`);
      const conn = mockOrg([], fields);
      conn.query.mockImplementation(async (soql: string) => {
        if (encodeURIComponent(soql).length > 15_400) {
          throw Object.assign(new Error('URI Too Long'), { errorCode: 'ERROR_HTTP_414' });
        }
        if (soql === 'SELECT Id FROM Organization') return answer([]);
        const named = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
        const asked = new Set([...soql.matchAll(/'(001\d{12}AAA)'/g)].map((m) => m[1]));
        return answer(
          ids
            .filter((id) => asked.size === 0 || asked.has(id))
            .map((Id) => Object.fromEntries(named.map((name) => [name, name === 'Id' ? Id : 'v']))),
        );
      });
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const stored = new Map<string, unknown>();
      deps.configStore = {
        get: vi.fn((key: string) => stored.get(key)),
        set: vi.fn((key: string, value: unknown) => {
          stored.set(key, value);
        }),
        delete: vi.fn(),
        getKeysByPrefix: vi.fn((prefix: string) =>
          [...stored.keys()].filter((key) => key.startsWith(prefix)),
        ),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'bk-wide',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );

      expect(posted().filter((m) => m.type === 'dataops:error')).toHaveLength(0);
      for (const [soql] of conn.query.mock.calls) {
        expect(encodeURIComponent(String(soql)).length).toBeLessThanOrEqual(14_000);
      }
      const [rows] = [...stored.entries()]
        .filter(([key]) => /^backup:.+:Account$/.test(key))
        .map(([, value]) => value as Array<Record<string, unknown>>);
      expect(rows).toHaveLength(250);
      expect(rows[249]?.['Custom_Field_699__c']).toBe('v');
      expect(Object.keys(rows[0] ?? {})).toHaveLength(fields.length);
    });

    it('says a backup the cap cut short is partial, in its answer, the list and Live Operations', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      // Live: 1 220 contacts on a Developer Edition, 500 read, said complete.
      const full = Array.from({ length: 2_000 }, (_, i) => ({ Id: `001${i}`, Name: `A${i}` }));
      const conn = mockOrg(full, ['Id', 'Name']);
      conn.query.mockImplementation(async (soql: string) =>
        soql.startsWith('SELECT COUNT()')
          ? { records: [], done: true, totalSize: 5_321 }
          : answer(soql === 'SELECT Id FROM Organization' ? [] : full),
      );
      deps.services = {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key === 'backup.maxRecordsPerObject' ? 1_500 : fallback,
      } as unknown as HandlerDeps['services'];
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const stored = new Map<string, unknown>();
      deps.configStore = {
        get: vi.fn((key: string) => stored.get(key)),
        set: vi.fn((key: string, value: unknown) => {
          stored.set(key, value);
        }),
        delete: vi.fn(),
        getKeysByPrefix: vi.fn((prefix: string) =>
          [...stored.keys()].filter((key) => key.startsWith(prefix)),
        ),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'bk-partial',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );
      await handler.handle(
        inboundRequest({
          id: 'bk-list',
          type: 'backup:list',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        } as BaseMessage),
      );

      const held = {
        objectApiName: 'Account',
        recordCount: 1_500,
        orgCount: 2_000,
        truncated: true,
        stoppedAt: 'cap',
      };
      const response = posted().find((m) => m.type === 'dataops:backup:response');
      expect(response?.payload).toMatchObject({ partial: true, objects: [held] });
      const list = posted().find((m) => m.type === 'backup:list:result');
      expect(list?.payload).toMatchObject({
        backups: [{ partial: true, objectResults: [held] }],
      });
      expect(tracker.get('bk-partial')).toMatchObject({
        status: 'partial',
        atEnd: { records: 1_500 },
      });
      expect(posted().find((m) => m.type === 'operation:completed')?.payload).toMatchObject({
        result: { status: 'partial' },
      });
      tracker.dispose();
    });

    it('says an object read whole is not cut short, the same way in its answer, its metadata and the list', async () => {
      const conn = mockOrg([{ Id: '001', Name: 'Acme' }], ['Id', 'Name']);
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const stored = new Map<string, unknown>();
      deps.configStore = {
        get: vi.fn((key: string) => stored.get(key)),
        set: vi.fn((key: string, value: unknown) => {
          stored.set(key, value);
        }),
        delete: vi.fn(),
        getKeysByPrefix: vi.fn((prefix: string) =>
          [...stored.keys()].filter((key) => key.startsWith(prefix)),
        ),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'bk-whole',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );
      await handler.handle(
        inboundRequest({
          id: 'bk-whole-list',
          type: 'backup:list',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        } as BaseMessage),
      );

      const response = posted().find((m) => m.type === 'dataops:backup:response');
      const answered = (response?.payload as { objects: Array<Record<string, unknown>> }).objects;
      const meta = stored.get('backup:bk-whole') as { objects: Array<Record<string, unknown>> };
      const list = posted().find((m) => m.type === 'backup:list:result');
      const listed = (
        list?.payload as { backups: Array<{ objectResults: Array<Record<string, unknown>> }> }
      ).backups[0].objectResults;
      for (const held of [answered[0], meta.objects[0], listed[0]]) {
        expect(held).toMatchObject({ objectApiName: 'Account', recordCount: 1, truncated: false });
        expect(held).not.toHaveProperty('stoppedAt');
      }
    });

    it('lists a backup kept before the flag was recorded as not cut short', async () => {
      const stored = new Map<string, unknown>([
        [
          'backup:bk-old',
          {
            operationId: 'bk-old',
            orgId: 'org-1',
            timestamp: '2026-01-01T00:00:00.000Z',
            totalRecords: 3,
            objects: [{ objectApiName: 'Contact', recordCount: 3 }],
          },
        ],
      ]);
      deps.configStore = {
        get: vi.fn((key: string) => stored.get(key)),
        set: vi.fn(),
        delete: vi.fn(),
        getKeysByPrefix: vi.fn((prefix: string) =>
          [...stored.keys()].filter((key) => key.startsWith(prefix)),
        ),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'bk-old-list',
          type: 'backup:list',
          timestamp: Date.now(),
          payload: { orgId: 'org-1' },
        } as BaseMessage),
      );

      const list = posted().find((m) => m.type === 'backup:list:result');
      expect(list?.payload).toEqual(
        expect.objectContaining({
          backups: [
            expect.objectContaining({
              objectResults: [{ objectApiName: 'Contact', recordCount: 3, truncated: false }],
            }),
          ],
        }),
      );
    });

    it('records in the backup the org id the org answered with, for a restore to compare', async () => {
      const query = vi.fn(async (soql: string) =>
        soql === 'SELECT Id FROM Organization'
          ? { records: [{ Id: '00DXX00000AbCdE2A1' }], done: true }
          : { records: [{ Id: '001', Name: 'Acme' }], done: true },
      );
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        query,
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }, { name: 'Name' }] }),
      } as never);
      const set = vi.fn();
      deps.configStore = {
        get: vi.fn(() => undefined),
        set,
        delete: vi.fn(),
        getKeysByPrefix: vi.fn(() => []),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'bk-org-id',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );

      expect(set).toHaveBeenCalledWith(
        'backup:bk-org-id',
        expect.objectContaining({ orgId: 'org-1', organizationId: '00DXX00000AbCdE2A1' }),
        'backups',
      );
    });

    it('takes the backup without an org id when the org does not say which org it is', async () => {
      const query = vi.fn(async (soql: string) => {
        if (soql === 'SELECT Id FROM Organization') throw new Error('INSUFFICIENT_ACCESS');
        return { records: [{ Id: '001', Name: 'Acme' }], done: true };
      });
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        query,
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }, { name: 'Name' }] }),
      } as never);
      const set = vi.fn();
      deps.configStore = {
        get: vi.fn(() => undefined),
        set,
        delete: vi.fn(),
        getKeysByPrefix: vi.fn(() => []),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'bk-no-org-id',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );

      const meta = set.mock.calls.find(([key]) => key === 'backup:bk-no-org-id')?.[1] as
        | Record<string, unknown>
        | undefined;
      expect(meta).toMatchObject({ orgId: 'org-1', totalRecords: 1 });
      expect(meta).not.toHaveProperty('organizationId');
      expect(posted().filter((m) => m.type === 'dataops:backup:response')).toHaveLength(1);
    });

    it('anonymize counts, then reads a page with a query the org accepts on the first attempt', async () => {
      const conn = mockOrg(
        [{ Id: '003000000000001', FirstName: 'Ada', Email: 'ada@mail.test' }],
        ['Id', 'FirstName', 'Email'],
      );
      // Writable, so the CRUD/FLS check lets the page go back; and wider than
      // the template, as every object is.
      conn.describe.mockResolvedValue({
        name: 'Contact',
        label: 'Contact',
        createable: true,
        updateable: true,
        deletable: true,
        queryable: true,
        fields: ['Id', ...gdprFields('Contact'), 'Description', 'CreatedDate'].map((name) => ({
          name,
          label: name,
          type: 'string',
          createable: name !== 'Id' && name !== 'CreatedDate',
          updateable: name !== 'Id' && name !== 'CreatedDate',
        })),
        recordTypeInfos: [],
        childRelationships: [],
      });
      conn.sobject.mockReturnValue({
        update: vi.fn(async (batch: unknown[]) => batch.map(() => ({ success: true }))),
        upsert: vi.fn(),
      });
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);

      await handler.handle(
        inboundRequest({
          id: 'an-query',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: {
            orgId: 'org-1',
            templateId: 'tpl-gdpr-standard',
            objects: ['Contact'],
          },
        } as BaseMessage),
      );

      // The Id each row is written back by, and the fields of the template
      // the object has: nothing else of the record crosses the wire.
      const asked = conn.query.mock.calls.map(([soql]) => soql);
      const since = asked.map((soql) => /CreatedDate >= (\S+)/.exec(soql)?.[1]);
      expect(asked.slice(0, 3)).toEqual([
        'SELECT COUNT() FROM Contact',
        // Its creation date tells the records created while the run goes.
        `SELECT Id, ${gdprFields('Contact').join(', ')}, CreatedDate FROM Contact ORDER BY Id LIMIT 2000`,
        // Those among them it had read past, by Id alone.
        `SELECT Id FROM Contact WHERE CreatedDate >= ${since[2]} ORDER BY Id LIMIT 2000`,
      ]);
      // Then what is tied to them and keeps what it holds, counted, and nothing more.
      expect(asked.slice(3).filter((soql) => !TIED_COUNT.test(soql))).toEqual([]);
      expect(posted().filter((m) => m.type === 'dataops:error')).toHaveLength(0);
    });
  });

  /**
   * Anonymization counted its writes exactly the way the restore did — only
   * `r.success` — and always answered `status: 'success'`. A masking run the
   * org rejected therefore reported fewer records processed and called itself
   * done, leaving unmasked PII in a sandbox the user believed was scrubbed.
   */
  describe('a partly rejected anonymization', () => {
    /** A Contact describe the FLS guard accepts, and `selectAllFields` reads. */
    const contactDescribe = {
      name: 'Contact',
      label: 'Contact',
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: [
        {
          name: 'Id',
          label: 'Id',
          type: 'id',
          createable: false,
          updateable: false,
        },
        CREATED_DATE,
        ...gdprFields().map((name) => ({
          name,
          label: name,
          type: 'string',
          createable: true,
          updateable: true,
          permissionable: true,
        })),
      ],
      recordTypeInfos: [],
      childRelationships: [],
    };

    /** All messages posted to the webview. */
    function posted(): Array<BaseMessage & { payload: Record<string, unknown> }> {
      return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    }

    /** The anonymize response payload, whatever fields it carries. */
    function anonymizePayload(): Record<string, unknown> | undefined {
      return posted().find((m) => m.type === 'dataops:anonymize:response')?.payload;
    }

    /** Two contacts read, one masked, one refused by the org. */
    async function mixedAnonymize(): Promise<void> {
      const update = vi.fn().mockResolvedValue([
        { success: true, id: '003000000000001' },
        {
          success: false,
          errors: [{ message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Locked' }],
        },
      ]);
      const query = vi.fn(async () =>
        answer([
          { Id: '003000000000001', FirstName: 'Ada' },
          { Id: '003000000000002', FirstName: 'Grace' },
        ]),
      );
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        query,
        describe: vi.fn().mockResolvedValue(contactDescribe),
        sobject: vi.fn(() => ({ update })),
      } as never);
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Sandbox',
      });

      await handler.handle(
        inboundRequest({
          id: 'an-partial',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: {
            orgId: 'org-1',
            templateId: 'tpl-gdpr-standard',
            objects: ['Contact'],
          },
        } as BaseMessage),
      );
    }

    it('counts the records the org refused to mask', async () => {
      await mixedAnonymize();

      expect(anonymizePayload()?.recordsProcessed).toBe(1);
      expect(anonymizePayload()?.recordsFailed).toBe(1);
    });

    it('records the masking run once, read from the org and written back to it', async () => {
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      deps.configStore = store;

      await mixedAnonymize();

      const { entries } = new AuditTrailStore(store).list();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: 'anonymize_execute',
        module: 'dataops',
        orgId: 'org-1',
        sourceOrgId: 'org-1',
        outcome: 'partial',
        objects: [{ objectApiName: 'Contact', created: 0, updated: 1, deleted: 0, failed: 1 }],
        // When it began to write, for the sweep of a run beside it.
        details: { startedAt: expect.stringMatching(/^2\d{3}-.*Z$/) },
      });
      // Neither the value masked nor the value it was masked with.
      const stored = JSON.stringify([store.get('audit:trail'), store.get('lineage:runs')]);
      expect(stored).not.toContain('Ada');
      expect(stored).not.toContain('003000000000001');
    });

    it('calls it partial, not a completed anonymization', async () => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);

      await mixedAnonymize();

      expect(tracker.get('an-partial')).toMatchObject({
        status: 'partial',
        atEnd: { records: 2 },
      });
      tracker.dispose();

      expect(anonymizePayload()?.status).toBe('partial');
      expect(anonymizePayload()?.message).not.toBe('Anonymization completed: 1 records processed.');
    });

    /** The FirstName one masking run wrote back for `Ada`. */
    async function maskedFirstName(
      target: DataOpsHandler,
      targetDeps: HandlerDeps,
      id: string,
    ): Promise<unknown> {
      const update = vi.fn().mockResolvedValue([{ success: true, id: '003000000000001' }]);
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        query: vi.fn(async () => answer([{ Id: '003000000000001', FirstName: 'Ada' }])),
        describe: vi.fn().mockResolvedValue(contactDescribe),
        sobject: vi.fn(() => ({ update })),
      } as never);
      (targetDeps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
        orgType: 'Sandbox',
      });

      await target.handle(
        inboundRequest({
          id,
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );

      const batch = update.mock.calls[0][0] as Array<Record<string, unknown>>;
      return batch[0]['FirstName'];
    }

    it('gives a record the same fake identity in two runs of one panel session', async () => {
      const first = await maskedFirstName(handler, deps, 'an-key-1');
      const second = await maskedFirstName(handler, deps, 'an-key-2');

      expect(first).not.toBe('Ada');
      expect(second).toBe(first);

      // Another session picks its own key, so the same record gets another
      // identity — the replacement is not derivable from the record alone.
      const elsewhere = new Set([first]);
      for (let k = 0; k < 8; k++) {
        elsewhere.add(await maskedFirstName(new DataOpsHandler(deps), deps, `an-key-other-${k}`));
      }
      expect(elsewhere.size).toBeGreaterThan(1);
    });

    it('sends the masked records with the duplicate-rule waiver', async () => {
      // A duplicate rule can block an edit as it blocks a create, and a masked
      // record it refuses keeps its real values.
      const update = vi.fn().mockResolvedValue([{ success: true, id: '003000000000001' }]);
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        query: vi.fn(async () => answer([{ Id: '003000000000001', FirstName: 'Ada' }])),
        describe: vi.fn().mockResolvedValue(contactDescribe),
        sobject: vi.fn(() => ({ update })),
      } as never);
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

      await handler.handle(
        inboundRequest({
          id: 'an-waiver',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );

      const options = update.mock.calls[0][1] as { headers?: Record<string, string> } | undefined;
      expect(options?.headers?.['Sforce-Duplicate-Rule-Header']).toBe('allowSave=true');
      // And the target's assignment rules off: a masked case or lead is not
      // handed to whoever the rules route it to.
      expect(options?.headers?.['Sforce-Auto-Assign']).toBe('FALSE');
    });

    it('does not send the refusal of a run whose snapshot was not taken to the model: SandForge wrote it', async () => {
      const update = vi.fn();
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        query: vi.fn(async (soql: string) => {
          if (soql.startsWith('SELECT COUNT() ')) return answer([{ Id: '003000000000001' }]);
          throw new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd');
        }),
        describe: vi.fn().mockResolvedValue(contactDescribe),
        sobject: vi.fn(() => ({ update })),
      } as never);
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });
      const provider = vi.fn<AIProvider>(() =>
        Promise.resolve(JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 })),
      );
      deps.errorResolver = new ErrorResolver(provider);
      deps.broker = {
        postToWebview: vi.fn(),
        panelCount: 1,
        showFixSuggestion: vi.fn(),
      } as unknown as HandlerDeps['broker'];

      await handler.handle(
        inboundRequest({
          id: 'an-no-snapshot',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: {
            orgId: 'org-1',
            templateId: 'tpl-gdpr-standard',
            objects: ['Contact'],
            snapshot: true,
          },
        } as BaseMessage),
      );
      // The org's own error, which the snapshot failed on, may be asked about;
      // the refusal SandForge words around it is not.
      await vi.waitFor(() =>
        expect(posted().find((m) => m.type === 'dataops:error')?.payload).toMatchObject({
          code: 'SNAPSHOT_NOT_TAKEN',
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(update).not.toHaveBeenCalled();
      for (const [prompt] of provider.mock.calls) {
        expect(prompt).not.toContain('No snapshot was taken');
      }
    });

    it('tells the model the object and batch size a refused masking used', async () => {
      // Masking fails inside the same write loop as the restore, and needs the
      // same two lines to be answered usefully.
      const update = vi.fn().mockRejectedValue(new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd'));
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        query: vi.fn(async () => answer([{ Id: '003000000000001', FirstName: 'Ada' }])),
        describe: vi.fn().mockResolvedValue(contactDescribe),
        sobject: vi.fn(() => ({ update })),
      } as never);
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });
      const provider = vi.fn<AIProvider>(() =>
        Promise.resolve(JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 })),
      );
      deps.errorResolver = new ErrorResolver(provider);
      deps.broker = {
        postToWebview: vi.fn(),
        panelCount: 1,
        showFixSuggestion: vi.fn(),
      } as unknown as HandlerDeps['broker'];

      await handler.handle(
        inboundRequest({
          id: 'an-failed',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
        } as BaseMessage),
      );
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));

      const [prompt] = provider.mock.calls[0];
      expect(prompt).toContain('Module: dataops');
      expect(prompt).toContain('Operation: dataops:anonymize');
      expect(prompt).toContain('Target object: Contact');
      expect(prompt).toContain('Batch size: 200');
    });

    it('tells the user what the org said', async () => {
      await mixedAnonymize();

      const notes = posted().filter((m) => m.type === 'notification');
      expect(notes).toHaveLength(1);
      expect(notes[0].payload.message).toContain('FIELD_CUSTOM_VALIDATION_EXCEPTION');
    });

    describe('a masking run a cancel stopped', () => {
      let registry: BackgroundOperationRegistry;
      /** Lifecycle events the registry emitted, in order. */
      let events: string[];

      beforeEach(() => {
        registry = new BackgroundOperationRegistry();
        events = [];
        registry.onEvent((_operationId, type) => events.push(type));
        deps.infraServices = {
          productionGuard: new ProductionGuard(),
          backgroundRegistry: registry,
        } as unknown as NonNullable<HandlerDeps['infraServices']>;
      });

      /** 450 contacts to mask: three batches of the run's 200. */
      const contacts = Array.from({ length: 450 }, (_, i) => ({
        Id: `003${String(i).padStart(12, '0')}`,
        FirstName: `Person ${i}`,
      }));

      /** Run a masking over Contact then Lead, `update` answering each batch. */
      async function anonymizeWith(
        update: ReturnType<typeof vi.fn>,
      ): Promise<ReturnType<typeof vi.fn>> {
        const query = vi.fn(async (_soql: string) => answer(contacts));
        const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
        vi.mocked(getJsforceConnection).mockResolvedValue({
          query,
          describe: vi.fn().mockResolvedValue(contactDescribe),
          sobject: vi.fn(() => ({ update })),
        } as never);
        (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
          orgType: 'Sandbox',
        });

        await handler.handle(
          inboundRequest({
            id: 'an-cancel',
            type: 'dataops:anonymize',
            timestamp: Date.now(),
            payload: {
              orgId: 'org-1',
              templateId: 'tpl-gdpr-standard',
              objects: ['Contact', 'Lead'],
            },
          } as BaseMessage),
        );
        return query;
      }

      /** Cancel what the registry lists as running, the way `execution:abort` does. */
      function cancelTheRun(): void {
        for (const running of registry.getActiveOperations()) registry.abort(running.operationId);
      }

      it('masks no batch after the cancel, and no object after it', async () => {
        // Nothing looked at a cancel: every batch of every object was masked.
        const update = vi.fn(async (batch: unknown[]) => {
          cancelTheRun();
          return batch.map(() => ({ success: true }));
        });

        const query = await anonymizeWith(update);

        expect(update).toHaveBeenCalledTimes(1);
        // Both objects counted first; then one page read, of Contact alone.
        const pages = query.mock.calls
          .map(([soql]) => String(soql))
          .filter((soql) => !soql.startsWith('SELECT COUNT() '));
        expect(pages).toHaveLength(1);
        expect(pages[0]).toContain('FROM Contact ');
      });

      it('masks no batch of an object the cancel came before, the first included', async () => {
        // The run looks at the cancel once the object is read, and the
        // batches looked at it from the second on: a cancel that came as the
        // records were masked still sent the first two hundred.
        const mask = AnonymizationEngine.prototype.anonymize;
        const anonymize = vi
          .spyOn(AnonymizationEngine.prototype, 'anonymize')
          .mockImplementation(function (this: AnonymizationEngine, records, rules) {
            cancelTheRun();
            return mask.call(this, records, rules);
          });
        const update = vi.fn(async (batch: unknown[]) => batch.map(() => ({ success: true })));

        try {
          await anonymizeWith(update);
        } finally {
          anonymize.mockRestore();
        }

        expect(update).not.toHaveBeenCalled();
        expect(events).toEqual(['started', 'aborted']);
      });

      it('ends as aborted, with what it masked, answered and recorded', async () => {
        const store = new ConfigStore(new InMemoryConfigStoreBackend());
        store.initialize();
        deps.configStore = store;
        const update = vi.fn(async (batch: unknown[]) => {
          cancelTheRun();
          return batch.map(() => ({ success: true }));
        });

        await anonymizeWith(update);

        expect(events).toEqual(['started', 'aborted']);
        expect(posted().find((m) => m.type === 'operation:completed')?.payload).toMatchObject({
          result: { aborted: true, totalProcessed: 200, totalFailed: 0, totalNotMasked: 700 },
        });
        expect(posted().filter((m) => m.type === 'operation:failed')).toEqual([]);
        // What the cancel left, per object: the rest of Contact, and all of
        // Lead, which it never reached.
        expect(anonymizePayload()).toMatchObject({
          cancelled: true,
          status: 'partial',
          recordsProcessed: 200,
          recordsNotMasked: 700,
          objects: [
            { objectApiName: 'Contact', total: 450, processed: 200, failed: 0, notMasked: 250 },
            { objectApiName: 'Lead', total: 450, processed: 0, failed: 0, notMasked: 450 },
          ],
        });
        // The 200 masked stay masked: the trail keeps them, the run as
        // cancelled — the user stopped it, where partial read as a run the
        // org cut short — and the rows the cancel kept from the org as not sent.
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'anonymize_execute',
            outcome: 'cancelled',
            objects: [
              {
                objectApiName: 'Contact',
                created: 0,
                updated: 200,
                deleted: 0,
                failed: 0,
                notSent: 250,
              },
              {
                objectApiName: 'Lead',
                created: 0,
                updated: 0,
                deleted: 0,
                failed: 0,
                notSent: 450,
              },
            ],
          }),
        ]);
      });

      it('runs under the id of its request, listed in Live Operations, and ends there cancelled', async () => {
        const tracker = new LiveOperationTracker();
        handler.setLiveOperationTracker(tracker);
        /** How Live Operations listed the run while its first batch was written. */
        let whileWriting: unknown;
        const update = vi.fn(async (batch: unknown[]) => {
          whileWriting ??= { ...tracker.get('an-cancel') };
          // The page's Stop, and Live Operations' Cancel, name the run by its request.
          registry.abort('an-cancel');
          return batch.map(() => ({ success: true }));
        });

        await anonymizeWith(update);

        expect(update).toHaveBeenCalledTimes(1);
        expect(whileWriting).toMatchObject({ module: 'dataops', status: 'running' });
        expect(tracker.get('an-cancel')).toMatchObject({
          status: 'cancelled',
          atEnd: { records: 200, of: 900 },
        });
        expect(posted().find((m) => m.type === 'operation:completed')?.payload).toMatchObject({
          operationId: 'an-cancel',
        });
        tracker.dispose();
      });

      it('writes nothing when it is stopped before its first write, while it counts the rows', async () => {
        const store = new ConfigStore(new InMemoryConfigStoreBackend());
        store.initialize();
        deps.configStore = store;
        const update = vi.fn(async (batch: unknown[]) => batch.map(() => ({ success: true })));
        const query = vi.fn(async (soql: string) => {
          // The Stop comes before the run is registered: while it counts.
          if (soql.startsWith('SELECT COUNT() ')) registry.cancelBeforeStart('an-cancel');
          return answer(contacts);
        });
        const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
        vi.mocked(getJsforceConnection).mockResolvedValue({
          query,
          describe: vi.fn().mockResolvedValue(contactDescribe),
          sobject: vi.fn(() => ({ update })),
        } as never);
        (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
          orgType: 'Sandbox',
        });

        await handler.handle(
          inboundRequest({
            id: 'an-cancel',
            type: 'dataops:anonymize',
            timestamp: Date.now(),
            payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] },
          } as BaseMessage),
        );

        expect(update).not.toHaveBeenCalled();
        expect(posted().find((m) => m.type === 'dataops:error')?.payload).toMatchObject({
          code: 'ABORTED_BEFORE_START',
        });
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'anonymize_execute',
            outcome: 'stopped',
            details: { code: 'ABORTED_BEFORE_START' },
          }),
        ]);
      });

      it('still fails when the org refuses a batch while the cancel is pending', async () => {
        const update = vi.fn(async () => {
          cancelTheRun();
          throw new Error('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access');
        });

        await anonymizeWith(update);

        expect(posted().find((m) => m.type === 'operation:failed')?.payload).toMatchObject({
          error: 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access',
        });
        expect(
          posted().filter(
            (m) =>
              m.type === 'operation:completed' &&
              (m.payload.result as { aborted?: boolean } | undefined)?.aborted,
          ),
        ).toEqual([]);
      });
    });
  });

  describe('dataops:error correlation', () => {
    /**
     * `sendHandlerError` used to stamp `correlationId` only when handed the
     * request, as an optional 8th argument; its origin is now required, so
     * these tests pin the behaviour rather than a call-site habit.
     * `useMessageResponse` drops a response whose correlationId does
     * not match its own request — but accepts one carrying none, so an
     * uncorrelated `dataops:error` settled whichever dataops mutation was in
     * flight: a failed `backup:export` closed a running restore with the wrong
     * message.
     */
    function errors(): Array<BaseMessage & { correlationId?: string }> {
      return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map((c) => c[0] as BaseMessage)
        .filter((m) => m.type === 'dataops:error');
    }

    it('correlates a backup failure to the backup request', async () => {
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockRejectedValue(new Error('connection failed'));

      await handler.handle(
        inboundRequest({
          id: 'backup-req',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account'] },
        } as BaseMessage),
      );

      expect(errors()).toHaveLength(1);
      expect(errors()[0].correlationId).toBe('backup-req');
    });

    it('correlates a backup:export miss to the export request, not to a restore in flight', async () => {
      deps.configStore = {
        get: vi.fn(() => undefined),
        set: vi.fn(),
        getKeysByPrefix: vi.fn(() => []),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'export-req',
          type: 'backup:export',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', operationId: 'missing-op' },
        } as BaseMessage),
      );

      expect(errors()).toHaveLength(1);
      // The restore started under `restore-req` keeps running: this error is
      // addressed to the export, and the webview matches on correlationId.
      expect(errors()[0].correlationId).toBe('export-req');
      expect(errors()[0].correlationId).not.toBe('restore-req');
    });

    it('correlates a refused rollback to the rollback request', async () => {
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [] }),
        sobject: vi.fn(() => ({ upsert: vi.fn() })),
      } as never);
      deps.configStore = {
        get: vi.fn((key: string) =>
          key === 'backup:bk-1'
            ? {
                operationId: 'bk-1',
                orgId: 'org-OTHER',
                objects: [],
                totalRecords: 0,
              }
            : undefined,
        ),
        set: vi.fn(),
        getKeysByPrefix: vi.fn(() => []),
      } as unknown as HandlerDeps['configStore'];

      await handler.handle(
        inboundRequest({
          id: 'restore-req',
          type: 'dataops:rollback',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', operationId: 'bk-1' },
        } as BaseMessage),
      );

      expect(errors()).toHaveLength(1);
      expect(errors()[0].correlationId).toBe('restore-req');
    });
  });

  it('does not claim dataops:backup or the per-object masking lookup, which no page sends', async () => {
    const handler = new DataOpsHandler(createMockDeps());
    for (const type of ['dataops:backup', 'dataops:masking-templates-by-object']) {
      const msg = inboundRequest({ id: `req-${type}`, type, timestamp: Date.now() });
      expect(await handler.handle(msg)).toBe(false);
    }
  });
});

describe('DataOpsHandler — housekeeping after a written snapshot', () => {
  it('reports the backup as done when retention fails', async () => {
    // Pruning runs after the records are on disk. Told the snapshot failed, a
    // user takes it again or carries on without the one they already have.
    const deps = createMockDeps();
    vi.mocked(deps.configStore.getKeysByPrefix).mockImplementation(() => {
      throw new Error('storage is unhappy');
    });
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }] }),
      query: vi.fn().mockResolvedValue({ records: [] }),
    } as never);
    const handler = new DataOpsHandler(deps);

    await handler.handle({
      id: 'op-retention',
      type: 'backup:execute',
      payload: { orgId: 'org-1', objects: ['Account'] },
    } as never);

    const posted = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((c) => (c[0] as { type?: string }).type);
    expect(posted).toContain('dataops:backup:response');
    expect(posted.some((t) => t === 'dataops:error')).toBe(false);
  });
});

/**
 * A masking run read each object once, under the tier's row limit — 2,000
 * rows on a sandbox, 500 on production — and never masked the rows past it,
 * while its progress said n/n of what it had read and it reported success.
 * The org below holds more rows than a page and reads them the way Salesforce
 * does: a count, then pages honouring `WHERE Id > …`, `ORDER BY Id` and
 * `LIMIT`. What an update sends is written onto its rows, so each test can
 * say how many still hold their original values.
 */
describe('DataOpsHandler — a masking run over more rows than a page', () => {
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let registry: BackgroundOperationRegistry;
  let store: ConfigStore;

  /**
   * A Contact the CRUD/FLS check lets the run write, listing every field the
   * GDPR template masks: a field it did not list would be one the run could
   * not mask, which makes the run partial.
   */
  const contactDescribe = {
    name: 'Contact',
    label: 'Contact',
    createable: true,
    updateable: true,
    deletable: true,
    queryable: true,
    fields: [
      { name: 'Id', label: 'Id', type: 'id', createable: false, updateable: false },
      CREATED_DATE,
      ...[
        'FirstName',
        'LastName',
        'Email',
        'Phone',
        'MailingStreet',
        'MailingCity',
        'MailingPostalCode',
      ].map((name) => ({ name, label: name, type: 'string', createable: true, updateable: true })),
    ],
    recordTypeInfos: [],
    childRelationships: [],
  };

  /** What a run of the GDPR template selects of a contact, as the describe lists it. */
  const CONTACT_FIELDS = contactDescribe.fields
    .map((f) => f.name)
    .filter((name) => name !== 'CreatedDate')
    .join(', ');

  /** `count` contacts, their Ids in the order the org sorts them. */
  function contactsOf(count: number): Array<Record<string, unknown>> {
    return Array.from({ length: count }, (_, i) => ({
      Id: `003${String(i + 1).padStart(12, '0')}`,
      FirstName: `Person ${i + 1}`,
      // Long before any run.
      CreatedDate: '2026-01-05T09:00:00.000+0000',
    }));
  }

  /** How the org below departs from a well-behaved one. */
  interface OrgQuirks {
    /** The page, counted from 1, the org fails to read. */
    failPage?: number;
    /** Whether a page ignores where the one before ended, as no org should. */
    ignoreAfter?: boolean;
    /** Called once each update is answered, with how many were. */
    afterBatch?: (batchesWritten: number, conn: { limitInfo?: unknown }) => void;
    /** Whether the org refuses to update a row, which then keeps its values. */
    refuse?: (id: string) => boolean;
    /**
     * The update, counted from 1, whose answer never comes back: the org
     * commits the first `landed` rows of it, then the call throws `error`.
     */
    cutOff?: { batch: number; landed: number; error: Error };
  }

  /** An org holding `rows`, read and written the way Salesforce does. */
  function orgOf(rows: Array<Record<string, unknown>>, quirks: OrgQuirks = {}) {
    let pagesRead = 0;
    const conn: { limitInfo?: unknown } = {};
    const query = vi.fn(async (soql: string) => {
      const after = quirks.ignoreAfter ? undefined : /\bWHERE Id > '(\w+)'/.exec(soql)?.[1];
      if (soql.startsWith('SELECT COUNT() ')) {
        const counted = rows.filter((r) => after === undefined || String(r.Id) > after);
        return { totalSize: counted.length, records: [], done: true };
      }
      const inList = /\bWHERE Id IN \(([^)]*)\)/.exec(soql)?.[1];
      if (inList !== undefined) {
        const ids = new Set(inList.split(',').map((id) => id.trim().replace(/'/g, '')));
        const found = rows.filter((r) => ids.has(String(r.Id))).map((r) => ({ ...r }));
        return { totalSize: found.length, records: found, done: true };
      }
      // Every contact was created long before any run.
      if (soql.includes('CreatedDate >= ')) return { totalSize: 0, records: [], done: true };
      pagesRead += 1;
      if (pagesRead === quirks.failPage) {
        throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
      }
      const limit = Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? rows.length);
      const page = rows
        .filter((r) => after === undefined || String(r.Id) > after)
        .slice(0, limit)
        .map((r) => ({ ...r }));
      return { totalSize: page.length, records: page, done: true };
    });
    const update = vi.fn(async (batch: Array<Record<string, unknown>>) => {
      if (quirks.cutOff && update.mock.calls.length === quirks.cutOff.batch) {
        for (const sent of batch.slice(0, quirks.cutOff.landed)) {
          Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
        }
        throw quirks.cutOff.error;
      }
      const answers = batch.map((sent) => {
        if (quirks.refuse?.(String(sent.Id))) {
          return {
            success: false,
            errors: [{ message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: blocked by a rule' }],
          };
        }
        Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
        return { success: true, id: sent.Id };
      });
      quirks.afterBatch?.(update.mock.calls.length, conn);
      return answers;
    });
    Object.assign(conn, {
      query,
      describe: vi.fn().mockResolvedValue(contactDescribe),
      sobject: vi.fn(() => ({ update })),
    });
    return { conn, query, update };
  }

  /**
   * Mask the org's contacts with the GDPR template, the way the page asks;
   * with `resumeFrom`, the way its Resume asks.
   */
  async function maskContacts(
    conn: object,
    orgType = 'Sandbox',
    resumeFrom?: string,
    templateId = 'tpl-gdpr-standard',
    run: { id?: string; organizationId?: string } = {},
  ): Promise<void> {
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
      orgType,
      ...(run.organizationId !== undefined ? { orgId: run.organizationId } : {}),
    });
    await handler.handle(
      inboundRequest({
        id: run.id ?? 'an-pages',
        type: 'dataops:anonymize',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          templateId,
          objects: ['Contact'],
          ...(resumeFrom !== undefined ? { resumeFrom } : {}),
        },
      } as BaseMessage),
    );
  }

  /** Where the last run of a template on the org stopped, as the store keeps it. */
  function checkpointOf(templateId = 'tpl-gdpr-standard'):
    | {
        id: string;
        objects: Array<{
          objectApiName: string;
          done: boolean;
          afterId?: string;
          refused: string[];
        }>;
      }
    | undefined {
    return stoppingPointOf(store, 'org-1', templateId);
  }

  /** The ids every update call sent, from call `from` on. */
  function idsSent(update: ReturnType<typeof vi.fn>, from = 0): string[] {
    return update.mock.calls
      .slice(from)
      .flatMap(([batch]) => (batch as Array<Record<string, unknown>>).map((r) => String(r.Id)));
  }

  /** The last message of a type the handler posted. */
  function last(type: string): (BaseMessage & { payload: Record<string, unknown> }) | undefined {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type)
      .at(-1);
  }

  /** Every progress the run posted, in order. */
  function progress(): Array<Record<string, unknown>> {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === 'operation:progress')
      .map((m) => m.payload);
  }

  /** The pages the run asked for, its counts left out. */
  function pagesAsked(query: ReturnType<typeof vi.fn>): string[] {
    return query.mock.calls
      .map(([soql]) => String(soql))
      .filter((soql) => !/^SELECT COUNT/.test(soql) && !createdSince(soql));
  }

  /** Whether a statement reads, as a run ends, the contacts created since it began. */
  const createdSince = (soql: string): boolean =>
    /^SELECT Id FROM Contact WHERE CreatedDate >= \S+ ORDER BY Id LIMIT \d+$/.test(soql);

  /** How many rows still hold the first name they had before the run. */
  function unmasked(rows: Array<Record<string, unknown>>): number {
    return rows.filter((r, i) => r.FirstName === `Person ${i + 1}`).length;
  }

  /** Cancel what the registry lists as running, the way `execution:abort` does. */
  function cancelTheRun(): void {
    for (const running of registry.getActiveOperations()) registry.abort(running.operationId);
  }

  /** The masking run's entry in the audit trail. */
  function audited(): unknown[] {
    return new AuditTrailStore(store).list().entries;
  }

  beforeEach(() => {
    deps = createMockDeps();
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    deps.configStore = store;
    registry = new BackgroundOperationRegistry();
    deps.infraServices = {
      productionGuard: new ProductionGuard(),
      backgroundRegistry: registry,
    } as unknown as NonNullable<HandlerDeps['infraServices']>;
    handler = new DataOpsHandler(deps);
  });

  it('masks all 2,500 rows, a page at a time, and counts its progress against the 2,500 the org counted', async () => {
    const rows = contactsOf(2500);
    const { conn, query, update } = orgOf(rows);

    await maskContacts(conn);

    // Two pages of a sandbox's 2,000 rows, the second after the last row of
    // the first.
    expect(pagesAsked(query)).toEqual([
      `SELECT ${CONTACT_FIELDS}, CreatedDate FROM Contact ORDER BY Id LIMIT 2000`,
      `SELECT ${CONTACT_FIELDS}, CreatedDate FROM Contact WHERE Id > '${String(rows[1999].Id)}' ORDER BY Id LIMIT 2000`,
    ]);
    // Then one read, by Id alone, of those created since it began.
    const asked = query.mock.calls.map(([soql]) => String(soql));
    expect(createdSince(asked.filter((soql) => !TIED_COUNT.test(soql)).at(-1) ?? '')).toBe(true);
    // The first page written back, all ten batches of it, before the second
    // is read: the run holds one page, whatever the object holds.
    const secondPage = query.mock.calls.findIndex(([soql]) => String(soql).includes('WHERE Id >'));
    expect(update.mock.invocationCallOrder[9]).toBeLessThan(
      query.mock.invocationCallOrder[secondPage],
    );
    expect(update.mock.calls.flatMap(([batch]) => batch)).toHaveLength(2500);
    expect(unmasked(rows)).toBe(0);
    expect(progress().at(-1)).toMatchObject({
      percentage: 100,
      processedRecords: 2500,
      totalRecords: 2500,
    });
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsProcessed: 2500,
      recordsNotMasked: 0,
      objects: [{ objectApiName: 'Contact', total: 2500, processed: 2500, notMasked: 0 }],
    });
  });

  it('masks every row of a production org too, five hundred to a page', async () => {
    const rows = contactsOf(1200);
    const { conn, query } = orgOf(rows);

    await maskContacts(conn, 'Production');

    expect(pagesAsked(query).map((soql) => /LIMIT (\d+)$/.exec(soql)?.[1])).toEqual([
      '500',
      '500',
      '500',
    ]);
    expect(unmasked(rows)).toBe(0);
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsProcessed: 1200,
    });
  });

  it('records a run the user cancelled before it masked a row as stopped, under the code that says so', async () => {
    const rows = contactsOf(300);
    const { conn, query, update } = orgOf(rows);
    // The cancel lands while the first page is read: nothing is written.
    const read = query.getMockImplementation();
    if (!read) throw new Error('the org reads nothing');
    query.mockImplementation(async (soql: string) => {
      if (!soql.startsWith('SELECT COUNT() ')) cancelTheRun();
      return read(soql);
    });

    await maskContacts(conn);

    expect(update).not.toHaveBeenCalled();
    expect(unmasked(rows)).toBe(300);
    // Recorded as partial, a run that masked nothing read as one the org had
    // refused part of.
    expect(audited()).toEqual([
      expect.objectContaining({
        action: 'anonymize_execute',
        outcome: 'stopped',
        details: expect.objectContaining({ code: 'RUN_CANCELLED' }),
      }),
    ]);
  });

  it('stops at a cancel after the first page, recorded as cancelled, and counts the 500 rows it never reached', async () => {
    const rows = contactsOf(2500);
    const { conn, query } = orgOf(rows, {
      afterBatch: (written) => {
        if (written === 10) cancelTheRun();
      },
    });

    await maskContacts(conn);

    expect(pagesAsked(query)).toHaveLength(1);
    expect(unmasked(rows)).toBe(500);
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'partial',
      cancelled: true,
      recordsProcessed: 2000,
      recordsNotMasked: 500,
      objects: [
        { objectApiName: 'Contact', total: 2500, processed: 2000, failed: 0, notMasked: 500 },
      ],
    });
    expect(audited()).toEqual([
      expect.objectContaining({
        action: 'anonymize_execute',
        outcome: 'cancelled',
        objects: [
          {
            objectApiName: 'Contact',
            created: 0,
            updated: 2000,
            deleted: 0,
            failed: 0,
            notSent: 500,
          },
        ],
      }),
    ]);
    expect(vi.mocked(deps.log).mock.calls.map(([line]) => line)).toContainEqual(
      expect.stringMatching(/cancelled: 500 record\(s\) not masked — Contact 500$/),
    );
    expect(last('notification')?.payload).toMatchObject({ level: 'warning' });
    expect(String(last('notification')?.payload.message)).toContain(
      '500 still hold their original values (Contact 500)',
    );
  });

  it('leaves the run partial, never a success, when the org fails to read a page, and says what it left', async () => {
    const rows = contactsOf(2500);
    const { conn } = orgOf(rows, { failPage: 2 });

    await maskContacts(conn);

    expect(unmasked(rows)).toBe(500);
    expect(last('dataops:anonymize:response')).toBeUndefined();
    // The org's own words go to the fix suggestion; the counts go beside them.
    expect(last('operation:failed')?.payload).toMatchObject({
      error: 'QUERY_TIMEOUT: Your query request was running for too long.',
      recordsProcessed: 2000,
      recordsNotMasked: 500,
      objects: [
        { objectApiName: 'Contact', total: 2500, processed: 2000, failed: 0, notMasked: 500 },
      ],
    });
    expect(last('dataops:error')?.payload.message).toBe(
      'QUERY_TIMEOUT: Your query request was running for too long. — 2000 masked before it ' +
        'stopped; 500 still hold their original values (Contact 500).',
    );
    expect(audited()).toEqual([
      expect.objectContaining({
        outcome: 'partial',
        objects: [
          {
            objectApiName: 'Contact',
            created: 0,
            updated: 2000,
            deleted: 0,
            failed: 0,
            notSent: 500,
          },
        ],
      }),
    ]);
  });

  it('fails, having masked nothing, when the org fails to read the first page', async () => {
    const rows = contactsOf(2500);
    const { conn, update } = orgOf(rows, { failPage: 1 });

    await maskContacts(conn);

    expect(update).not.toHaveBeenCalled();
    expect(String(last('dataops:error')?.payload.message)).toContain(
      '0 masked before it stopped; 2500 still hold their original values (Contact 2500).',
    );
    expect(audited()).toEqual([
      expect.objectContaining({
        outcome: 'failure',
        objects: [
          {
            objectApiName: 'Contact',
            created: 0,
            updated: 0,
            deleted: 0,
            failed: 0,
            notSent: 2500,
          },
        ],
      }),
    ]);
  });

  it('makes no call once the org has used 95% of its daily API requests, and says what it left', async () => {
    const rows = contactsOf(2500);
    const { conn, query } = orgOf(rows, {
      afterBatch: (written, org) => {
        if (written === 10) org.limitInfo = { apiUsage: { used: 14_300, limit: 15_000 } };
      },
    });

    await maskContacts(conn);

    expect(pagesAsked(query)).toHaveLength(1);
    expect(unmasked(rows)).toBe(500);
    const response = last('dataops:anonymize:response')?.payload;
    expect(response).toMatchObject({
      status: 'partial',
      stoppedAtApiLimit: true,
      recordsProcessed: 2000,
      recordsNotMasked: 500,
    });
    expect(String(response?.message)).toContain(
      "stopped at 95% of the org's daily API requests (14300 of 15000): 2000 masked — " +
        '500 still hold their original values (Contact 500)',
    );
    // Neither a cancel nor a failure: a run that ended where it chose to.
    expect(last('operation:completed')?.payload).toMatchObject({
      result: { status: 'partial', totalNotMasked: 500 },
    });
    expect(last('operation:failed')).toBeUndefined();
    expect(audited()).toEqual([
      expect.objectContaining({
        outcome: 'partial',
        objects: [expect.objectContaining({ updated: 2000, notSent: 500 })],
      }),
    ]);
  });

  it('says that it masked all it counted, and stopped before it looked for what came meanwhile, when the last update reaches that 95%', async () => {
    const rows = contactsOf(500);
    const { conn } = orgOf(rows, {
      afterBatch: (written, org) => {
        if (written === 3) org.limitInfo = { apiUsage: { used: 14_300, limit: 15_000 } };
      },
    });

    await maskContacts(conn);

    expect(unmasked(rows)).toBe(0);
    const response = last('dataops:anonymize:response')?.payload;
    expect(response).toMatchObject({
      status: 'partial',
      stoppedAtApiLimit: true,
      recordsNotMasked: 0,
      lateNotCounted: ['Contact'],
    });
    expect(String(response?.message)).toContain(
      "stopped at 95% of the org's daily API requests (14300 of 15000): 500 masked — " +
        'every record it had counted. Run it again once the org has requests to spare. ' +
        'The run could not check whether records were created in Contact (the run was stopped first)',
    );
    expect(String(response?.message)).not.toContain('0 still hold');
  });

  it('completes, stopped by nothing, when the last request of its end reaches that 95%', async () => {
    const rows = contactsOf(500);
    const { conn, query } = orgOf(rows);
    const answer = query.getMockImplementation()!;
    query.mockImplementation(async (soql) => {
      if (soql.includes('CreatedDate >= ')) {
        Object.assign(conn, { limitInfo: { apiUsage: { used: 14_300, limit: 15_000 } } });
      }
      return answer(soql);
    });

    await maskContacts(conn);

    const response = last('dataops:anonymize:response')?.payload;
    expect(response).toMatchObject({
      status: 'success',
      message: 'Anonymization completed: 500 records processed.',
    });
    expect(response).not.toHaveProperty('stoppedAtApiLimit');
  });

  it('stops, rather than write a page twice, when the org answers the same page again', async () => {
    const rows = contactsOf(2500);
    const { conn, update } = orgOf(rows, { ignoreAfter: true });

    await maskContacts(conn);

    // The first page, written once; the second, the same rows, never written.
    expect(update).toHaveBeenCalledTimes(10);
    const error = String(last('dataops:error')?.payload.message);
    expect(error).toContain('does not end past the page before it');
    expect(error).toContain('500 still hold their original values (Contact 500)');
  });

  /**
   * A run that stops short, resumed. Every run used to start each object at
   * its first row: a second run masked again what the first had masked, and
   * an address already hashed — still an address — was hashed once more.
   */
  describe('resumed where it stopped', () => {
    it('masks the 500 rows a cancel left after the first page, and none of the 2,000 masked', async () => {
      const rows = contactsOf(2500);
      let cancelOnce = true;
      const { conn, query, update } = orgOf(rows, {
        afterBatch: (written) => {
          if (written === 10 && cancelOnce) {
            cancelOnce = false;
            cancelTheRun();
          }
        },
      });
      await maskContacts(conn);
      const firstPage = rows.slice(0, 2000).map((r) => ({ ...r }));
      const checkpoint = checkpointOf();
      expect(checkpoint).toMatchObject({
        objects: [
          { objectApiName: 'Contact', done: false, afterId: String(rows[1999].Id), refused: [] },
        ],
      });
      expect(String(last('dataops:anonymize:response')?.payload.message)).toContain(
        'Resume masks only what this run left.',
      );
      const callsBefore = update.mock.calls.length;
      const queriesBefore = query.mock.calls.length;

      await maskContacts(conn, 'Sandbox', checkpoint?.id);

      const resumedIds = idsSent(update, callsBefore);
      expect(resumedIds).toEqual(rows.slice(2000).map((r) => String(r.Id)));
      // The rows the first run masked keep what it wrote: masked once.
      expect(rows.slice(0, 2000)).toEqual(firstPage);
      expect(unmasked(rows)).toBe(0);
      // Counted and read from where the first run stopped.
      const asked = query.mock.calls
        .slice(queriesBefore)
        .map(([soql]) => String(soql))
        .filter((soql) => !TIED_COUNT.test(soql));
      expect(asked.slice(0, -1)).toEqual([
        `SELECT COUNT() FROM Contact WHERE Id > '${String(rows[1999].Id)}'`,
        `SELECT ${CONTACT_FIELDS}, CreatedDate FROM Contact WHERE Id > '${String(rows[1999].Id)}' ORDER BY Id LIMIT 2000`,
      ]);
      expect(createdSince(asked.at(-1)!)).toBe(true);
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsProcessed: 500,
        recordsNotMasked: 0,
        objects: [{ objectApiName: 'Contact', total: 500, processed: 500, notMasked: 0 }],
      });
      // Finished: nothing is left to resume.
      expect(checkpointOf()).toBeUndefined();
    });

    it('keeps, through every resume, the run whose snapshot holds the values, and names it and the org in each entry', async () => {
      // A large org stopped twice at the API limit: `--resume --verify`
      // verifies the snapshot the first run took, and step 3 of Back into
      // service attributes each run by the Organization Id its entry keeps.
      const organizationId = '00Dxx0000001gPLEA2';
      const rows = contactsOf(2500);
      const { conn } = orgOf(rows, {
        afterBatch: (written) => {
          if (written === 4 || written === 8) cancelTheRun();
        },
      });
      await maskContacts(conn, 'Sandbox', undefined, undefined, { id: 'run-1', organizationId });
      expect(checkpointOf()?.id).toBe('run-1');

      await maskContacts(conn, 'Sandbox', 'run-1', undefined, { id: 'run-2', organizationId });
      // Stopped again: a page that resumes still names the first run.
      expect(checkpointOf()?.id).toBe('run-1');

      await maskContacts(conn, 'Sandbox', 'run-1', undefined, { id: 'run-3', organizationId });
      expect(unmasked(rows)).toBe(0);
      expect(checkpointOf()).toBeUndefined();

      const runs = (audited() as AuditLogEntry[]).filter(
        (one) => one.action === 'anonymize_execute',
      );
      const startedAt = expect.any(String);
      expect(runs.map((one) => [one.operationId, one.outcome, one.details])).toEqual(
        expect.arrayContaining([
          ['run-1', 'cancelled', { organizationId, keptNoValues: true, startedAt }],
          [
            'run-2',
            'cancelled',
            { organizationId, resumes: 'run-1', keptNoValues: true, startedAt },
          ],
          ['run-3', 'success', { organizationId, resumes: 'run-1', keptNoValues: true, startedAt }],
        ]),
      );
      expect(runs).toHaveLength(3);
    });

    it('resumes after the last batch the org answered when a cancel comes between two batches', async () => {
      const rows = contactsOf(1000);
      let cancelOnce = true;
      const { conn, update } = orgOf(rows, {
        afterBatch: (written) => {
          if (written === 2 && cancelOnce) {
            cancelOnce = false;
            cancelTheRun();
          }
        },
      });
      await maskContacts(conn);
      expect(checkpointOf()?.objects[0]).toMatchObject({ afterId: String(rows[399].Id) });

      await maskContacts(conn, 'Sandbox', checkpointOf()?.id);

      expect(idsSent(update, 2)).toEqual(rows.slice(400).map((r) => String(r.Id)));
      expect(new Set(idsSent(update)).size).toBe(1000);
      expect(unmasked(rows)).toBe(0);
    });

    it('tries again, by Id and first, the rows the org refused, and keeps those it refuses again', async () => {
      const rows = contactsOf(300);
      const blocked = new Set([String(rows[4].Id), String(rows[9].Id)]);
      const { conn, query, update } = orgOf(rows, { refuse: (id) => blocked.has(id) });
      await maskContacts(conn);
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'partial',
        recordsFailed: 2,
      });
      expect(checkpointOf()?.objects).toEqual([
        expect.objectContaining({ objectApiName: 'Contact', done: true, refused: [...blocked] }),
      ]);

      // The rule is fixed for one of the two.
      blocked.delete(String(rows[9].Id));
      const callsBefore = update.mock.calls.length;
      const queriesBefore = query.mock.calls.length;
      await maskContacts(conn, 'Sandbox', checkpointOf()?.id);

      expect(idsSent(update, callsBefore)).toEqual([String(rows[4].Id), String(rows[9].Id)]);
      const asked = query.mock.calls
        .slice(queriesBefore)
        .map(([soql]) => String(soql))
        .filter((soql) => !TIED_COUNT.test(soql));
      expect(asked.slice(0, -1)).toEqual([
        `SELECT ${CONTACT_FIELDS} FROM Contact WHERE Id IN ('${String(rows[4].Id)}', '${String(rows[9].Id)}')`,
      ]);
      expect(createdSince(asked.at(-1)!)).toBe(true);
      expect(rows[9].FirstName).not.toBe('Person 10');
      expect(rows[4].FirstName).toBe('Person 5');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'partial',
        recordsProcessed: 1,
        recordsFailed: 1,
        objects: [{ objectApiName: 'Contact', total: 2, processed: 1, failed: 1, notMasked: 1 }],
      });
      expect(checkpointOf()?.objects).toEqual([
        expect.objectContaining({
          objectApiName: 'Contact',
          done: true,
          refused: [String(rows[4].Id)],
        }),
      ]);
    });

    it('reads back the rows of an update whose answer never came, and masks none of them twice', async () => {
      // The second update went out and its answer was lost: the org took the
      // first 120 of its 200 rows. The checkpoint stayed at the first batch,
      // so a resume sent all 200 again, and masked those 120 a second time,
      // another way.
      const rows = contactsOf(600);
      const { conn, query, update } = orgOf(rows, {
        cutOff: {
          batch: 2,
          landed: 120,
          error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
        },
      });
      await maskContacts(conn);
      const landed = rows.slice(200, 320).map((r) => ({ ...r }));
      expect(rows.slice(200, 320).every((r, i) => r.FirstName !== `Person ${i + 201}`)).toBe(true);
      const checkpoint = checkpointOf() as
        | { id: string; objects: Array<{ afterId?: string; unconfirmed?: Array<{ id: string }> }> }
        | undefined;
      expect(checkpoint?.objects[0]?.afterId).toBe(String(rows[399].Id));
      expect(checkpoint?.objects[0]?.unconfirmed?.map((row) => row.id)).toEqual(
        rows.slice(200, 400).map((r) => String(r.Id)),
      );
      // Sent, and failed with no answer: counted apart, as rows that may be masked.
      expect(audited().at(-1)).toMatchObject({
        outcome: 'partial',
        objects: [
          {
            objectApiName: 'Contact',
            updated: 200,
            failed: 200,
            mayHaveBeenWritten: 200,
            notSent: 200,
          },
        ],
      });
      const callsBefore = update.mock.calls.length;
      const queriesBefore = query.mock.calls.length;

      await maskContacts(conn, 'Sandbox', checkpoint?.id);

      // Read back first; only the 80 rows still holding their values are sent.
      expect(query.mock.calls[queriesBefore + 1]?.[0]).toBe(
        `SELECT ${CONTACT_FIELDS} FROM Contact WHERE Id IN (${rows
          .slice(200, 400)
          .map((r) => `'${String(r.Id)}'`)
          .join(', ')})`,
      );
      expect(idsSent(update, callsBefore)).toEqual(rows.slice(320).map((r) => String(r.Id)));
      // Masked once: the rows the lost call masked keep what it wrote.
      expect(rows.slice(200, 320)).toEqual(landed);
      expect(unmasked(rows)).toBe(0);
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsProcessed: 400,
        recordsNotMasked: 0,
      });
      expect(checkpointOf()).toBeUndefined();
    });

    it('sends again, as it was, an update the org never had', async () => {
      // Refused at the connection, the call wrote nothing: there is nothing to
      // read back, and the resume starts after the last batch answered.
      const rows = contactsOf(400);
      const { conn, update } = orgOf(rows, {
        cutOff: {
          batch: 2,
          landed: 0,
          error: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        },
      });
      await maskContacts(conn);
      expect(checkpointOf()?.objects[0]).toEqual({
        objectApiName: 'Contact',
        done: false,
        afterId: String(rows[199].Id),
        refused: [],
        // When the run began, for its resume to look from; no contact came since.
        meanwhile: { since: expect.any(String), records: 0, ids: [] },
      });
      const callsBefore = update.mock.calls.length;

      await maskContacts(conn, 'Sandbox', checkpointOf()?.id);

      expect(idsSent(update, callsBefore)).toEqual(rows.slice(200).map((r) => String(r.Id)));
      expect(unmasked(rows)).toBe(0);
    });

    it('masks every row again when Apply runs whole, and forgets where the last run stopped', async () => {
      const rows = contactsOf(2500);
      let cancelOnce = true;
      const { conn, query } = orgOf(rows, {
        afterBatch: (written) => {
          if (written === 10 && cancelOnce) {
            cancelOnce = false;
            cancelTheRun();
          }
        },
      });
      await maskContacts(conn);
      expect(checkpointOf()).toBeDefined();
      const queriesBefore = query.mock.calls.length;

      await maskContacts(conn);

      expect(query.mock.calls[queriesBefore]?.[0]).toBe('SELECT COUNT() FROM Contact');
      expect(last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsProcessed: 2500,
      });
      expect(checkpointOf()).toBeUndefined();
    });

    it('refuses to resume once the template’s rules changed since, and writes nothing', async () => {
      const templates = new AnonymizationTemplateStore(store);
      const mine = {
        id: 'tpl-mine',
        name: 'Mine',
        description: '',
        complianceFramework: 'custom' as const,
        rules: [{ fieldPattern: 'Contact.FirstName', ruleType: 'fake' as const, description: '' }],
        saved: true as const,
        createdAt: '2026-10-01T10:00:00.000Z',
      };
      templates.save(mine);
      const rows = contactsOf(2500);
      let cancelOnce = true;
      const { conn, update } = orgOf(rows, {
        afterBatch: (written) => {
          if (written === 10 && cancelOnce) {
            cancelOnce = false;
            cancelTheRun();
          }
        },
      });
      await maskContacts(conn, 'Sandbox', undefined, 'tpl-mine');
      const stopped = checkpointOf('tpl-mine');
      expect(stopped).toBeDefined();
      // The same template, its rule now another method.
      templates.save({ ...mine, rules: [{ ...mine.rules[0], ruleType: 'mask' }] });
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockClear();
      const callsBefore = update.mock.calls.length;

      await maskContacts(conn, 'Sandbox', stopped?.id, 'tpl-mine');

      expect(update.mock.calls.length).toBe(callsBefore);
      expect(getJsforceConnection).not.toHaveBeenCalled();
      expect(last('dataops:error')?.payload).toMatchObject({ code: 'NOTHING_TO_RESUME' });
    });

    it('offers no resume of a run given its own list of objects to a page that never gives one', async () => {
      // As it stands, pinned: a checkpoint is good for the objects its run
      // addressed, and the coverage check looks it up under every object of
      // the template, which is what the page runs. No caller in the product
      // names a list — the page never does, Automation has no masking step,
      // and no command line masks — so only a run like the ones here, which
      // name Contact alone, keeps such a checkpoint, and only a run naming the
      // same list resumes it.
      const rows = contactsOf(2500);
      let cancelOnce = true;
      const { conn, update } = orgOf(rows, {
        afterBatch: (written) => {
          if (written === 10 && cancelOnce) {
            cancelOnce = false;
            cancelTheRun();
          }
        },
      });
      await maskContacts(conn);
      const stopped = checkpointOf();
      expect(stopped).toBeDefined();

      await handler.handle(
        inboundRequest({
          id: 'cov-listed',
          type: 'dataops:anonymize:coverage',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard' },
        } as BaseMessage),
      );
      expect(last('dataops:anonymize:coverage:response')?.payload).not.toHaveProperty('checkpoint');

      const callsBefore = update.mock.calls.length;
      await handler.handle(
        inboundRequest({
          id: 'an-page-resume',
          type: 'dataops:anonymize',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', resumeFrom: stopped?.id },
        } as BaseMessage),
      );
      expect(update.mock.calls.length).toBe(callsBefore);
      expect(last('dataops:error')?.payload).toMatchObject({ code: 'NOTHING_TO_RESUME' });
      expect(checkpointOf()?.id).toBe(stopped?.id);
    });

    it('refuses a resume that names another run than the one kept', async () => {
      const rows = contactsOf(300);
      const { conn, update } = orgOf(rows, { refuse: (id) => id === String(rows[0].Id) });
      await maskContacts(conn);
      const callsBefore = update.mock.calls.length;

      await maskContacts(conn, 'Sandbox', 'a-run-since-replaced');

      expect(update.mock.calls.length).toBe(callsBefore);
      expect(last('dataops:error')?.payload).toMatchObject({ code: 'NOTHING_TO_RESUME' });
      expect(checkpointOf()?.objects[0]?.refused).toEqual([String(rows[0].Id)]);
    });

    describe('the names it makes up', () => {
      /** A Contact whose names and address the GDPR template makes up, all writable. */
      const personDescribe = {
        ...contactDescribe,
        fields: contactDescribe.fields.map((f) =>
          f.name === 'Email' ? { ...f, type: 'email' } : f,
        ),
      };

      /** `count` contacts holding a name and an address each, in Id order. */
      function peopleOf(count: number): Array<Record<string, unknown>> {
        return contactsOf(count).map((row, i) => ({
          ...row,
          LastName: `Surname ${i + 1}`,
          Email: `person.${i + 1}@mail.test`,
        }));
      }

      /** An org of `rows` whose run a cancel stops once the first page is written. */
      function orgStoppedAfterFirstPage(rows: Array<Record<string, unknown>>) {
        let cancelOnce = true;
        const org = orgOf(rows, {
          afterBatch: (written) => {
            if (written === 10 && cancelOnce) {
              cancelOnce = false;
              cancelTheRun();
            }
          },
        });
        Object.assign(org.conn, { describe: vi.fn().mockResolvedValue(personDescribe) });
        return org;
      }

      /** What every update sent, the names and the address of each row. */
      function written(update: ReturnType<typeof vi.fn>) {
        const sent = update.mock.calls.flatMap(
          ([batch]) => batch as Array<Record<string, unknown>>,
        );
        return {
          ids: sent.map((r) => String(r.Id)),
          names: sent.map((r) => `${String(r.FirstName)} ${String(r.LastName)}`),
          emails: sent.map((r) => String(r.Email)),
        };
      }

      it('gives no name and no address twice across a run and its resume', async () => {
        const rows = peopleOf(2500);
        const { conn, update } = orgStoppedAfterFirstPage(rows);
        await maskContacts(conn);
        const checkpoint = checkpointOf();
        expect(written(update).ids).toHaveLength(2000);

        await maskContacts(conn, 'Sandbox', checkpoint?.id);

        const { ids, names, emails } = written(update);
        // Each row written once, the 2,000 of the run and the 500 of the resume.
        expect(new Set(ids).size).toBe(2500);
        expect(ids).toHaveLength(2500);
        // Started with none given, the resume handed out again about a fifth
        // of the names the run had written on its first 2,000 rows.
        expect(new Set(names).size).toBe(2500);
        expect(new Set(emails).size).toBe(2500);
        expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
      });

      it('keeps the names counted, not the rows’ values, in the checkpoint', async () => {
        const rows = peopleOf(2500);
        const { conn } = orgStoppedAfterFirstPage(rows);
        await maskContacts(conn);

        const kept = stoppingPointOf(store, 'org-1', 'tpl-gdpr-standard');
        const namesGiven = String(kept?.namesGiven);
        expect(namesGiven).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
        // Counts by name, compressed: a few kilobytes whatever the rows hold.
        expect(namesGiven.length).toBeLessThan(10_000);
        const everything = JSON.stringify(kept);
        for (const row of rows.slice(0, 2000)) {
          expect(everything).not.toContain(String(row.Email));
        }
      });

      it('resumes a run kept before the names were, as resumes did, and says it cannot promise new names', async () => {
        const rows = peopleOf(2500);
        const { conn, update } = orgStoppedAfterFirstPage(rows);
        await maskContacts(conn);
        keptByEarlierVersion(store, 'org-1', 'tpl-gdpr-standard');
        editStoppingPoint(store, 'org-1', 'tpl-gdpr-standard', ({ namesGiven, ...before }) => {
          expect(namesGiven).toBeDefined();
          return before;
        });
        const kept = stoppingPointOf(store, 'org-1', 'tpl-gdpr-standard');

        await maskContacts(conn, 'Sandbox', String(kept?.id));

        expect(written(update).ids.slice(2000)).toEqual(rows.slice(2000).map((r) => String(r.Id)));
        expect(unmaskedNames(rows)).toBe(0);
        expect(last('dataops:anonymize:response')?.payload).toMatchObject({
          status: 'success',
          recordsProcessed: 500,
        });
        expect(deps.log).toHaveBeenCalledWith(
          expect.stringContaining(
            'the run it resumes kept no record of the names it made up, so this one may give ' +
              'again a name or an address that run gave.',
          ),
        );
      });

      /** How many rows still hold the first name they had. */
      function unmaskedNames(rows: Array<Record<string, unknown>>): number {
        return rows.filter((r, i) => r.FirstName === `Person ${i + 1}`).length;
      }
    });
  });
});

/**
 * Templates of the user's own. The library used to be the four that ship:
 * nothing could be added to it, and the Create Template button said so.
 */
describe('DataOpsHandler — templates the user saves', () => {
  let deps: HandlerDeps;
  let handler: DataOpsHandler;

  beforeEach(() => {
    deps = createMockDeps();
    // The real store over memory, as globalState keeps it between sessions.
    let data: Record<string, ConfigEntry> = {};
    const configStore = new ConfigStore({
      getData: () => data,
      setData: (next) => {
        data = next;
      },
    });
    configStore.initialize();
    deps.configStore = configStore;
    handler = new DataOpsHandler(deps);
  });

  /** Everything the handler posted, in order. */
  function posted(): Array<BaseMessage & { payload: Record<string, unknown> }> {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
  }

  /** The last message of a type the handler posted. */
  function last(type: string): (BaseMessage & { payload: Record<string, unknown> }) | undefined {
    return posted()
      .filter((m) => m.type === type)
      .at(-1);
  }

  async function send(type: string, payload: Record<string, unknown>, id = type): Promise<void> {
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
  }

  async function listed(): Promise<Array<Record<string, unknown>>> {
    await send('dataops:anonymization-templates', {}, `list-${posted().length}`);
    const response = last('dataops:anonymization-templates:response');
    return response?.payload.templates as Array<Record<string, unknown>>;
  }

  const rules = [
    { fieldPattern: 'Contact.FirstName', ruleType: 'fake' },
    { fieldPattern: 'Contact.Phone', ruleType: 'mask' },
  ];

  it('saves rules as a named template, listed after the ones that ship and marked as saved', async () => {
    const shipped = await listed();

    await send('dataops:anonymization-template:save', { name: '  Support desk  ', rules });

    const saved = last('dataops:anonymization-template:save:response')?.payload.template as Record<
      string,
      unknown
    >;
    expect(saved).toMatchObject({
      name: 'Support desk',
      complianceFramework: 'custom',
      saved: true,
      rules: [
        { fieldPattern: 'Contact.FirstName', ruleType: 'fake', description: '' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask', description: '' },
      ],
    });
    const all = await listed();
    expect(all).toHaveLength(shipped.length + 1);
    expect(all.at(-1)).toEqual(saved);
    // When it was saved orders the list, and goes to the page with neither.
    expect(saved).not.toHaveProperty('createdAt');
    expect(shipped.every((t) => t.saved === undefined)).toBe(true);
  });

  it('keeps a saved template for the next session, which opens the same store', async () => {
    await send('dataops:anonymization-template:save', { name: 'Support desk', rules });

    handler = new DataOpsHandler(deps);
    expect((await listed()).map((t) => t.name)).toContain('Support desk');
  });

  it('masks with a saved template the way it masks with one that ships', async () => {
    await send('dataops:anonymization-template:save', {
      name: 'First names only',
      rules: [{ fieldPattern: 'Contact.FirstName', ruleType: 'nullify' }],
    });
    const templateId = (
      last('dataops:anonymization-template:save:response')?.payload.template as { id: string }
    ).id;

    const update = vi.fn().mockResolvedValue([{ success: true, id: '003000000000001' }]);
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: vi.fn(async () =>
        answer([{ Id: '003000000000001', FirstName: 'Ada', LastName: 'Lovelace' }]),
      ),
      describe: vi.fn().mockResolvedValue({
        name: 'Contact',
        label: 'Contact',
        createable: true,
        updateable: true,
        deletable: true,
        queryable: true,
        fields: [
          { name: 'Id', label: 'Id', type: 'id', createable: false, updateable: false },
          CREATED_DATE,
          {
            name: 'FirstName',
            label: 'First Name',
            type: 'string',
            createable: true,
            updateable: true,
          },
          {
            name: 'LastName',
            label: 'Last Name',
            type: 'string',
            createable: true,
            updateable: true,
          },
        ],
        recordTypeInfos: [],
        childRelationships: [],
      }),
      sobject: vi.fn(() => ({ update })),
    } as never);
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

    // No object named: the run addresses the objects the template's rules do.
    await send('dataops:anonymize', { orgId: 'org-1', templateId });

    expect(last('dataops:error')).toBeUndefined();
    expect(update).toHaveBeenCalledTimes(1);
    // The field the rule masks, and the Id to find the record by: a field the
    // template does not name stays in the org as it is, unsent.
    const [record] = update.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(record).toEqual({ Id: '003000000000001', FirstName: null });
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({
      templateId,
      status: 'success',
      recordsProcessed: 1,
    });
  });

  it('matches a field whatever its case, as Salesforce matches it, and refuses none for it', async () => {
    await send('dataops:anonymization-template:save', {
      name: 'Names',
      rules: [
        { fieldPattern: 'Contact.FirstName', ruleType: 'nullify' },
        { fieldPattern: 'Contact.lastname', ruleType: 'nullify' },
      ],
    });
    const templateId = (
      last('dataops:anonymization-template:save:response')?.payload.template as { id: string }
    ).id;
    const update = vi.fn().mockResolvedValue([{ success: true, id: '003000000000001' }]);
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: vi.fn(async () =>
        answer([{ Id: '003000000000001', FirstName: 'Ada', LastName: 'Lovelace' }]),
      ),
      describe: vi.fn().mockResolvedValue(describeOf('Contact', ['FirstName', 'LastName'])),
      sobject: vi.fn(() => ({ update })),
    } as never);
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

    await send('dataops:anonymize', { orgId: 'org-1', templateId });

    const [record] = update.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(record).toEqual({ Id: '003000000000001', FirstName: null, LastName: null });
    expect(last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
  });

  /** A describe of `name` listing `fields`, each writable unless `readOnly` names it. */
  function describeOf(
    name: string,
    fields: string[],
    options: { updateable?: boolean; readOnly?: string[] } = {},
  ) {
    return {
      name,
      label: name,
      createable: true,
      updateable: options.updateable ?? true,
      deletable: true,
      queryable: true,
      fields: [
        { name: 'Id', label: 'Id', type: 'id', createable: false, updateable: false },
        CREATED_DATE,
        ...fields.map((field) => ({
          name: field,
          label: field,
          type: 'string',
          createable: !(options.readOnly ?? []).includes(field),
          updateable: !(options.readOnly ?? []).includes(field),
        })),
      ],
      recordTypeInfos: [],
      childRelationships: [],
    };
  }

  it('refuses a masking run once, naming every object and field the user may not update, before anything is asked, started or written', async () => {
    // Checked object by object as the run reached each one, the run masked
    // every contact, then stopped at the leads, and named only them.
    await send('dataops:anonymization-template:save', {
      name: 'Two objects',
      rules: [
        { fieldPattern: 'Contact.FirstName', ruleType: 'nullify' },
        { fieldPattern: 'Contact.Phone', ruleType: 'nullify' },
        { fieldPattern: 'Lead.Email', ruleType: 'nullify' },
        { fieldPattern: 'Account.Name', ruleType: 'nullify' },
      ],
    });
    const templateId = (
      last('dataops:anonymization-template:save:response')?.payload.template as { id: string }
    ).id;
    const update = vi.fn().mockResolvedValue([{ success: true, id: '003000000000001' }]);
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: vi.fn(async () => answer([{ Id: '003000000000001', FirstName: 'Ada' }])),
      describe: vi.fn(async (name: string) =>
        name === 'Contact'
          ? describeOf('Contact', ['FirstName', 'Phone'], { readOnly: ['Phone'] })
          : name === 'Lead'
            ? describeOf('Lead', ['Email'], { updateable: false })
            : describeOf(name, ['Name']),
      ),
      sobject: vi.fn(() => ({ update })),
    } as never);
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });
    const check = vi.spyOn(deps.infraServices!.productionGuard!, 'check');

    await send('dataops:anonymize', { orgId: 'org-1', templateId });

    expect(update).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
    expect(posted().some((m) => m.type === 'operation:started')).toBe(false);
    const errors = posted().filter((m) => m.type === 'dataops:error');
    expect(errors).toHaveLength(1);
    expect(errors[0].payload.code).toBe('CRUD_FLS_DENIED');
    expect(String(errors[0].payload.message)).toBe(
      'CRUD_FLS_DENIED: nothing was written, as the connected user may not write all it ' +
        "would: fields [Phone] of 'Contact' are not updateable; User lacks 'update' " +
        "permission on 'Lead'.",
    );
    expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
      expect.objectContaining({
        action: 'anonymize_execute',
        outcome: 'stopped',
        details: { code: 'CRUD_FLS_DENIED' },
      }),
    ]);
  });

  it('saves a hash rule, which the run keys with the window’s key', async () => {
    await send('dataops:anonymization-template:save', {
      name: 'Emails hashed',
      rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
    });
    expect(last('dataops:error')).toBeUndefined();
    const templateId = (
      last('dataops:anonymization-template:save:response')?.payload.template as { id: string }
    ).id;

    const update = vi.fn().mockResolvedValue([{ success: true, id: '003000000000001' }]);
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: vi.fn(async () => answer([{ Id: '003000000000001', Email: 'ada@example.org' }])),
      describe: vi.fn().mockResolvedValue({
        name: 'Contact',
        label: 'Contact',
        createable: true,
        updateable: true,
        deletable: true,
        queryable: true,
        fields: [
          { name: 'Id', label: 'Id', type: 'id', createable: false, updateable: false },
          { name: 'Email', label: 'Email', type: 'email', createable: true, updateable: true },
        ],
        recordTypeInfos: [],
        childRelationships: [],
      }),
      sobject: vi.fn(() => ({ update })),
    } as never);
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

    await send('dataops:anonymize', { orgId: 'org-1', templateId });

    expect(last('dataops:error')).toBeUndefined();
    const [record] = update.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(record.Email).toMatch(/^sha256-[0-9a-f]{32}@example\.invalid$/);
  });

  it('saves a Truncate rule with its length, which the run applies: the first or the last characters, as the rule says', async () => {
    await send('dataops:anonymization-template:save', {
      name: 'Regions only',
      rules: [
        {
          fieldPattern: 'Contact.MailingPostalCode',
          ruleType: 'truncate',
          config: { truncateLength: 3, truncateKeep: 'first' },
        },
        { fieldPattern: 'Contact.Phone', ruleType: 'truncate', config: { truncateLength: 4 } },
        {
          fieldPattern: 'Contact.Title',
          ruleType: 'constant',
          config: { constantValue: 'Masked' },
        },
      ],
    });
    expect(last('dataops:error')).toBeUndefined();
    const templateId = (
      last('dataops:anonymization-template:save:response')?.payload.template as { id: string }
    ).id;

    const update = vi.fn().mockResolvedValue([{ success: true, id: '003000000000001' }]);
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: vi.fn(async () =>
        answer([
          {
            Id: '003000000000001',
            MailingPostalCode: '94105',
            Phone: '+1 415 555 0142',
            Title: 'Chief Scientist',
          },
        ]),
      ),
      describe: vi.fn().mockResolvedValue({
        name: 'Contact',
        label: 'Contact',
        createable: true,
        updateable: true,
        deletable: true,
        queryable: true,
        fields: ['MailingPostalCode', 'Phone', 'Title'].reduce(
          (fields, name) => [
            ...fields,
            { name, label: name, type: 'string', createable: true, updateable: true },
          ],
          [{ name: 'Id', label: 'Id', type: 'id', createable: false, updateable: false }],
        ),
        recordTypeInfos: [],
        childRelationships: [],
      }),
      sobject: vi.fn(() => ({ update })),
    } as never);
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });

    await send('dataops:anonymize', { orgId: 'org-1', templateId });

    expect(last('dataops:error')).toBeUndefined();
    const [record] = update.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(record).toEqual({
      Id: '003000000000001',
      MailingPostalCode: '941',
      Phone: '0142',
      Title: 'Masked',
    });
  });

  it('refuses a name a template already goes by, whatever its case', async () => {
    await send('dataops:anonymization-template:save', { name: 'gdpr standard', rules });

    expect(last('dataops:anonymization-template:save:response')).toBeUndefined();
    expect(last('dataops:error')?.payload).toMatchObject({ code: 'DUPLICATE_NAME' });
    expect(String(last('dataops:error')?.payload.message)).toContain('already exists');
  });

  it.each([
    ['a method that needs a value', [{ fieldPattern: 'Account.Website', ruleType: 'constant' }]],
    ['a field written without its object', [{ fieldPattern: 'Email', ruleType: 'fake' }]],
    [
      'a field with two rules',
      [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'contact.email', ruleType: 'mask' },
      ],
    ],
    ['no rule at all', []],
  ])('refuses %s, and saves nothing', async (_what, badRules) => {
    await send('dataops:anonymization-template:save', { name: 'Bad', rules: badRules });

    expect(last('dataops:error')?.payload).toMatchObject({ code: 'INVALID_PAYLOAD' });
    expect((await listed()).map((t) => t.name)).not.toContain('Bad');
  });

  it('deletes a saved template, which is then neither listed nor applied', async () => {
    await send('dataops:anonymization-template:save', { name: 'Support desk', rules });
    const templateId = (
      last('dataops:anonymization-template:save:response')?.payload.template as { id: string }
    ).id;

    await send('dataops:anonymization-template:delete', { templateId });

    expect(last('dataops:anonymization-template:delete:response')?.payload).toEqual({
      templateId,
      deleted: true,
    });
    expect((await listed()).map((t) => t.id)).not.toContain(templateId);

    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    const update = vi.fn();
    vi.mocked(getJsforceConnection).mockResolvedValue({
      sobject: vi.fn(() => ({ update })),
    } as never);
    await send('dataops:anonymize', { orgId: 'org-1', templateId });
    expect(update).not.toHaveBeenCalled();
  });

  it('says so when the template to delete was not there', async () => {
    await send('dataops:anonymization-template:delete', { templateId: 'tpl-saved-gone' });

    expect(last('dataops:anonymization-template:delete:response')?.payload).toEqual({
      templateId: 'tpl-saved-gone',
      deleted: false,
    });
  });

  it('refuses to delete a template that ships', async () => {
    await send('dataops:anonymization-template:delete', { templateId: 'tpl-gdpr-standard' });

    expect(last('dataops:anonymization-template:delete:response')).toBeUndefined();
    expect(last('dataops:error')?.payload).toMatchObject({ code: 'BUILT_IN' });
    expect((await listed()).map((t) => t.id)).toContain('tpl-gdpr-standard');
  });
});

describe('DataOpsHandler — a snapshot taken for a pipeline', () => {
  /** A connection that reads one record of each object and writes nothing. */
  function readOnlyConnection(
    query = vi.fn(async () => ({ records: [{ Id: '001' }], done: true })),
  ) {
    return {
      describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }, { name: 'Name' }] }),
      query,
      // A pipeline's Backup only reads: none of these may be reached.
      sobject: vi.fn(),
      soap: { undelete: vi.fn() },
    };
  }

  it('takes the snapshot the Backup button takes, into local storage, and says what it holds', async () => {
    const deps = createMockDeps();
    const conn = readOnlyConnection();
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    vi.mocked(deps.orgManager.getOrg).mockReturnValue({ orgType: 'Sandbox' } as never);
    const handler = new DataOpsHandler(deps);

    const taken = await handler.backupForPipeline({
      operationId: 'snap-1',
      orgId: 'org-1',
      objects: ['Account', 'Contact'],
    });

    expect(taken).toMatchObject({
      operationId: 'snap-1',
      totalRecords: 2,
      partial: false,
      objects: [
        { objectApiName: 'Account', recordCount: 1, truncated: false },
        { objectApiName: 'Contact', recordCount: 1, truncated: false },
      ],
    });
    // Where the DataOps page lists it, under the snapshot's id.
    expect(deps.configStore.set).toHaveBeenCalledWith(
      'backup:snap-1',
      expect.objectContaining({ orgId: 'org-1', totalRecords: 2 }),
      'backups',
    );
    expect(conn.sobject).not.toHaveBeenCalled();
    expect(conn.soap.undelete).not.toHaveBeenCalled();
    // The lifecycle Live Operations reads; the step, not a page, gets the answer.
    const types = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => (message as BaseMessage).type);
    expect(types).toContain('operation:started');
    expect(types).toContain('operation:completed');
    expect(types).not.toContain('dataops:backup:response');
  });

  it('waits on the lock a snapshot from the DataOps page holds on the same org', async () => {
    const deps = createMockDeps();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockImplementation(
      () => held.then(() => readOnlyConnection()) as never,
    );
    const handler = new DataOpsHandler(deps);

    const fromThePage = handler.handle(
      inboundRequest({
        id: 'page-backup',
        type: 'backup:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', objects: ['Account'] },
      } as BaseMessage),
    );

    await expect(
      handler.backupForPipeline({ operationId: 'snap-2', orgId: 'org-1', objects: ['Account'] }),
    ).rejects.toThrow('A backup or rollback operation is already running for org org-1.');

    release();
    await fromThePage;
  });

  it('stops between two objects when the run is stopped, and saves nothing', async () => {
    const deps = createMockDeps();
    const stop = new AbortController();
    const query = vi.fn(async () => {
      stop.abort();
      return { records: [{ Id: '001' }], done: true };
    });
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue(readOnlyConnection(query) as never);
    const handler = new DataOpsHandler(deps);

    await expect(
      handler.backupForPipeline(
        { operationId: 'snap-3', orgId: 'org-1', objects: ['Account', 'Contact'] },
        stop.signal,
      ),
    ).rejects.toThrow('Backup was cancelled before it finished. Nothing was saved');
    expect(query).toHaveBeenCalledTimes(1);
    expect(deps.configStore.set).not.toHaveBeenCalledWith(
      expect.stringMatching(/^backup:/),
      expect.anything(),
      expect.anything(),
    );
  });

  /** Handler deps with the registry a cancel from Live Operations reaches a snapshot through. */
  function depsWithRegistry(): { deps: HandlerDeps; registry: BackgroundOperationRegistry } {
    const deps = createMockDeps();
    const registry = new BackgroundOperationRegistry();
    deps.infraServices = {
      ...deps.infraServices,
      backgroundRegistry: registry,
    } as unknown as HandlerDeps['infraServices'];
    return { deps, registry };
  }

  it('tells the step its snapshot was cancelled when Live Operations cancels it, so it is not taken again', async () => {
    const { deps, registry } = depsWithRegistry();
    // Cancel, as execution:abort does, while the first object is read.
    const query = vi.fn(async () => {
      registry.abort('snap-4');
      return { records: [{ Id: '001' }], done: true };
    });
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue(readOnlyConnection(query) as never);
    const handler = new DataOpsHandler(deps);

    const taking = handler.backupForPipeline({
      operationId: 'snap-4',
      orgId: 'org-1',
      objects: ['Account', 'Contact'],
    });

    // A cancel, not a failure: the step executor tries a failure again.
    await expect(taking).rejects.toBeInstanceOf(StepCancelledError);
    await expect(taking).rejects.toThrow(
      'Backup was cancelled before it finished. Nothing was saved — run it again to take a complete snapshot.',
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(deps.configStore.set).not.toHaveBeenCalledWith(
      expect.stringMatching(/^backup:/),
      expect.anything(),
      expect.anything(),
    );
    expect(registry.get('snap-4')?.status).toBe('aborted');
  });

  it('saves nothing when the cancel comes while the last object is read', async () => {
    // The loop only looked between two objects: a snapshot of one object was
    // saved, and the step completed, after Live Operations had said it stopped.
    const { deps, registry } = depsWithRegistry();
    const query = vi.fn(async () => {
      registry.abort('snap-5');
      return { records: [{ Id: '001' }], done: true };
    });
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue(readOnlyConnection(query) as never);
    const handler = new DataOpsHandler(deps);

    await expect(
      handler.backupForPipeline({ operationId: 'snap-5', orgId: 'org-1', objects: ['Account'] }),
    ).rejects.toBeInstanceOf(StepCancelledError);
    expect(deps.configStore.set).not.toHaveBeenCalledWith(
      expect.stringMatching(/^backup:/),
      expect.anything(),
      expect.anything(),
    );
  });

  describe('a cancelled snapshot', () => {
    /** The lifecycle messages the handler posted, in order. */
    function lifecycle(
      deps: HandlerDeps,
    ): Array<{ type: string; payload: Record<string, unknown> }> {
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          ([message]) => message as BaseMessage & { payload: Record<string, unknown> },
        )
        .filter((message) => message.type.startsWith('operation:'));
    }

    it('ends as aborted, not failed, when Live Operations cancels one the page took', async () => {
      const { deps, registry } = depsWithRegistry();
      const query = vi.fn(async () => {
        registry.abort('page-snap');
        return { records: [{ Id: '001' }], done: true };
      });
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(readOnlyConnection(query) as never);
      const handler = new DataOpsHandler(deps);

      await handler.handle(
        inboundRequest({
          id: 'page-snap',
          type: 'backup:execute',
          timestamp: Date.now(),
          payload: { orgId: 'org-1', objects: ['Account', 'Contact'] },
        } as BaseMessage),
      );

      const ended = lifecycle(deps).filter((m) => m.type !== 'operation:started');
      expect(ended.map((m) => m.type)).not.toContain('operation:failed');
      expect(ended.at(-1)).toMatchObject({
        type: 'operation:completed',
        payload: { operationId: 'page-snap', result: { aborted: true } },
      });
      // The page still hears why no snapshot came back.
      const answer = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([message]) => message as BaseMessage & { payload: { message?: string } })
        .find((message) => message.type === 'dataops:error');
      expect(answer?.payload.message).toContain('Backup was cancelled before it finished');
      expect(registry.get('page-snap')?.status).toBe('aborted');
    });

    it('ends as aborted when a pipeline run stops it, in the lifecycle and in Live Operations', async () => {
      const { deps, registry } = depsWithRegistry();
      const stop = new AbortController();
      const query = vi.fn(async () => {
        stop.abort();
        return { records: [{ Id: '001' }], done: true };
      });
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(readOnlyConnection(query) as never);
      const handler = new DataOpsHandler(deps);

      await expect(
        handler.backupForPipeline(
          { operationId: 'snap-6', orgId: 'org-1', objects: ['Account', 'Contact'] },
          stop.signal,
        ),
      ).rejects.toBeInstanceOf(StepCancelledError);

      expect(lifecycle(deps).map((m) => m.type)).toEqual([
        'operation:started',
        'operation:progress',
        'operation:completed',
      ]);
      expect(lifecycle(deps)[0]?.payload).toMatchObject({
        action: 'backup_create',
        orgId: 'org-1',
      });
      expect(registry.get('snap-6')?.status).toBe('aborted');
    });

    it('is told apart from a snapshot that fails, which still ends as failed', async () => {
      const { deps, registry } = depsWithRegistry();
      const query = vi.fn(async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
      });
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(readOnlyConnection(query) as never);
      const handler = new DataOpsHandler(deps);

      await expect(
        handler.backupForPipeline({ operationId: 'snap-7', orgId: 'org-1', objects: ['Account'] }),
      ).rejects.toThrow('REQUEST_LIMIT_EXCEEDED');

      expect(lifecycle(deps).at(-1)?.type).toBe('operation:failed');
      await vi.waitFor(() => expect(registry.get('snap-7')?.status).toBe('failed'));
    });

    it('still ends as failed when the org refuses a query while the cancel is pending', async () => {
      // Read off the signal, any error thrown once a cancel had been asked for
      // made a cancelled snapshot: the org's refusal was listed as a cancel.
      const { deps, registry } = depsWithRegistry();
      const query = vi.fn(async () => {
        registry.abort('snap-8');
        throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
      });
      const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
      vi.mocked(getJsforceConnection).mockResolvedValue(readOnlyConnection(query) as never);
      const handler = new DataOpsHandler(deps);

      const taking = handler.backupForPipeline({
        operationId: 'snap-8',
        orgId: 'org-1',
        objects: ['Account', 'Contact'],
      });

      // A failure, which the step executor may try again, not a cancel.
      await expect(taking).rejects.toThrow('REQUEST_LIMIT_EXCEEDED');
      await expect(taking).rejects.not.toBeInstanceOf(StepCancelledError);
      expect(lifecycle(deps).at(-1)).toMatchObject({
        type: 'operation:failed',
        payload: { operationId: 'snap-8' },
      });
    });
  });
});

/*
 * Before an Anonymize, what a restore can bring back. A backup reads each
 * object up to a cap of rows, and a masking run masks every row: a backup
 * taken just before the run held the first two thousand contacts of a larger
 * org, and nothing said the rest would stay masked.
 */
describe('DataOpsHandler — what a restore can bring back of what a template masks', () => {
  /** A store over memory holding these backup metadata entries, as `takeBackup` writes them. */
  function storeWith(backups: Record<string, unknown>): HandlerDeps['configStore'] {
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    for (const [key, meta] of Object.entries(backups)) store.set(key, meta, 'backups');
    return store;
  }

  /** A connection that counts each object as `counts` says, and refuses any other call. */
  async function countingOrg(counts: Record<string, number>): Promise<ReturnType<typeof vi.fn>> {
    const query = vi.fn(async (soql: string) => {
      const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      if (!(object in counts))
        throw new Error(`INVALID_TYPE: sObject type '${object}' is not supported.`);
      return { records: [], done: true, totalSize: counts[object] };
    });
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue({ query } as never);
    return query;
  }

  async function askCoverage(deps: HandlerDeps, templateId = 'tpl-gdpr-standard') {
    await new DataOpsHandler(deps).handle(
      inboundRequest({
        id: 'coverage-1',
        type: 'dataops:anonymize:coverage',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', templateId },
      } as BaseMessage),
    );
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
      .filter(
        (m) => m.type === 'dataops:anonymize:coverage:response' || m.type === 'dataops:error',
      );
  }

  it('sets each object the template masks against the rows the org’s latest backup holds of it', async () => {
    const deps = createMockDeps();
    deps.configStore = storeWith({
      'backup:bk-old': {
        operationId: 'bk-old',
        orgId: 'org-1',
        timestamp: '2026-09-01T10:00:00.000Z',
        objects: [{ objectApiName: 'Contact', recordCount: 50, truncated: false }],
      },
      'backup:bk-new': {
        operationId: 'bk-new',
        orgId: 'org-1',
        timestamp: '2026-10-01T10:00:00.000Z',
        objects: [
          { objectApiName: 'Account', recordCount: 2000, truncated: true },
          {
            objectApiName: 'Contact',
            recordCount: 120,
            truncated: false,
            notWritable: ['CleanStatus'],
          },
        ],
      },
      // Another org's, newer: not this org's to restore.
      'backup:bk-other': {
        operationId: 'bk-other',
        orgId: 'org-2',
        timestamp: '2026-10-05T10:00:00.000Z',
        objects: [{ objectApiName: 'Account', recordCount: 9, truncated: false }],
      },
    });
    const query = await countingOrg({ Account: 5321, Contact: 120 });

    const [answer] = await askCoverage(deps);

    expect(answer.type).toBe('dataops:anonymize:coverage:response');
    expect(answer.payload).toEqual({
      templateId: 'tpl-gdpr-standard',
      backup: { operationId: 'bk-new', timestamp: '2026-10-01T10:00:00.000Z' },
      objects: [
        // Its fields a restore leaves as the org holds them, as the backup named them.
        {
          objectApiName: 'Contact',
          count: 120,
          backedUp: 120,
          truncated: false,
          notWritable: ['CleanStatus'],
        },
        // The org would not count it: listed, with no count, rather than lost.
        { objectApiName: 'Lead', count: null, backedUp: 0, truncated: false },
        { objectApiName: 'Account', count: 5321, backedUp: 2000, truncated: true },
      ],
      // Nor would it count what is tied to them: said too.
      tied: ['Task', 'Event', 'Case', 'EmailMessage'].map((objectApiName) =>
        expect.objectContaining({ objectApiName, records: null, unread: 'INVALID_TYPE' }),
      ),
    });
    // Counted, with what is tied to them, and nothing else asked of the org.
    const asked = query.mock.calls.map(([soql]) => soql);
    expect(asked.filter((soql) => !TIED_COUNT.test(soql))).toEqual([
      'SELECT COUNT() FROM Contact',
      'SELECT COUNT() FROM Lead',
      'SELECT COUNT() FROM Account',
    ]);
  });

  it('says there is no backup when the org has none on this machine', async () => {
    const deps = createMockDeps();
    deps.configStore = storeWith({});
    await countingOrg({ Account: 3, Contact: 4, Lead: 5 });

    const [answer] = await askCoverage(deps);

    expect(answer.payload).not.toHaveProperty('backup');
    expect(
      (answer.payload.objects as Array<{ backedUp: number }>).every((o) => o.backedUp === 0),
    ).toBe(true);
  });

  it('answers a template it does not hold on the dataops error channel', async () => {
    const deps = createMockDeps();
    deps.configStore = storeWith({});
    await countingOrg({});

    const [answer] = await askCoverage(deps, 'tpl-gone');

    expect(answer.type).toBe('dataops:error');
    expect(String(answer.payload.message)).toContain('Template "tpl-gone" not found');
  });

  it('offers to resume the last run of the template that stopped short, while its rules are the same', async () => {
    const deps = createMockDeps();
    const store = storeWith({}) as ConfigStore;
    deps.configStore = store;
    await countingOrg({ Account: 3, Contact: 4, Lead: 5 });
    const gdpr = ANONYMIZATION_TEMPLATES.find((t) => t.id === 'tpl-gdpr-standard');
    const objects = ['Contact', 'Lead', 'Account'];
    const kept = {
      id: 'run-1',
      orgId: 'org-1',
      templateId: 'tpl-gdpr-standard',
      fingerprint: maskingFingerprint(gdpr?.rules ?? [], objects),
      savedAt: '2026-10-09T10:00:00.000Z',
      snapshot: false,
      objects: [
        { objectApiName: 'Contact', done: false, afterId: `003${'0'.repeat(11)}1`, refused: [] },
      ],
    };
    const checkpoints = new MaskingCheckpointStore(store);
    checkpoints.save(kept);

    const offered = (await askCoverage(deps)).at(-1);
    expect(offered?.payload.checkpoint).toEqual({
      id: 'run-1',
      savedAt: '2026-10-09T10:00:00.000Z',
      // What its resume does: Contact read on past where it stopped, as the org counts it.
      objects: [{ objectApiName: 'Contact', done: false, toReadBack: 0, toRetry: 0, toRead: 4 }],
    });

    // Kept by a version of the template whose rules were other: a resume
    // would mask the rest another way than the rows already masked.
    checkpoints.save({
      ...kept,
      fingerprint: maskingFingerprint(gdpr?.rules.slice(1) ?? [], objects),
    });
    const notOffered = (await askCoverage(deps)).at(-1);
    expect(notOffered?.type).toBe('dataops:anonymize:coverage:response');
    expect(notOffered?.payload).not.toHaveProperty('checkpoint');
  });
});

describe('DataOpsHandler — a preview of what Apply writes', () => {
  let deps: HandlerDeps;
  let handler: DataOpsHandler;

  /** An object of the org below: its rows, in the order the org sorts them, and its fields. */
  interface HeldObject {
    rows: Array<Record<string, unknown>>;
    fields: string[];
  }

  /** An org holding these objects, read and written the way Salesforce does. */
  function orgOf(objects: Record<string, HeldObject>) {
    const query = vi.fn(async (soql: string) => {
      const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
      const held = objects[object];
      if (!held) throw new Error(`INVALID_TYPE: sObject type '${object}' is not supported.`);
      // Every record was created long before any run.
      if (soql.includes('CreatedDate >= ')) return { totalSize: 0, records: [], done: true };
      const after = /\bWHERE Id > '(\w+)'/.exec(soql)?.[1];
      const rows = held.rows.filter((r) => after === undefined || String(r.Id) > after);
      if (soql.startsWith('SELECT COUNT() ')) {
        return { totalSize: rows.length, records: [], done: true };
      }
      const selected = /^SELECT (.+) FROM /.exec(soql)?.[1].split(', ') ?? [];
      const limit = Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? rows.length);
      const page = rows
        .slice(0, limit)
        .map((r) => Object.fromEntries(selected.map((field) => [field, r[field] ?? null])));
      return { totalSize: page.length, records: page, done: true };
    });
    const update = vi.fn(async (batch: Array<Record<string, unknown>>) =>
      batch.map((sent) => ({ success: true, id: sent.Id })),
    );
    const describe = vi.fn(async (object: string) => ({
      name: object,
      label: object,
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: [
        { name: 'Id', label: 'Id', type: 'id', createable: false, updateable: false },
        CREATED_DATE,
        ...(objects[object]?.fields ?? []).map((name) => ({
          name,
          label: name,
          type: 'string',
          createable: true,
          updateable: true,
        })),
      ],
      recordTypeInfos: [],
      childRelationships: [],
    }));
    return { conn: { query, describe, sobject: vi.fn(() => ({ update })) }, query, update };
  }

  /** `count` records of an object whose ids start with `prefix`, in Id order. */
  function recordsOf(
    prefix: string,
    count: number,
    fill: (n: number) => Record<string, unknown>,
  ): Array<Record<string, unknown>> {
    return Array.from({ length: count }, (_, i) => ({
      Id: `${prefix}${String(i + 1).padStart(12, '0')}`,
      ...fill(i + 1),
    }));
  }

  function posted(): Array<BaseMessage & { payload: Record<string, unknown> }> {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
  }

  function last(type: string): (BaseMessage & { payload: Record<string, unknown> }) | undefined {
    return posted()
      .filter((m) => m.type === type)
      .at(-1);
  }

  async function send(type: string, payload: Record<string, unknown>, id = type): Promise<void> {
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
  }

  /** Save a template of the user's with these rules, and say its id. */
  async function saved(rules: Array<Record<string, unknown>>): Promise<string> {
    await send('dataops:anonymization-template:save', { name: 'People', rules });
    return (
      last('dataops:anonymization-template:save:response')?.payload.template as { id: string }
    ).id;
  }

  type PreviewRow = {
    id: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  };
  type PreviewObject = { objectApiName: string; fields: string[]; rows: PreviewRow[] };

  beforeEach(() => {
    deps = createMockDeps();
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    deps.configStore = store;
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({ orgType: 'Sandbox' });
    handler = new DataOpsHandler(deps);
  });

  const peopleRules = [
    { fieldPattern: 'Contact.FirstName', ruleType: 'fake' },
    { fieldPattern: 'Contact.Email', ruleType: 'hash' },
    { fieldPattern: 'Lead.Email', ruleType: 'hash' },
  ];

  /** Eight contacts, the third with no email, and three leads. */
  function people() {
    return orgOf({
      Contact: {
        fields: ['FirstName', 'Email'],
        rows: recordsOf('003', 8, (n) => ({
          FirstName: `Person ${n}`,
          Email: n === 3 ? null : `person${n}@example.org`,
        })),
      },
      Lead: {
        fields: ['Email'],
        rows: recordsOf('00Q', 3, (n) => ({ Email: `lead${n}@example.org` })),
      },
    });
  }

  it('writes nothing, and reads at most five rows of each object, the first in Id order', async () => {
    const templateId = await saved(peopleRules);
    const { conn, query, update } = people();
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);

    await send('dataops:anonymize:preview', { orgId: 'org-1', templateId }, 'preview-1');

    expect(update).not.toHaveBeenCalled();
    expect(conn.sobject).not.toHaveBeenCalled();
    expect(query.mock.calls.map(([soql]) => String(soql))).toEqual([
      'SELECT Id, FirstName, Email FROM Contact ORDER BY Id LIMIT 5',
      'SELECT Id, Email FROM Lead ORDER BY Id LIMIT 5',
    ]);
    const answer = last('dataops:anonymize:preview:response');
    expect(answer?.correlationId).toBe('preview-1');
    const objects = answer?.payload.objects as PreviewObject[];
    expect(objects.map((o) => [o.objectApiName, o.fields, o.rows.length])).toEqual([
      ['Contact', ['FirstName', 'Email'], 5],
      ['Lead', ['Email'], 3],
    ]);
    expect(objects[0].rows[0]).toMatchObject({
      id: '003000000000001',
      before: { FirstName: 'Person 1', Email: 'person1@example.org' },
    });
    // An empty field is shown empty after too: Apply writes nothing into it.
    expect(objects[0].rows[2].before.Email).toBeNull();
    expect(objects[0].rows[2].after.Email).toBeNull();
    expect(last('dataops:error')).toBeUndefined();
  });

  it('shows, for every row it read, what Apply then writes over it in the same window — a made-up name and a digest alike', async () => {
    const templateId = await saved(peopleRules);
    const { conn, update } = people();
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);

    await send('dataops:anonymize:preview', { orgId: 'org-1', templateId }, 'preview-2');
    const previewed = last('dataops:anonymize:preview:response')?.payload
      .objects as PreviewObject[];
    await send('dataops:anonymize', { orgId: 'org-1', templateId }, 'apply-2');

    expect(last('dataops:anonymize:response')?.payload.status).toBe('success');
    const written = new Map(
      update.mock.calls
        .flatMap(([batch]) => batch as Array<Record<string, unknown>>)
        .map((sent) => [String(sent.Id), sent]),
    );
    const rows = previewed.flatMap((o) => o.rows);
    expect(rows).toHaveLength(8);
    for (const row of rows) {
      const sent = written.get(row.id) ?? {};
      for (const [field, value] of Object.entries(row.after)) {
        // A field Apply leaves empty is not sent at all.
        expect(sent[field] ?? null).toEqual(value);
        if (row.before[field] !== null) expect(value).not.toEqual(row.before[field]);
      }
    }
    expect(String(previewed[0].rows[0].after.Email)).toMatch(
      /^sha256-[0-9a-f]{32}@example\.invalid$/,
    );
  });

  it('lists an object the org will not read with what it said, and still previews the others', async () => {
    const templateId = await saved([
      { fieldPattern: 'Contact.Email', ruleType: 'hash' },
      { fieldPattern: 'Loyalty__c.Code__c', ruleType: 'nullify' },
    ]);
    const { conn } = orgOf({
      Contact: { fields: ['Email'], rows: recordsOf('003', 2, (n) => ({ Email: `p${n}@x.org` })) },
    });
    conn.describe.mockImplementation(async (object: string) => {
      if (object === 'Loyalty__c') throw new Error("INVALID_TYPE: sObject type 'Loyalty__c'");
      return {
        name: object,
        fields: [{ name: 'Id' }, { name: 'Email' }],
      } as never;
    });
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);

    await send('dataops:anonymize:preview', { orgId: 'org-1', templateId });

    const objects = last('dataops:anonymize:preview:response')?.payload.objects as Array<
      PreviewObject & { error?: string }
    >;
    expect(objects.map((o) => [o.objectApiName, o.rows.length])).toEqual([
      ['Contact', 2],
      ['Loyalty__c', 0],
    ]);
    expect(objects[1].error).toContain('INVALID_TYPE');
  });

  it('names a field the template masks that the object does not have', async () => {
    const templateId = await saved([
      { fieldPattern: 'Contact.Email', ruleType: 'hash' },
      { fieldPattern: 'Contact.Loyalty_Code__c', ruleType: 'nullify' },
    ]);
    const { conn } = orgOf({
      Contact: { fields: ['Email'], rows: recordsOf('003', 1, () => ({ Email: 'a@x.org' })) },
    });
    const { getJsforceConnection } = await import('../../core/connection/ConnectionHelper.js');
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);

    await send('dataops:anonymize:preview', { orgId: 'org-1', templateId });

    expect(last('dataops:anonymize:preview:response')?.payload.fieldsNotFound).toEqual([
      { objectApiName: 'Contact', fieldApiName: 'Loyalty_Code__c' },
    ]);
  });
});
