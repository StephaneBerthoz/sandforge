import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { AutopilotHandler } from './AutopilotHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { BaseMessage } from '@sandforge/shared';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { EMAIL_RELATION_UNTIED, emailRelationUntied } from '../../core/common/emailRelations.js';
import { A_USER } from '../../core/common/platformRecords.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { inboundRequest } from '../../test/mockFactories.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/**
 * A connection whose org says it has the data storage a small run fits in:
 * the run's write gate reads it before the first write.
 */
const ROOMY_CONN = {
  request: vi.fn(async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } })),
};

/** Plan the mock orchestrator returns: one wave, one object. */
const PLAN = {
  waves: [{ order: 0, objects: ['Account'], dependsOn: [] }],
  totalRecords: 5,
  estimatedDurationSec: 1,
  estimatedApiCalls: 2,
  complianceFramework: 'none',
  anonymizationSummary: { totalRules: 0, rulesByType: {} },
  cycleResolutions: [],
};

/** Minimal handler deps: only broker/log/nextId are exercised here. */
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
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    // An execution refuses to write without a Production Guard, and the
    // extension always injects one.
    infraServices: {
      productionGuard: new ProductionGuard(),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

/** Mock orchestrator whose executePlan behaviour each test overrides. */
function createMockOrchestrator(
  executePlan: Mock,
): Parameters<AutopilotHandler['setOrchestrator']>[0] {
  return {
    scanSchemas: vi.fn().mockResolvedValue({
      objectDescribes: new Map(),
      recordCounts: new Map(),
      totalObjectsScanned: 1,
    }),
    buildGraph: vi.fn().mockReturnValue({ nodes: [], edges: [] }),
    buildCompliance: vi.fn().mockReturnValue({ profile: {}, rules: [] }),
    generatePlan: vi.fn().mockReturnValue(PLAN),
    executePlan,
    generateReport: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    skip: vi.fn(),
  } as unknown as Parameters<AutopilotHandler['setOrchestrator']>[0];
}

/** Messages posted to the webview so far. */
function postedMessages(deps: HandlerDeps): Array<BaseMessage & { payload?: unknown }> {
  const postToWebview = deps.broker.postToWebview as Mock<(message: BaseMessage) => void>;
  return postToWebview.mock.calls.map((call) => call[0]);
}

describe('AutopilotHandler — execution failures', () => {
  let handler: AutopilotHandler;
  let deps: HandlerDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createMockDeps();
    handler = new AutopilotHandler(deps);
  });

  /** Runs scan → generate-plan so the operation is ready to execute. */
  async function scanAndPlan(
    orchestrator: Parameters<AutopilotHandler['setOrchestrator']>[0],
  ): Promise<void> {
    handler.setOrchestrator(orchestrator);
    mockGetConn.mockResolvedValue(ROOMY_CONN as never);
    await handler.handle(
      inboundRequest({
        id: 'scan-1',
        type: 'autopilot:scan-schema',
        timestamp: Date.now(),
        payload: {
          sourceOrgId: 'src',
          targetOrgId: 'tgt',
          selectedObjects: [],
          includeStandardObjects: false,
        },
      } as BaseMessage),
    );
    await handler.handle(
      inboundRequest({
        id: 'plan-1',
        type: 'autopilot:generate-plan',
        timestamp: Date.now(),
        payload: { complianceFramework: 'gdpr' },
      } as BaseMessage),
    );
    (deps.broker.postToWebview as Mock).mockClear();
  }

  /** Builds the autopilot:execute request. */
  function executeMsg(): InboundRequest {
    return inboundRequest({
      id: 'exec-1',
      type: 'autopilot:execute',
      timestamp: Date.now(),
      payload: { grappeThreshold: 0 },
    } as BaseMessage);
  }

  it('reports a crashed run as autopilot:error, never as autopilot:completed', async () => {
    const orchestrator = createMockOrchestrator(
      vi.fn().mockRejectedValue(new Error('INVALID_SESSION_ID: session expired')),
    );
    await scanAndPlan(orchestrator);

    await handler.handle(executeMsg());

    const posted = postedMessages(deps);
    expect(posted.filter((m) => m.type === 'autopilot:completed')).toHaveLength(0);

    const errors = posted.filter((m) => m.type === 'autopilot:error');
    expect(errors).toHaveLength(1);
    expect((errors[0] as BaseMessage & { payload: { message: string } }).payload.message).toContain(
      'INVALID_SESSION_ID: session expired',
    );

    const notifications = posted.filter((m) => m.type === 'notification');
    expect(notifications).toHaveLength(1);
    expect(
      (notifications[0] as BaseMessage & { payload: { message: string } }).payload.message,
    ).toContain('INVALID_SESSION_ID: session expired');
  });

  it('answers a run that died once it had written with what is in the target, and what it did not reach', async () => {
    const orchestrator = createMockOrchestrator(
      vi.fn().mockResolvedValue({
        totalSuccess: 4,
        totalFailure: 0,
        totalSkipped: 0,
        elapsedMs: 12,
        completedObjects: ['Account'],
        failedObjects: [],
        skippedObjects: [],
        stoppedObjects: ['Contact'],
        totalNotSent: 9,
        objectOutcomes: {
          Account: { written: 4, linked: 0, failed: 0, refusals: [], statusesNotGivenBack: 1 },
          Contact: { written: 0, linked: 0, failed: 0, refusals: [], notSent: 9 },
        },
        fatalError: 'LIMIT_EXCEEDED: too many requests',
      }),
    );
    vi.mocked(orchestrator.generatePlan).mockReturnValue({
      ...PLAN,
      waves: [...PLAN.waves, { order: 1, objects: ['Contact'], dependsOn: [0] }],
    } as never);
    await scanAndPlan(orchestrator);

    await handler.handle(executeMsg());

    const posted = postedMessages(deps);
    expect(posted.filter((m) => m.type === 'autopilot:error')).toEqual([]);
    expect(posted.find((m) => m.type === 'autopilot:completed')?.payload).toMatchObject({
      status: 'failure',
      totalRecords: 13,
      totalSuccessCount: 4,
      diedWith: 'LIMIT_EXCEEDED: too many requests',
      notWritten: ['Contact'],
      leftByStop: [{ objectApiName: 'Account', statusesNotGivenBack: 1 }],
    });
    expect(posted.find((m) => m.type === 'autopilot:completed')?.payload).not.toHaveProperty(
      'stopped',
    );
    const last = new Map(
      posted
        .filter((m) => m.type === 'autopilot:node-progress')
        .map((m) => m.payload as { objectName: string; status: string; recordCount?: number })
        .map((node) => [node.objectName, [node.status, node.recordCount]]),
    );
    expect(Object.fromEntries(last)).toEqual({
      Account: ['completed', 4],
      Contact: ['stopped', 0],
    });
  });

  it.each([
    ['went on to its end', {}, undefined],
    ['the user stopped', { stopped: true, stoppedObjects: ['Case'] }, ['Contact', 'Case']],
  ])(
    'answers a run an object of which was cut short, and that %s, out of its plan, with why and how many stayed out',
    async (_, ending, notWritten) => {
      const LIMIT = 'LIMIT_EXCEEDED: too many requests';
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      deps.configStore = store;
      const none = { linked: 0, failed: 0, refusals: [] };
      const orchestrator = createMockOrchestrator(
        vi.fn().mockResolvedValue({
          totalSuccess: 7,
          totalFailure: 2,
          totalSkipped: 0,
          totalNotSent: 6,
          elapsedMs: 12,
          completedObjects: ['Account'],
          failedObjects: ['Contact'],
          skippedObjects: [],
          objectOutcomes: {
            Account: { written: 4, ...none },
            Contact: { ...none, written: 3, failed: 2, unanswered: 2, notSent: 6, threw: LIMIT },
          },
          ...ending,
        }),
      );
      vi.mocked(orchestrator.generatePlan).mockReturnValue({
        ...PLAN,
        waves: [
          ...PLAN.waves,
          { order: 1, objects: ['Contact'], dependsOn: [0] },
          { order: 2, objects: ['Case'], dependsOn: [1] },
        ],
      } as never);
      await scanAndPlan(orchestrator);

      await handler.handle(executeMsg());

      const posted = postedMessages(deps);
      const answer = posted.find((m) => m.type === 'autopilot:completed')?.payload;
      expect(answer).toMatchObject({
        status: 'partial',
        totalRecords: 15,
        totalSuccessCount: 7,
        cutShort: [{ objectApiName: 'Contact', reason: LIMIT, notSent: 6, unanswered: 2 }],
      });
      expect((answer as { notWritten?: string[] }).notWritten).toEqual(notWritten);
      const contact = posted
        .filter((m) => m.type === 'autopilot:node-progress')
        .map((m) => m.payload as { objectName: string; status: string })
        .filter((node) => node.objectName === 'Contact')
        .at(-1);
      expect(contact).toMatchObject({ status: 'failed', recordCount: 3, notSent: 6 });
      const [entry] = new AuditTrailStore(store).list().entries;
      expect(entry?.objects).toContainEqual({
        objectApiName: 'Contact',
        created: 3,
        updated: 0,
        deleted: 0,
        failed: 2,
        notSent: 6,
        mayHaveBeenWritten: 2,
      });
    },
  );

  it('reports the failing node with the error the executor recorded', async () => {
    const orchestrator = createMockOrchestrator(
      vi.fn().mockResolvedValue({
        totalSuccess: 0,
        totalFailure: 5,
        totalSkipped: 0,
        elapsedMs: 12,
        completedObjects: [],
        failedObjects: ['Account'],
        skippedObjects: [],
        nodeErrors: {
          Account: 'REQUIRED_FIELD_MISSING: Required fields are missing: [Name]',
        },
      }),
    );
    await scanAndPlan(orchestrator);

    await handler.handle(executeMsg());

    const failed = postedMessages(deps).find(
      (m) =>
        m.type === 'autopilot:node-progress' &&
        (m as BaseMessage & { payload: { status: string } }).payload.status === 'failed',
    ) as BaseMessage & { payload: { objectName: string; error: string } };

    expect(failed).toBeDefined();
    expect(failed.payload.objectName).toBe('Account');
    expect(failed.payload.error).toBe(
      'REQUIRED_FIELD_MISSING: Required fields are missing: [Name]',
    );
  });

  it('falls back to a generic node message when the failure has no recorded error', async () => {
    const orchestrator = createMockOrchestrator(
      vi.fn().mockResolvedValue({
        totalSuccess: 0,
        totalFailure: 5,
        totalSkipped: 0,
        elapsedMs: 12,
        completedObjects: [],
        failedObjects: ['Account'],
        skippedObjects: [],
      }),
    );
    await scanAndPlan(orchestrator);

    await handler.handle(executeMsg());

    const failed = postedMessages(deps).find(
      (m) =>
        m.type === 'autopilot:node-progress' &&
        (m as BaseMessage & { payload: { status: string } }).payload.status === 'failed',
    ) as BaseMessage & { payload: { error: string } };

    expect(failed.payload.error).toBe('Execution failed for Account');
  });
});

describe('AutopilotHandler — what each node came to', () => {
  let handler: AutopilotHandler;
  let deps: HandlerDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createMockDeps();
    handler = new AutopilotHandler(deps);
  });

  const missing = {
    statusCode: 'REQUIRED_FIELD_MISSING',
    fields: ['Entity__c'],
    count: 2,
    message: "Des champs obligatoires n'ont pas été remplis : [Entity__c]",
  };

  /** Scan (five Accounts counted), plan, then execute with the given executePlan. */
  async function execute(
    executePlan: Mock,
    payload: Record<string, unknown> = {},
    rules: readonly unknown[] = [],
  ): Promise<Array<BaseMessage & { payload: unknown }>> {
    const orchestrator = createMockOrchestrator(executePlan);
    (orchestrator.buildCompliance as Mock).mockReturnValue({ profile: {}, rules });
    (orchestrator.scanSchemas as Mock).mockResolvedValue({
      objectDescribes: new Map(),
      recordCounts: new Map([['Account', 5]]),
      totalObjectsScanned: 1,
    });
    handler.setOrchestrator(orchestrator);
    // A target that runs nothing on the accounts: the gate has nothing to ask.
    handler.setTargetAutomation({
      read: async (_org, objects) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 6,
      }),
    });
    mockGetConn.mockResolvedValue(ROOMY_CONN as never);
    await handler.handle(
      inboundRequest({
        id: 'scan-1',
        type: 'autopilot:scan-schema',
        timestamp: Date.now(),
        payload: {
          sourceOrgId: 'src',
          targetOrgId: 'tgt',
          selectedObjects: [],
          includeStandardObjects: false,
        },
      } as BaseMessage),
    );
    await handler.handle(
      inboundRequest({
        id: 'plan-1',
        type: 'autopilot:generate-plan',
        timestamp: Date.now(),
        payload: { complianceFramework: 'gdpr' },
      } as BaseMessage),
    );
    (deps.broker.postToWebview as Mock).mockClear();
    await handler.handle(
      inboundRequest({
        id: 'exec-1',
        type: 'autopilot:execute',
        timestamp: Date.now(),
        payload: { grappeThreshold: 0, ...payload },
      } as BaseMessage),
    );
    return postedMessages(deps).filter((m) => m.type === 'autopilot:node-progress') as Array<
      BaseMessage & { payload: unknown }
    >;
  }

  it('sends why records were refused as each node settles, one line for its error', async () => {
    const executePlan = vi.fn(async (_plan, _graph, _rules, _counts, onNodeSettled) => {
      onNodeSettled({
        type: 'node-failed',
        timestamp: '',
        objectApiName: 'Account',
        errors: [`REQUIRED_FIELD_MISSING: ${missing.message}`, 'second', 'third'],
        partialSuccessCount: 0,
        failureCount: 2,
        linkedCount: 1,
        refusals: [missing],
      });
      return {
        totalSuccess: 0,
        totalFailure: 2,
        totalSkipped: 0,
        elapsedMs: 1,
        completedObjects: [],
        failedObjects: ['Account'],
        skippedObjects: [],
      };
    });

    const progress = await execute(executePlan);

    expect(progress[1].payload).toMatchObject({
      objectName: 'Account',
      status: 'failed',
      failureCount: 2,
      linkedCount: 1,
      refusals: [missing],
      error: `REQUIRED_FIELD_MISSING: ${missing.message}`,
    });
  });

  it('says a run writes to its target while it runs, and no longer once it ended: a checkpoint of the org is refused meanwhile', async () => {
    let during: boolean[] = [];
    const executePlan = vi.fn(async () => {
      during = [handler.isWritingTo('tgt'), handler.isWritingTo('src')];
      return {
        totalSuccess: 5,
        totalFailure: 0,
        totalSkipped: 0,
        elapsedMs: 1,
        completedObjects: ['Account'],
        failedObjects: [],
        skippedObjects: [],
      };
    });
    expect(handler.isWritingTo('tgt')).toBe(false);

    await execute(executePlan);

    expect(executePlan).toHaveBeenCalledTimes(1);
    expect(during).toEqual([true, false]);
    expect(handler.isWritingTo('tgt')).toBe(false);
  });

  it('ends each node on what it came to, not on the records the scan counted', async () => {
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 2,
      totalFailure: 2,
      totalSkipped: 0,
      totalLinked: 1,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: { Account: { written: 2, linked: 1, failed: 2, refusals: [missing] } },
    });

    const progress = await execute(executePlan);

    expect(progress.at(-1)?.payload).toMatchObject({
      objectName: 'Account',
      status: 'completed',
      recordCount: 2,
      failureCount: 2,
      linkedCount: 1,
      refusals: [missing],
    });
  });

  it('ends a node on the records it wrote in another currency, which its detail says', async () => {
    const currency = {
      objectApiName: 'Account',
      from: 'GBP',
      to: 'USD',
      chosenBy: 'corporate' as const,
      rows: 2,
      fields: ['AnnualRevenue'],
    };
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 2,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Account: { written: 2, linked: 0, failed: 0, refusals: [], currenciesReplaced: [currency] },
      },
    });

    const progress = await execute(executePlan);

    expect(progress.at(-1)?.payload).toMatchObject({ currenciesReplaced: [currency] });
  });

  it('ends a node on the picklist values its records went without, which its detail says', async () => {
    const changed = {
      objectApiName: 'Account',
      field: 'Rating',
      reason: 'not-in-target' as const,
      values: ['Lukewarm'],
      rows: 2,
    };
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 2,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Account: {
          written: 2,
          linked: 0,
          failed: 0,
          refusals: [],
          picklistValuesChanged: [changed],
        },
      },
    });

    const progress = await execute(executePlan);

    expect(progress.at(-1)?.payload).toMatchObject({ picklistValuesChanged: [changed] });
  });

  it('ends a node on the prices it left out for their own in the currency written, and those at the target’s standard one, which its detail says', async () => {
    const prices = { from: 'GBP', to: 'USD', how: 'replaced' as const, forLines: false, prices: 2 };
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 2,
      totalFailure: 0,
      totalSkipped: 0,
      totalLinked: 2,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Account: {
          written: 2,
          linked: 2,
          failed: 0,
          refusals: [],
          pricesSettled: [prices],
          listPricesLeftOut: 1,
          pricesAtStandard: 3,
        },
      },
    });

    const progress = await execute(executePlan);

    expect(progress.at(-1)?.payload).toMatchObject({
      pricesSettled: [prices],
      listPricesLeftOut: 1,
      pricesAtStandard: 3,
    });
  });

  it('ends a node on the records it sent again for a lock and what they came to, which its detail says', async () => {
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 40,
      totalFailure: 2,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Account: {
          written: 40,
          linked: 0,
          failed: 2,
          refusals: [],
          sentAgainForALock: { rows: 12, written: 10, stillLocked: 2 },
        },
      },
    });

    const progress = await execute(executePlan);

    expect(progress.at(-1)?.payload).toMatchObject({
      sentAgainForALock: { rows: 12, written: 10, stillLocked: 2 },
    });
  });

  it('ends a node born a draft on the statuses given back, and why the others were not', async () => {
    const refusedStatus = {
      statusCode: 'FIELD_INTEGRITY_EXCEPTION',
      fields: ['Status'],
      count: 1,
      message: 'Commande sans produit',
    };
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 5,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: { Account: { written: 5, linked: 0, failed: 0, refusals: [] } },
      statuses: { Account: { applied: 3, refusals: [refusedStatus], leftDraft: 1 } },
    });

    const progress = await execute(executePlan);

    expect(progress.at(-1)?.payload).toMatchObject({
      statusesApplied: 3,
      statusRefusals: [refusedStatus],
    });
    // The run ends on it, the object named: it read as a success, a draft left in the target.
    const postToWebview = vi.mocked(deps.broker.postToWebview);
    const completed = postToWebview.mock.calls
      .map(([message]) => message)
      .find((message) => message.type === 'autopilot:completed');
    expect((completed as { payload?: unknown } | undefined)?.payload).toMatchObject({
      status: 'partial',
      statusesNotApplied: [{ objectApiName: 'Account', records: 1, refusals: [refusedStatus] }],
    });
  });

  it('ends the run on the relations of contacts it linked, and partial where the target refused one a field', async () => {
    const directRelations = {
      records: 3,
      given: 2,
      without: { records: 1, fields: ['IsActive'], refusal: 'a direct relation stays active' },
    };
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 0,
      totalFailure: 0,
      totalLinked: 3,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['AccountContactRelation'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        AccountContactRelation: { written: 0, linked: 3, failed: 0, refusals: [], directRelations },
      },
    });

    await execute(executePlan);

    const completed = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message)
      .find((message) => message.type === 'autopilot:completed');
    expect((completed as { payload?: unknown } | undefined)?.payload).toMatchObject({
      status: 'partial',
      directRelations,
    });
  });

  it('ends the run on what someone set in its records while it went on, the run a success all the same', async () => {
    const valuesSetSince = [
      { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: ['003A'] },
    ];
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 2,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Contact'],
      failedObjects: [],
      skippedObjects: [],
      valuesSetSince,
    });

    await execute(executePlan);

    const completed = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message)
      .find((message) => message.type === 'autopilot:completed');
    expect((completed as { payload?: unknown } | undefined)?.payload).toMatchObject({
      status: 'success',
      valuesSetSince,
    });
  });

  it('ends the run on what a Salesforce limit of the target cost it, and on the API calls it took', async () => {
    const smallerCalls = [
      {
        objectApiName: 'Account',
        write: 'insert' as const,
        notes: ['Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time.'],
      },
    ];
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 5,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: { Account: { written: 5, linked: 0, failed: 0, refusals: [] } },
      apiCallsUsed: 9,
      smallerCalls,
    });

    await execute(executePlan);

    const completed = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message)
      .find((message) => message.type === 'autopilot:completed');
    // The page's figure went back to 0 as the run ended.
    expect((completed as { payload?: unknown } | undefined)?.payload).toMatchObject({
      status: 'success',
      totalApiCalls: 9,
      smallerCalls,
    });
  });

  it('ends the run on what it did with the emails and phone numbers, neutralized or kept as asked', async () => {
    const wrote = (records: number, more: Record<string, unknown> = {}) =>
      vi.fn().mockResolvedValue({
        totalSuccess: records,
        totalFailure: 5 - records,
        totalSkipped: 0,
        elapsedMs: 1,
        completedObjects: ['Account'],
        failedObjects: [],
        skippedObjects: [],
        objectOutcomes: {
          Account: { written: records, linked: 0, failed: 5 - records, refusals: [] },
        },
        ...more,
      });
    const saidOf = async (executePlan: Mock, payload?: Record<string, unknown>) => {
      await execute(executePlan, payload);
      const completed = postedMessages(deps).find((m) => m.type === 'autopilot:completed');
      return (completed?.payload as { contactPoints?: unknown } | undefined)?.contactPoints;
    };
    const contactPoints = {
      neutralized: true,
      fields: [{ objectApiName: 'Account', field: 'Phone', kind: 'phone', values: 5 }],
      values: 5,
    };

    expect(await saidOf(wrote(5, { contactPoints }))).toEqual(contactPoints);
    expect(await saidOf(wrote(5), { keepContactPoints: true })).toEqual({
      neutralized: false,
      fields: [],
      values: 0,
    });
    // Nothing went in: no address of the source reached the target.
    expect(await saidOf(wrote(0), { keepContactPoints: true })).toBeUndefined();
  });

  it('names the emails and phones the framework replaced in a run that kept the others', async () => {
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 5,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: { Account: { written: 5, linked: 0, failed: 0, refusals: [] } },
    });
    const rule = (fieldApiName: string, fieldType: string) => ({
      objectApiName: 'Account',
      fieldApiName,
      fieldType,
      method: 'fake',
      piiCategory: 'PII',
      aiConfidence: 0.9,
      userOverridden: false,
    });

    await execute(executePlan, { keepContactPoints: true }, [
      rule('PersonEmail', 'email'),
      rule('Name', 'string'),
    ]);

    const completed = postedMessages(deps).find((m) => m.type === 'autopilot:completed');
    expect(completed?.payload).toMatchObject({
      contactPoints: {
        neutralized: false,
        replacedByFramework: [{ objectApiName: 'Account', field: 'PersonEmail' }],
      },
    });
  });

  it('ends a node on the records it left to the platform, which it neither wrote nor failed', async () => {
    const tracked = { field: 'Type', value: 'TrackedChange', noun: 'tracked change' };
    const executePlan = vi.fn().mockResolvedValue({
      totalSuccess: 2,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Account: {
          written: 2,
          linked: 0,
          failed: 0,
          refusals: [],
          leftToThePlatform: [
            { objectApiName: 'Account', why: { rows: tracked }, count: 3 },
            { objectApiName: 'Account', why: { rows: tracked, through: 'FeedItemId' }, count: 1 },
            { objectApiName: 'Account', why: EMAIL_RELATION_UNTIED, count: 2 },
            { objectApiName: 'Account', why: emailRelationUntied('address'), count: 3 },
            { objectApiName: 'Account', why: { rows: A_USER, through: 'RelationId' }, count: 5 },
          ],
        },
      },
    });

    const progress = await execute(executePlan);

    expect(progress.at(-1)?.payload).toMatchObject({
      status: 'completed',
      recordCount: 2,
      failureCount: 0,
      // The last three are not the platform's: it writes no relation without an address.
      leftToThePlatform: 6,
      emailRelationsUntied: 2,
      emailRelationsWithoutAddress: 3,
      // Nor those naming a user, whom nothing writes.
      namingUsers: 5,
    });
  });
});
