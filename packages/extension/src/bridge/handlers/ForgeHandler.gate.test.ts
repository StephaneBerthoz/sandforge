import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ForgeHandler, type ForgeJournalLocks } from './ForgeHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
  ForgeRemovalPlan,
  ForgeTargetAutomation,
} from '@sandforge/shared';
import { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import type { ForgeOrchestratorDeps } from '../../modules/forge/ForgeOrchestrator.js';
import { ForgeExecutor } from '../../modules/forge/ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeWriteBoundary,
} from '../../modules/forge/ForgeExecutor.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import type { TargetGapReader } from '../../modules/forge/TargetGapReader.js';
import type { ForgeRemovalPlanStore } from '../../modules/forge/ForgeRemovalPlanStore.js';
import { ForgeRunJournal } from '../../modules/forge/ForgeRunJournal.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { RunConfirmation } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { storageWrittenDirOf } from '../../modules/forge/storageWritten.js';
import { tmpdir } from 'node:os';
import { memoryPermissionOrg } from '../../test/memoryPermissionOrg.js';
import { muteOrgOf } from '../../modules/forge/AutomationMuteLease.js';
import { discoveryRequestSent } from '../../modules/forge/discoveryRequests.js';
import { memoryJournalKey } from '../../modules/forge/journalKey.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows.js';
import { windowJournalLocks, type WindowJournalLocks } from '../../test/windowJournalLocks.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/*
 * The gate a Forge run passes between Execute and its first write: a
 * production target refused, what the target runs as the run inserts put to
 * the user before anything is read, and the rows it is about to write — how
 * many, and the data storage they take — once they are read and before the
 * first goes. A clone whose dry run said 37 records wrote 34 216 into a
 * sandbox, and another fired the target's flows on every record it created:
 * nothing stopped either.
 */

const ACCOUNT_ID = '001000000000123';
const MB = 1024 * 1024;

function node(objectApiName: string, level: number, over: Partial<ForgeGraphNode> = {}) {
  return {
    objectApiName,
    recordCount: 10,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    errors: [],
    level,
    successCount: 0,
    failureCount: 0,
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
    ...over,
  } satisfies ForgeGraphNode;
}

/** An account and its contacts, as discovery answers them. */
function graphOf(contact: Partial<ForgeGraphNode> = {}): ForgeGraph {
  return {
    nodes: [node('Account', 0), node('Contact', 1, contact)],
    edges: [
      {
        sourceObject: 'Account',
        targetObject: 'Contact',
        relationshipName: 'Contacts',
        type: 'lookup',
      },
    ],
    totalRecords: 20,
    estimatedSizeMB: 0.02,
    estimatedDurationSeconds: 0.1,
  };
}

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: ACCOUNT_ID,
  depth: 'direct',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

/**
 * A clone of whole tables, whose contacts discovery counted: the run is sure
 * to write one, and is asked about what fires on them before it reads anything.
 */
const TABLES: ForgeConfig = {
  ...CONFIG,
  inputMode: 'soql',
  recordId: undefined,
  soqlQuery: 'SELECT Id FROM Account',
};

const RESULT: ForgeExecutionResult = {
  forgeId: 'forge-1',
  status: 'success',
  graph: graphOf(),
  duration: 10,
  timestamp: '2026-10-06T00:00:00.000Z',
  idRemapCount: 1,
  createdCount: 1,
};

/** What the target runs on the contacts: a flow after a contact is created, and a trigger. */
const FIRES: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact'],
  objects: [
    {
      objectApiName: 'Contact',
      flows: [
        {
          apiName: 'Contact_Welcome',
          label: 'Contact welcome',
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [{ name: 'Load_Data', bypass: true }],
        },
      ],
      triggers: [{ name: 'ContactTrigger', events: ['beforeInsert', 'afterUpdate'] }],
    },
  ],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 3,
};

/** A target that runs nothing on the run's objects, all of it read. */
const QUIET: ForgeTargetAutomation = { ...FIRES, objects: [] };

/** A reader of the target's automation answering `automation`. */
function readerOf(automation: ForgeTargetAutomation | Error) {
  const answer = async (): Promise<ForgeTargetAutomation> => {
    if (automation instanceof Error) throw automation;
    return automation;
  };
  return {
    readForGraph: vi.fn(answer),
    read: vi.fn(answer),
  } as unknown as TargetAutomationReader & { readForGraph: ReturnType<typeof vi.fn> };
}

/** `n` contacts of the account, as the run reads them. */
const contacts = (n: number): Record<string, unknown>[] =>
  Array.from({ length: n }, (_, i) => ({
    Id: `003${String(i + 1).padStart(12, '0')}`,
    LastName: `Contact ${i + 1}`,
    AccountId: ACCOUNT_ID,
  }));

/** What a run is about to write: the account and `n` of its contacts. */
const boundaryOf = (n: number): ForgeWriteBoundary => ({
  objects: [
    { objectApiName: 'Account', rows: [{ Id: ACCOUNT_ID, Name: 'Acme' }] },
    { objectApiName: 'Contact', rows: contacts(n) },
  ],
  dryRun: false,
});

/**
 * A disk in memory, keyed as the platform writes paths: the journal joins its
 * paths with the platform's separator (a backslash on Windows), and a test
 * names a file with forward slashes. Both reach the same entry.
 */
class PathMap extends Map<string, string> {
  override get(key: string): string | undefined {
    return super.get(path.normalize(key));
  }
  override set(key: string, value: string): this {
    return super.set(path.normalize(key), value);
  }
  override has(key: string): boolean {
    return super.has(path.normalize(key));
  }
  override delete(key: string): boolean {
    return super.delete(path.normalize(key));
  }
}

describe('forge:execute, the gate before the first write', () => {
  let handler: ForgeHandler;
  let deps: HandlerDeps;
  let store: ConfigStore;
  /** The questions put to the user, in order, and the answers they get. */
  let questions: RunConfirmation[];
  let answers: boolean[];
  /** What happened, in order: questions asked, connections opened. */
  let calls: string[];
  /** What the target's `/limits` answer; an error refuses the request. */
  let limits: unknown;
  let settings: Record<string, unknown>;
  /** The journals' locks, in a folder of the test's own: a window's, as the editor holds them. */
  let locks: WindowJournalLocks;
  let windowLocks: ForgeJournalLocks;

  function guardAnswering(): ProductionGuard {
    return new ProductionGuard({
      requestRunConfirmation: async (question) => {
        calls.push(`asked ${question.stage}`);
        questions.push(question);
        return answers.shift() ?? true;
      },
    });
  }

  beforeEach(() => {
    mockGetConn.mockReset();
    questions = [];
    answers = [];
    calls = [];
    settings = {};
    config = CONFIG;
    limits = { DataStorageMB: { Max: 200, Remaining: 150 } };
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn((id: string) => ({
          orgType: 'Sandbox',
          alias: id === 'tgt-org' ? 'DEV' : 'UAT',
        })),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      services: {
        getSandforgeSetting: <T>(key: string, fallback: T): T =>
          (key in settings ? settings[key] : fallback) as T,
      } as unknown as HandlerDeps['services'],
      infraServices: {
        productionGuard: guardAnswering(),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    // Both orgs answer: no record type, and the target's limits.
    mockGetConn.mockImplementation(async (orgId: string) => {
      calls.push(`connection ${orgId}`);
      return {
        query: vi.fn().mockResolvedValue({ records: [], done: true, totalSize: 0 }),
        queryMore: vi.fn(),
        request: vi.fn(async ({ url }: { url: string }) => {
          if (url !== '/limits') throw new Error(`unexpected ${url}`);
          if (limits instanceof Error) throw limits;
          return limits;
        }),
      } as never;
    });
    handler = new ForgeHandler(deps);
    locks = windowJournalLocks();
    windowLocks = locks.opened();
    handler.setJournalLocks(windowLocks);
  });
  afterEach(() => locks.dispose());

  /** An orchestrator whose run hands `boundary` to the gate before it "writes". */
  function orchestratorHanding(boundary?: ForgeWriteBoundary) {
    const execute = vi.fn(
      async (
        _graph: ForgeGraph,
        _config: ForgeConfig,
        options?: Pick<ExecuteOptions, 'beforeWrite' | 'stream'>,
      ) => {
        if (boundary) await options?.beforeWrite?.(boundary);
        calls.push('written');
        return RESULT;
      },
    );
    return {
      execute,
      on: vi.fn().mockReturnValue(vi.fn()),
      abort: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      clearDiscoveryCache: vi.fn(),
    } as unknown as ForgeOrchestrator & { execute: typeof execute };
  }

  /** What `execute` clones: a record, unless a test sets it. */
  let config: ForgeConfig;

  function execute(graph: ForgeGraph = graphOf(), id = 'wv-execute'): Promise<boolean> {
    return handler.handle(
      inboundRequest({
        id,
        type: 'forge:execute',
        timestamp: Date.now(),
        payload: { graph, config },
      } as BaseMessage),
    );
  }

  /** Review's read of the target's automation, for `graph` as Review sends it. */
  function reviewReads(graph: ForgeGraph): Promise<boolean> {
    return handler.handle(
      inboundRequest({
        id: 'wv-automation',
        type: 'forge:automation:request',
        timestamp: Date.now(),
        payload: { targetOrgId: 'tgt-org', graph },
      } as BaseMessage),
    );
  }

  /** The messages of `type` the page was sent. */
  function posted(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type);
  }

  /** The audit trail's entries for runs of the clone. */
  const runs = () =>
    new AuditTrailStore(store).list().entries.filter((e) => e.action === 'forge_execute');

  /**
   * A stop at the gate is a stop, not a failure: no `operation:failed`, the
   * operation ended as aborted when one had started, and the error the page
   * reads carries the gate's code.
   */
  function expectStoppedAtTheGate(code: string): void {
    expect(posted('operation:failed')).toEqual([]);
    const errors = posted('forge:execute:error');
    expect(errors).toHaveLength(1);
    expect(errors[0].correlationId).toBe('wv-execute');
    expect(errors[0].payload).toMatchObject({ code, gate: { code } });
    expect(String(errors[0].payload.message)).not.toMatch(/\n\s+at /);
    for (const started of posted('operation:started')) {
      expect(posted('operation:completed')).toContainEqual(
        expect.objectContaining({
          payload: expect.objectContaining({
            operationId: started.payload.operationId,
            result: { aborted: true },
          }),
        }),
      );
    }
  }

  describe('a simulation', () => {
    /** Review's Simulate: the same request, its config asking for a simulation. */
    function simulate(): Promise<boolean> {
      return handler.handle(
        inboundRequest({
          id: 'wv-execute',
          type: 'forge:execute',
          timestamp: Date.now(),
          payload: { graph: graphOf(), config: { ...CONFIG, dryRun: true } },
        } as BaseMessage),
      );
    }

    it('puts no question to the user, whatever the target runs, and hands the run a simulation', async () => {
      const reader = readerOf(FIRES);
      const orchestrator = orchestratorHanding({ ...boundaryOf(5000), dryRun: true });
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: reader });

      await simulate();

      expect(questions).toEqual([]);
      expect(reader.readForGraph).not.toHaveBeenCalled();
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      expect(orchestrator.execute.mock.calls[0][1]).toMatchObject({ dryRun: true });
      expect(posted('forge:execute:response')).toHaveLength(1);
    });

    it('keeps it out of the audit trail and the history: it wrote nothing', async () => {
      const orchestrator = orchestratorHanding();
      orchestrator.execute.mockResolvedValue({
        ...RESULT,
        createdCount: 0,
        idRemapCount: 0,
        dryRun: true,
        wouldInsertCount: 3,
      });
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await simulate();

      expect(runs()).toEqual([]);
      expect(store.get('forge:history') ?? []).toEqual([]);
      expect(posted('forge:execute:response')[0]?.payload).toMatchObject({
        result: { dryRun: true, wouldInsertCount: 3 },
      });
    });

    it('refuses a production target, as a real run is refused', async () => {
      vi.mocked(deps.orgManager.getOrg).mockImplementation(
        (id: string) =>
          (id === 'tgt-org'
            ? { orgType: 'Production', alias: 'PROD' }
            : { orgType: 'Sandbox', alias: 'UAT' }) as unknown as ReturnType<
            HandlerDeps['orgManager']['getOrg']
          >,
      );
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await simulate();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(posted('forge:execute:error').map((e) => e.payload.code)).toEqual([
        'PRODUCTION_TARGET',
      ]);
    });
  });

  it('refuses a checkpoint first it cannot read before anything is read, and takes one it reads', async () => {
    const orchestrator = orchestratorHanding();
    handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });
    const asking = (checkpointFirst: unknown, id: string): Promise<boolean> =>
      handler.handle(
        inboundRequest({
          id,
          type: 'forge:execute',
          timestamp: Date.now(),
          payload: { graph: graphOf(), config: CONFIG, checkpointFirst },
        } as BaseMessage),
      );

    await asking({ keepDays: 'seven' }, 'wv-bad');
    expect(orchestrator.execute).not.toHaveBeenCalled();
    expect(posted('forge:execute:error').map((e) => e.payload.code)).toEqual(['INVALID_PAYLOAD']);

    await asking({ keepDays: 7, excluded: ['FeedItem'] }, 'wv-good');
    expect(posted('forge:execute:error').map((e) => e.payload.code)).toEqual(['INVALID_PAYLOAD']);
  });

  it('counts in the audit trail, per object, the records a call may have written', async () => {
    const orchestrator = orchestratorHanding();
    orchestrator.execute.mockResolvedValue({
      ...RESULT,
      status: 'partial',
      idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 0 }],
      errors: [
        {
          objectApiName: 'Contact',
          stage: 'insert',
          failedCount: 2,
          attemptedCount: 2,
          samples: [],
        },
      ],
      mayHaveBeenWritten: [
        { objectApiName: 'Contact', sourceIds: contacts(2).map((c) => String(c['Id'])) },
      ],
    });
    handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

    await execute();

    expect(runs()[0]?.objects).toContainEqual(
      expect.objectContaining({ objectApiName: 'Contact', failed: 2, mayHaveBeenWritten: 2 }),
    );
  });

  describe('the org it writes to', () => {
    /** The target as the registry keeps it: its type, and its edition when known. */
    function targetIs(orgType: string, edition?: string): void {
      vi.mocked(deps.orgManager.getOrg).mockImplementation(
        (id: string) =>
          (id === 'tgt-org'
            ? {
                orgType,
                alias: 'DEV',
                ...(edition === undefined ? {} : { metadata: { apiVersion: '66.0', edition } }),
              }
            : { orgType: 'Sandbox', alias: 'UAT' }) as unknown as ReturnType<
            HandlerDeps['orgManager']['getOrg']
          >,
      );
    }

    it('writes to a Developer Edition org, which says IsSandbox false and is registered as production', async () => {
      // A Trailhead playground is one, and the only org many who try
      // SandForge have to clone into.
      targetIs('Production', 'Developer Edition');
      const check = vi.spyOn(deps.infraServices!.productionGuard, 'check');
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute();

      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      // Judged as the development org it is: no production confirmation.
      expect(check.mock.calls.map(([request]) => request.orgTier)).toEqual(['development']);
      expect(posted('forge:execute:error')).toEqual([]);
    });

    it('writes to a scratch org', async () => {
      targetIs('Scratch');
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute();

      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['an Enterprise Edition production org', 'Enterprise Edition'],
      ['a production org whose edition was never read', ''],
      ['a production org kept with no edition at all', undefined],
    ])('refuses %s before reading anything', async (_label, edition) => {
      targetIs('Production', edition);
      const reader = readerOf(QUIET);
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: reader });

      await execute();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(reader.readForGraph).not.toHaveBeenCalled();
      expect(mockGetConn).not.toHaveBeenCalled();
      expect(posted('forge:execute:error').map((e) => e.payload.code)).toEqual([
        'PRODUCTION_TARGET',
      ]);
    });

    it('refuses an org the registry does not know', async () => {
      vi.mocked(deps.orgManager.getOrg).mockReturnValue(undefined);
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(posted('forge:execute:error').map((e) => e.payload.code)).toEqual([
        'PRODUCTION_TARGET',
      ]);
    });
  });

  describe('what the target runs as the run inserts', () => {
    beforeEach(() => {
      config = TABLES;
    });

    it("asks about what fires on insert before anything is read, from Review's read of the same graph", async () => {
      const reader = readerOf(FIRES);
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: reader });
      await reviewReads(graphOf());

      await execute();

      expect(reader.readForGraph).toHaveBeenCalledTimes(1);
      expect(questions).toEqual([
        {
          stage: 'automation',
          org: 'DEV',
          orgTier: 'development',
          // In the order the platform runs them: the trigger, then the flow
          // after the save.
          fired: [
            { objectApiName: 'Contact', kind: 'trigger', name: 'ContactTrigger' },
            { objectApiName: 'Contact', kind: 'flow', name: 'Contact welcome' },
          ],
          // A contact under its account is written after it: nothing updates it.
          firedOnUpdate: [],
          updateSteps: [],
          unread: [],
          bypass: ['Load_Data'],
          // Whether a permission set holds it was not read: named, with no command.
          assign: [{ permission: 'Load_Data', others: [] }],
        },
      ]);
      // Asked before either org was read.
      expect(calls[0]).toBe('asked automation');
      expect(calls).toContain('written');
      expect(runs()).toEqual([expect.objectContaining({ outcome: 'success', guard: 'confirmed' })]);
    });

    it('says in that question what may refuse a removal of the records the run creates', async () => {
      const guarded: ForgeTargetAutomation = {
        ...FIRES,
        objects: [
          ...FIRES.objects,
          {
            objectApiName: 'Account',
            flows: [
              {
                apiName: 'Account_Guard',
                label: 'Account guard',
                timing: 'beforeDelete',
                startsOn: 'delete',
                condition: 'read',
                permissions: [],
              },
            ],
            triggers: [{ name: 'pkg.AccountAudit', events: ['afterDelete'] }],
          },
        ],
      };
      handler.setForgeOrchestrator(orchestratorHanding(), {
        targetAutomation: readerOf(guarded),
      });

      await execute();

      expect(questions[0]).toMatchObject({
        stage: 'automation',
        removal: [
          { objectApiName: 'Account', kind: 'flow', name: 'Account guard' },
          { objectApiName: 'Account', kind: 'packageTrigger', name: 'pkg.AccountAudit' },
        ],
      });
    });

    it('asks, in the same question, about what fires as the run gives an order back its status', async () => {
      // In a client's sandbox, a flow on orders sent each to an external system
      // as the clone gave it back the status it had past Draft.
      const ORDERS: ForgeTargetAutomation = {
        ...QUIET,
        objectsRead: ['Account', 'Order'],
        objects: [
          {
            objectApiName: 'Order',
            flows: [
              {
                apiName: 'Order_Sync',
                label: 'Order sync',
                timing: 'afterSave',
                startsOn: 'update',
                condition: 'read',
                permissions: [],
              },
            ],
            triggers: [],
          },
        ],
      };
      const graph: ForgeGraph = {
        ...graphOf(),
        nodes: [node('Account', 0), node('Order', 1)],
        edges: [
          {
            sourceObject: 'Account',
            targetObject: 'Order',
            relationshipName: 'Orders',
            type: 'lookup',
            required: true,
          },
        ],
      };
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(ORDERS) });

      await execute(graph);

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'automation',
          fired: [],
          firedOnUpdate: [{ objectApiName: 'Order', kind: 'flow', name: 'Order sync' }],
          updateSteps: ['statuses'],
        }),
      ]);
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      expect(runs()[0]?.context).toMatchObject({
        firedOnUpdate: { flow: 1, trigger: 0, process: 0, workflowRule: 0 },
        confirmed: ['automation'],
      });
    });

    it('stops a run whose updates fire automation when the user declines, under the same code', async () => {
      answers = [false];
      const LOOPS: ForgeTargetAutomation = {
        ...QUIET,
        objects: [
          {
            objectApiName: 'Account',
            flows: [],
            triggers: [{ name: 'AccountTrigger', events: ['afterUpdate'] }],
          },
        ],
      };
      // An account's parent account: left empty at insert, filled in by an update.
      const graph: ForgeGraph = {
        ...graphOf(),
        edges: [
          ...graphOf().edges,
          {
            sourceObject: 'Account',
            targetObject: 'Account',
            relationshipName: 'ChildAccounts',
            type: 'lookup',
          },
        ],
      };
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(LOOPS) });

      await execute(graph);

      expect(questions[0]).toMatchObject({
        firedOnUpdate: [{ objectApiName: 'Account', kind: 'trigger', name: 'AccountTrigger' }],
        updateSteps: ['lookups'],
      });
      expect(orchestrator.execute).not.toHaveBeenCalled();
      expectStoppedAtTheGate('AUTOMATION_DECLINED');
    });

    it('puts with a bypass the command that assigns the smallest permission set holding it, to the user the run writes as', async () => {
      vi.mocked(deps.orgManager.getOrg).mockImplementation(
        (id: string) =>
          ({
            orgType: 'Sandbox',
            alias: id === 'tgt-org' ? 'DEV' : 'UAT',
            username: 'loader@example.com.dev',
          }) as never,
      );
      handler.setForgeOrchestrator(orchestratorHanding(), {
        targetAutomation: readerOf({
          ...FIRES,
          bypassGrants: [
            {
              permission: 'Load_Data',
              permissionSets: [
                { name: 'Data_Load', label: 'Data load', grants: 1 },
                { name: 'Integration', label: 'Integration', grants: 80 },
              ],
            },
          ],
        }),
      });

      await execute();

      expect(questions[0]).toMatchObject({
        assign: [
          {
            permission: 'Load_Data',
            permissionSet: 'Data_Load',
            others: ['Integration'],
            command:
              'sf org assign permset --name Data_Load --target-org DEV --on-behalf-of loader@example.com.dev',
          },
        ],
      });
    });

    it('reads it for the run when Review read nothing of this graph', async () => {
      const reader = readerOf(FIRES);
      handler.setForgeOrchestrator(orchestratorHanding(), { targetAutomation: reader });

      await execute();

      expect(reader.readForGraph).toHaveBeenCalledWith('tgt-org', graphOf(), new Set());
      expect(questions.map((q) => q.stage)).toEqual(['automation']);
    });

    it('reads it again when Review read it for another graph', async () => {
      const reader = readerOf(FIRES);
      handler.setForgeOrchestrator(orchestratorHanding(), { targetAutomation: reader });
      await reviewReads({ ...graphOf(), nodes: [node('Account', 0)] });

      await execute();

      expect(reader.readForGraph).toHaveBeenCalledTimes(2);
    });

    it('asks nothing when nothing fires on insert and all of it was read', async () => {
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute();

      expect(questions).toEqual([]);
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      expect(runs()).toEqual([expect.objectContaining({ outcome: 'success', guard: 'allowed' })]);
    });

    it('stops the run when the user declines, with nothing read or written, and back where they were', async () => {
      answers = [false];
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(FIRES) });

      await execute();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      // Not even the record types of either org.
      expect(mockGetConn).not.toHaveBeenCalled();
      expectStoppedAtTheGate('AUTOMATION_DECLINED');
      expect(posted('forge:execute:error')[0].payload.message).toBe(
        'Forge execution was cancelled at the confirmation of what the target org runs as it ' +
          'inserts and updates the records. Nothing was read or written.',
      );
      expect(runs()).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          guard: 'declined',
          objects: [],
          details: { code: 'AUTOMATION_DECLINED' },
        }),
      ]);
      // Nothing to remove, so nothing in the history.
      expect(store.get('forge:history')).toBeUndefined();
    });

    it('says in the question a read that failed, and asks though it found nothing', async () => {
      handler.setForgeOrchestrator(orchestratorHanding(), {
        targetAutomation: readerOf(new Error('INVALID_SESSION_ID: Session expired or invalid')),
      });

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'automation',
          fired: [],
          unread: [
            { part: 'automation', reason: 'INVALID_SESSION_ID: Session expired or invalid' },
          ],
        }),
      ]);
    });

    it('says in the question the parts the target refused, a start condition aside', async () => {
      handler.setForgeOrchestrator(orchestratorHanding(), {
        targetAutomation: readerOf({
          ...QUIET,
          unread: [
            { part: 'triggers', reason: 'INSUFFICIENT_ACCESS' },
            { part: 'conditions', reason: 'MALFORMED_QUERY' },
          ],
        }),
      });

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          unread: [{ part: 'triggers', reason: 'INSUFFICIENT_ACCESS' }],
        }),
      ]);
    });

    it('never runs on a host with nobody to answer the question', async () => {
      deps.infraServices = {
        productionGuard: new ProductionGuard(),
      } as unknown as HandlerDeps['infraServices'];
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(FIRES) });

      await execute();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expectStoppedAtTheGate('CONFIRMATION_UNAVAILABLE');
    });

    it('leaves out of the question an object the user left out after Review read it', async () => {
      const reader = readerOf(FIRES);
      handler.setForgeOrchestrator(orchestratorHanding(), { targetAutomation: reader });
      await reviewReads(graphOf());

      await execute(graphOf({ included: false, leftOutByUser: true }));

      expect(reader.readForGraph).toHaveBeenCalledTimes(1);
      expect(questions).toEqual([]);
    });

    it("forgets Review's read of an org that is no longer the org it was", async () => {
      const reader = readerOf(FIRES);
      handler.setForgeOrchestrator(orchestratorHanding(), { targetAutomation: reader });
      await reviewReads(graphOf());

      handler.forgetOrg('tgt-org');
      await execute();

      expect(reader.readForGraph).toHaveBeenCalledTimes(2);
    });

    it('starts nothing once aborted while the question waits', async () => {
      let asked = false;
      let answer: (confirmed: boolean) => void = () => {};
      deps.infraServices = {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: () =>
            new Promise<boolean>((resolve) => {
              asked = true;
              answer = resolve;
            }),
        }),
      } as unknown as HandlerDeps['infraServices'];
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(FIRES) });

      const running = execute();
      await vi.waitFor(() => expect(asked).toBe(true));
      await handler.handle(
        inboundRequest({
          id: 'wv-abort',
          type: 'forge:abort',
          timestamp: Date.now(),
        } as BaseMessage),
      );
      answer(true);
      await running;

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(mockGetConn).not.toHaveBeenCalled();
      expect(runs()).toEqual([
        expect.objectContaining({ outcome: 'stopped', details: { code: 'ABORTED_BEFORE_START' } }),
      ]);
      // The page is told what the trail records, not that the run failed.
      expect(posted('forge:execute:error').map((e) => e.payload.code)).toEqual([
        'ABORTED_BEFORE_START',
      ]);
    });

    it('reads the target again for the run after a declined question, not the read Review made meanwhile', async () => {
      // "Copy the command" cancels the clone, and the page goes back to Review,
      // which reads the target again as it opens — before the command is run.
      // Execute again within ten minutes took that read, the bypass still not
      // held, and asked the same question.
      const flowWith = (held: boolean): ForgeTargetAutomation => ({
        ...QUIET,
        objects: [
          {
            objectApiName: 'Contact',
            flows: [
              {
                apiName: 'Contact_Welcome',
                label: 'Contact welcome',
                timing: 'afterSave',
                startsOn: 'create',
                condition: 'read',
                permissions: [{ name: 'Load_Data', bypass: true, held }],
              },
            ],
            triggers: [],
          },
        ],
      });
      let target = flowWith(false);
      const reader = {
        readForGraph: vi.fn(async () => target),
      } as unknown as TargetAutomationReader & { readForGraph: ReturnType<typeof vi.fn> };
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: reader });
      await reviewReads(graphOf());
      answers = [false];

      await execute();
      expect(questions).toHaveLength(1);
      expect(posted('forge:execute:error').map((e) => e.payload.code)).toEqual([
        'AUTOMATION_DECLINED',
      ]);

      await reviewReads(graphOf());
      // The user ran the command: the permission set is assigned.
      target = flowWith(true);
      await execute(graphOf(), 'wv-execute-again');

      expect(reader.readForGraph).toHaveBeenCalledTimes(3);
      // The flow is kept quiet now, and nothing else fires: nothing is asked.
      expect(questions).toHaveLength(1);
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
    });

    it('reads the target for each read Review asks for, and takes the newest for the run', async () => {
      // Review's Automation tab reads the target again on request: once the
      // user has run the command that assigns the bypass, that read shows it
      // held, and the run that follows takes it, not the read Review made as
      // it opened.
      const flowWith = (held: boolean): ForgeTargetAutomation => ({
        ...QUIET,
        objects: [
          {
            objectApiName: 'Contact',
            flows: [
              {
                apiName: 'Contact_Welcome',
                label: 'Contact welcome',
                timing: 'afterSave',
                startsOn: 'create',
                condition: 'read',
                permissions: [{ name: 'Load_Data', bypass: true, held }],
              },
            ],
            triggers: [],
          },
        ],
      });
      let target = flowWith(false);
      const reader = {
        readForGraph: vi.fn(async () => target),
      } as unknown as TargetAutomationReader & { readForGraph: ReturnType<typeof vi.fn> };
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: reader });
      await reviewReads(graphOf());

      target = flowWith(true);
      await reviewReads(graphOf());

      expect(reader.readForGraph).toHaveBeenCalledTimes(2);
      expect(posted('forge:automation:response').map((m) => m.payload)).toEqual([
        { automation: flowWith(false) },
        { automation: flowWith(true) },
      ]);
      await execute();
      // The bypass is held: the flow stays quiet, and nothing else fires.
      expect(reader.readForGraph).toHaveBeenCalledTimes(2);
      expect(questions).toEqual([]);
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
    });

    it('still takes Review’s read for a run whose question was confirmed', async () => {
      const reader = readerOf(FIRES);
      const orchestrator = orchestratorHanding();
      // Wrote nothing: the second run is not refused as the first sent twice.
      orchestrator.execute.mockResolvedValue({ ...RESULT, createdCount: 0, idRemapCount: 0 });
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: reader });
      await reviewReads(graphOf());

      await execute();
      await execute(graphOf(), 'wv-execute-again');

      expect(orchestrator.execute).toHaveBeenCalledTimes(2);
      expect(questions).toHaveLength(2);
      expect(reader.readForGraph).toHaveBeenCalledTimes(1);
    });
  });

  describe('what the target runs on an object the run may write no record of', () => {
    /** `automation`, asked of a clone of a record that hands `boundary` to its gate. */
    function cloning(automation: ForgeTargetAutomation, boundary: ForgeWriteBoundary) {
      const orchestrator = orchestratorHanding(boundary);
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(automation) });
      return orchestrator;
    }

    /** A flow that fires as an account is created, beside those of the contacts. */
    const ON_THE_RECORD: ForgeTargetAutomation = {
      ...FIRES,
      objects: [
        {
          objectApiName: 'Account',
          flows: [],
          triggers: [{ name: 'AccountTrigger', events: ['beforeInsert'] }],
        },
        ...FIRES.objects,
      ],
    };

    it('asks nothing of the flows of the contacts of an account that has none, and writes it', async () => {
      cloning(FIRES, boundaryOf(0));

      await execute();

      expect(questions).toEqual([]);
      expect(calls).toContain('written');
      expect(runs()[0]).toMatchObject({
        outcome: 'success',
        guard: 'allowed',
        context: { firedOnInsert: { flow: 0, trigger: 0 } },
      });
    });

    it('asks about them once its rows are read, nothing written yet, when it holds one', async () => {
      cloning(FIRES, boundaryOf(1));

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'automation',
          rows: 'read',
          fired: [
            { objectApiName: 'Contact', kind: 'trigger', name: 'ContactTrigger' },
            { objectApiName: 'Contact', kind: 'flow', name: 'Contact welcome' },
          ],
          bypass: ['Load_Data'],
        }),
      ]);
      expect(calls.indexOf('asked automation')).toBeLessThan(calls.indexOf('written'));
      expect(runs()[0]).toMatchObject({
        guard: 'confirmed',
        context: { confirmed: ['automation'], firedOnInsert: { flow: 1, trigger: 1 } },
      });
    });

    it('writes nothing when the user declines it there, under the same code', async () => {
      answers = [false];
      cloning(FIRES, boundaryOf(1));

      await execute();

      expect(calls).not.toContain('written');
      expectStoppedAtTheGate('AUTOMATION_DECLINED');
      expect(posted('forge:execute:error')[0].payload.message).toBe(
        'Forge execution was cancelled at the confirmation of what the target org runs as it ' +
          'inserts and updates the records. Nothing was written.',
      );
      expect(runs()).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          guard: 'declined',
          details: { code: 'AUTOMATION_DECLINED' },
        }),
      ]);
    });

    it('says the rows were counted, not read, of a run that reads its tables as it writes them', async () => {
      config = { ...TABLES, objectSoqlFilters: { Contact: "Email != ''" } };
      cloning(FIRES, {
        dryRun: false,
        objects: [
          { objectApiName: 'Account', rows: [], counted: { rows: 1 } },
          { objectApiName: 'Contact', rows: [], counted: { rows: 2 } },
        ],
      });

      await execute();

      expect(questions[0]).toMatchObject({ stage: 'automation', rows: 'counted' });
    });

    it('asks before anything is read when all that fires is on the record itself', async () => {
      const orchestrator = cloning(
        { ...ON_THE_RECORD, objects: ON_THE_RECORD.objects.slice(0, 1) },
        boundaryOf(0),
      );
      answers = [false];

      await execute();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(questions).toEqual([
        expect.objectContaining({
          fired: [{ objectApiName: 'Account', kind: 'trigger', name: 'AccountTrigger' }],
        }),
      ]);
      expect(questions[0]).not.toHaveProperty('rows');
    });

    it('names what fires on the record alone when it holds no contact, once its rows are read', async () => {
      cloning(ON_THE_RECORD, boundaryOf(0));

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          rows: 'read',
          fired: [{ objectApiName: 'Account', kind: 'trigger', name: 'AccountTrigger' }],
          bypass: [],
        }),
      ]);
      expect(calls.indexOf('asked automation')).toBeLessThan(calls.indexOf('written'));
      expect(runs()[0]).toMatchObject({
        guard: 'confirmed',
        context: { confirmed: ['automation'], firedOnInsert: { flow: 0, trigger: 1 } },
      });
    });

    it('names what fires on both, once, when it holds a contact', async () => {
      cloning(ON_THE_RECORD, boundaryOf(1));

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          rows: 'read',
          fired: [
            { objectApiName: 'Account', kind: 'trigger', name: 'AccountTrigger' },
            { objectApiName: 'Contact', kind: 'trigger', name: 'ContactTrigger' },
            { objectApiName: 'Contact', kind: 'flow', name: 'Contact welcome' },
          ],
        }),
      ]);
    });

    it('asks before anything is read when a part of it could not be read', async () => {
      const orchestrator = cloning(
        { ...QUIET, unread: [{ part: 'triggers', reason: 'INSUFFICIENT_ACCESS' }] },
        boundaryOf(0),
      );
      answers = [false];

      await execute();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(questions).toHaveLength(1);
    });
  });

  describe('what the target runs on a parent Auto-fetch parents copies past the gate', () => {
    const field = (name: string, over: Partial<FieldInfo> = {}): FieldInfo => ({
      name,
      queryable: true,
      createable: name !== 'Id',
      isReference: false,
      ...over,
    });
    const parent = (name: string, object: string): FieldInfo =>
      field(name, { isReference: true, referenceTo: [object], nillable: false });
    const FIELDS: Record<string, FieldInfo[]> = {
      Account: [field('Id'), field('Name')],
      Contact: [field('Id'), field('LastName'), parent('AccountId', 'Account')],
      Visit__c: [field('Id'), parent('Account__c', 'Account'), parent('About__c', 'Contact')],
    };
    const [CONTACT] = contacts(1);
    const ROWS: Record<string, Array<Record<string, unknown>>> = {
      Account: [{ Id: ACCOUNT_ID, Name: 'Acme' }],
      Contact: [CONTACT],
      Visit__c: [{ Id: 'a00000000000001', Account__c: ACCOUNT_ID, About__c: CONTACT['Id'] }],
    };
    /** An account, its contacts, and its visits, each about a contact. */
    const VISITED: ForgeGraph = {
      ...graphOf(),
      nodes: [...graphOf().nodes, node('Visit__c', 2)],
      edges: [
        ...graphOf().edges,
        ...['Account', 'Contact'].map((sourceObject) => ({
          sourceObject,
          targetObject: 'Visit__c',
          relationshipName: 'Visits__r',
          type: 'lookup' as const,
        })),
      ],
    };

    /** What a run over those rows inserts, by object: no contact passes the filter on them. */
    let inserted: string[];

    beforeEach(() => {
      inserted = [];
      const rowsOf = (soql: string): Array<Record<string, unknown>> => {
        const object = / FROM (\w+)/.exec(soql)?.[1] ?? '';
        return soql.includes("LastName = 'Nobody'") ? [] : (ROWS[object] ?? []);
      };
      const executorDeps = {
        describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
        queryRecords: vi.fn(async (org: string, soql: string) =>
          org === 'src-org' ? rowsOf(soql) : [],
        ),
        countRecords: vi.fn(async (_org: string, soql: string) => rowsOf(soql).length),
        insertRecords: vi.fn(async (_org: string, object: string, rows: unknown[]) =>
          rows.map(() => {
            inserted.push(object);
            const id = `${object.slice(0, 3)}${String(900 + inserted.length).padStart(12, '0')}`;
            return { id, success: true, errors: [] };
          }),
        ),
      } satisfies ForgeExecutorDeps;
      handler.setForgeOrchestrator(
        new ForgeOrchestrator({
          discoveryService: {} as ForgeOrchestratorDeps['discoveryService'],
          executor: new ForgeExecutor(executorDeps),
        }),
        { targetAutomation: readerOf(FIRES) },
      );
      config = { ...CONFIG, objectSoqlFilters: { Contact: "LastName = 'Nobody'" } };
    });

    it('is asked about before the first write, and the parent goes in once agreed to', async () => {
      config = { ...config, expandOrphanParents: true };
      answers = [false];

      await execute(VISITED);

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'automation',
          rows: 'read',
          fired: [
            { objectApiName: 'Contact', kind: 'trigger', name: 'ContactTrigger' },
            { objectApiName: 'Contact', kind: 'flow', name: 'Contact welcome' },
          ],
        }),
      ]);
      expect(inserted).toEqual([]);
      expectStoppedAtTheGate('AUTOMATION_DECLINED');

      await execute(VISITED, 'wv-again');
      expect(questions).toHaveLength(2);
      expect(inserted).toEqual(['Account', 'Contact', 'Visit__c']);
    });

    it('is asked nothing about when the run copies no parent: the option off, or a clone of whole tables', async () => {
      await execute(VISITED);
      expect(inserted).not.toContain('Contact');

      config = {
        ...TABLES,
        objectSoqlFilters: config.objectSoqlFilters,
        expandOrphanParents: true,
      };
      await execute(VISITED, 'wv-tables');
      expect(inserted).not.toContain('Contact');
      expect(questions).toEqual([]);
    });
  });

  describe('what the target runs on an object outside the graph, whose record a row cannot be written without', () => {
    /** The account alone: its rows bring a contact the graph does not hold. */
    const ALONE: ForgeGraph = { ...graphOf(), nodes: [node('Account', 0)], edges: [] };
    const ON_THE_ACCOUNT: ForgeTargetAutomation = {
      ...QUIET,
      objects: [
        {
          objectApiName: 'Account',
          flows: [],
          triggers: [{ name: 'AccountTrigger', events: ['beforeInsert'] }],
        },
      ],
    };
    const ON_THE_CONTACT = [
      { objectApiName: 'Contact', kind: 'trigger', name: 'ContactTrigger' },
      { objectApiName: 'Contact', kind: 'flow', name: 'Contact welcome' },
    ];

    /** A target that runs `ofTheGraph` on the graph's objects, and `past` on all it is then asked of. */
    function cloning(
      ofTheGraph: ForgeTargetAutomation,
      past: ForgeTargetAutomation | Error,
      boundary = boundaryOf(1),
    ) {
      const read = vi.fn(async (_orgId: string, _objects: string[]) => {
        calls.push('read past the graph');
        if (past instanceof Error) throw past;
        return past;
      });
      const reader = Object.assign(readerOf(ofTheGraph), { read });
      handler.setForgeOrchestrator(orchestratorHanding(boundary), { targetAutomation: reader });
      return read;
    }

    it('is asked about once its rows are read, nothing written yet', async () => {
      const read = cloning(QUIET, FIRES);

      await execute(ALONE);

      expect(read.mock.calls).toEqual([
        ['tgt-org', ['Account', 'Contact', 'AccountContactRelation']],
      ]);
      expect(questions).toEqual([
        expect.objectContaining({ stage: 'automation', rows: 'read', fired: ON_THE_CONTACT }),
      ]);
      expect(calls.indexOf('read past the graph')).toBeLessThan(calls.indexOf('asked automation'));
      expect(calls.indexOf('asked automation')).toBeLessThan(calls.indexOf('written'));
      expect(runs()[0]).toMatchObject({
        guard: 'confirmed',
        context: { confirmed: ['automation'], firedOnInsert: { flow: 1, trigger: 1 } },
      });
    });

    it('writes nothing when the user declines it', async () => {
      answers = [false];
      cloning(QUIET, FIRES);

      await execute(ALONE);

      expect(calls).not.toContain('written');
      expectStoppedAtTheGate('AUTOMATION_DECLINED');
    });

    it('is asked about on its own when what runs on the graph was asked before', async () => {
      cloning(ON_THE_ACCOUNT, {
        ...FIRES,
        objects: [...ON_THE_ACCOUNT.objects, ...FIRES.objects],
      });

      await execute(ALONE);

      expect(questions.map((asked) => (asked.stage === 'automation' ? asked.fired : []))).toEqual([
        [{ objectApiName: 'Account', kind: 'trigger', name: 'AccountTrigger' }],
        ON_THE_CONTACT,
      ]);
      // The run's entry counts what ran on both.
      expect(runs()[0]).toMatchObject({ context: { firedOnInsert: { flow: 1, trigger: 2 } } });
    });

    it('is asked about when it could not be read', async () => {
      answers = [false];
      cloning(QUIET, new Error('QUERY_TIMEOUT'));

      await execute(ALONE);

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'automation',
          unread: expect.arrayContaining([{ part: 'flows', reason: 'QUERY_TIMEOUT' }]),
        }),
      ]);
      expect(calls).not.toContain('written');
    });

    it('is neither read nor asked about when no row brings one', async () => {
      const read = cloning(QUIET, FIRES, boundaryOf(0));

      await execute(ALONE);

      expect(read).not.toHaveBeenCalled();
      expect(questions).toEqual([]);
      expect(calls).toContain('written');
    });

    it('is asked nothing about when nothing runs there', async () => {
      cloning(ON_THE_ACCOUNT, ON_THE_ACCOUNT);

      await execute(ALONE);

      expect(questions).toHaveLength(1);
      expect(calls).toContain('written');
    });
  });

  describe('what may refuse a removal, for a run Review was skipped for', () => {
    /** Nothing fires as the run writes; a flow before an account's delete may refuse it. */
    const GUARDED: ForgeTargetAutomation = {
      ...QUIET,
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Account_Guard',
              label: 'Account guard',
              timing: 'beforeDelete',
              startsOn: 'delete',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [],
        },
      ],
    };

    /** Clone directly: the run started with no stop on Review. */
    function cloneDirectly(): Promise<boolean> {
      return handler.handle(
        inboundRequest({
          id: 'wv-execute',
          type: 'forge:execute',
          timestamp: Date.now(),
          payload: { graph: graphOf(), config: CONFIG, reviewSkipped: true },
        } as BaseMessage),
      );
    }

    it('asks about it alone when nothing else is asked: Review, which says it, was never shown', async () => {
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(GUARDED) });

      await cloneDirectly();

      expect(questions).toEqual([
        {
          stage: 'automation',
          org: 'DEV',
          orgTier: 'development',
          fired: [],
          firedOnUpdate: [],
          updateSteps: [],
          unread: [],
          bypass: [],
          assign: [],
          removal: [{ objectApiName: 'Account', kind: 'flow', name: 'Account guard' }],
        },
      ]);
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      expect(runs()).toEqual([expect.objectContaining({ guard: 'confirmed' })]);
    });

    it('stops the run when the user declines it, with nothing read or written', async () => {
      answers = [false];
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(GUARDED) });

      await cloneDirectly();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expectStoppedAtTheGate('AUTOMATION_DECLINED');
      expect(posted('forge:execute:error')[0].payload.message).toBe(
        'Forge execution was cancelled at the confirmation of what may refuse a removal of the ' +
          'records it creates. Nothing was read or written.',
      );
    });

    it('asks nothing of a run started from Review, whose Automation tab said it', async () => {
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(GUARDED) });

      await execute();

      expect(questions).toEqual([]);
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
    });

    it('asks nothing when nothing may refuse it', async () => {
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await cloneDirectly();

      expect(questions).toEqual([]);
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      expect(runs()).toEqual([expect.objectContaining({ guard: 'allowed' })]);
    });
  });

  describe('the tables it reads past the most rows of one object it holds', () => {
    /** Contacts whose table holds 80 000 rows, past the ceiling of 50 000. */
    const big = () => graphOf({ recordCount: 80_000 });

    it('asks before anything is read when nothing caps the read of a table past 50 000 rows', async () => {
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute(big());

      expect(questions).toEqual([
        {
          stage: 'read',
          org: 'DEV',
          orgTier: 'development',
          source: 'UAT',
          objects: [{ objectApiName: 'Contact', rows: 80_000 }],
          ceiling: 50_000,
        },
      ]);
      // Asked before either org was read.
      expect(calls[0]).toBe('asked read');
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      expect(runs()[0]).toMatchObject({ guard: 'confirmed', context: { confirmed: ['volume'] } });
    });

    it('stops the run when the user declines, with nothing read or written, under a code of its own', async () => {
      answers = [false];
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute(big());

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(mockGetConn).not.toHaveBeenCalled();
      expectStoppedAtTheGate('READ_DECLINED');
      expect(runs()).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          guard: 'declined',
          details: { code: 'READ_DECLINED' },
        }),
      ]);
    });

    it('asks after what fires on insert, each question in turn', async () => {
      config = TABLES;
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(FIRES) });

      await execute(big());

      expect(questions.map((q) => q.stage)).toEqual(['automation', 'read']);
    });

    it('asks nothing of a table under the most rows of one object the settings set, and the run reads to it', async () => {
      settings['forge.maxRecordsPerObject'] = 100_000;
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute(big());

      expect(questions).toEqual([]);
      expect(vi.mocked(orchestrator.execute).mock.calls[0][2]).toMatchObject({
        stream: { ceiling: 100_000 },
      });
    });

    it('asks past the most rows of one object the settings set, with that number', async () => {
      settings['forge.maxRecordsPerObject'] = 60_000;
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute(big());

      expect(questions).toEqual([expect.objectContaining({ stage: 'read', ceiling: 60_000 })]);
    });

    it('says the most rows the run was set to read when the user declines past it', async () => {
      settings['forge.maxRecordsPerObject'] = 60_000;
      answers = [false];
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute(big());

      expectStoppedAtTheGate('READ_DECLINED');
      expect(posted('forge:execute:error')[0].payload).toMatchObject({
        gate: { code: 'READ_DECLINED', ceiling: 60_000 },
      });
    });

    it.each([
      [5_000_000, 1_000_000],
      ['all', 50_000],
      [0, 50_000],
    ])('holds a setting of %s to %i, what a run may read', async (setting, ceiling) => {
      settings['forge.maxRecordsPerObject'] = setting;
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute(graphOf({ recordCount: 10 }));

      expect(vi.mocked(orchestrator.execute).mock.calls[0][2]?.stream).toEqual({ ceiling });
    });

    it('asks nothing of a run whose cap per object keeps every read under the ceiling', async () => {
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await handler.handle(
        inboundRequest({
          id: 'wv-execute',
          type: 'forge:execute',
          timestamp: Date.now(),
          payload: { graph: big(), config: { ...CONFIG, maxRecordsPerObject: 1_000 } },
        } as BaseMessage),
      );

      expect(questions).toEqual([]);
      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
    });

    it('never runs on a host with nobody to answer the question', async () => {
      deps.infraServices = {
        productionGuard: new ProductionGuard(),
      } as unknown as HandlerDeps['infraServices'];
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });

      await execute(big());

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expectStoppedAtTheGate('CONFIRMATION_UNAVAILABLE');
    });
  });

  describe('the journal of a run', () => {
    /** A disk in memory under a real journal: each file's text, by its path. */
    function journalOnMemory(options: { unwritable?: boolean } = {}) {
      const files = new PathMap();
      const journal = new ForgeRunJournal({
        storagePath: '/storage',
        appendFile: async (filePath, content) => {
          if (options.unwritable) throw new Error('ENOSPC: no space left on device');
          files.set(filePath, (files.get(filePath) ?? '') + content);
        },
        readLines: (filePath) =>
          (async function* lines(): AsyncGenerator<string> {
            for (const line of (files.get(filePath) ?? '').split('\n')) yield line;
          })(),
        mkdir: async () => {},
        rm: async (filePath) => void files.delete(filePath),
        listFiles: async (dirPath) =>
          [...files.keys()]
            .filter((filePath) => path.dirname(filePath) === path.normalize(dirPath))
            .map((filePath) => path.basename(filePath)),
        openRunFile: (filePath) => ({
          size: () => Buffer.byteLength(files.get(filePath) ?? ''),
          append: (text) => void files.set(filePath, (files.get(filePath) ?? '') + text),
          read: (offset, length) =>
            Buffer.from(files.get(filePath) ?? '').subarray(offset, offset + length),
          close: () => {},
          key: memoryJournalKey(),
        }),
      });
      return { journal, files };
    }

    function runOfWholeTables(): Promise<boolean> {
      return handler.handle(
        inboundRequest({
          id: 'wv-execute',
          type: 'forge:execute',
          timestamp: Date.now(),
          payload: {
            graph: graphOf({ recordCount: 10 }),
            config: {
              ...CONFIG,
              inputMode: 'soql',
              recordId: undefined,
              soqlQuery: 'SELECT Id FROM Contact',
            },
          },
        } as BaseMessage),
      );
    }

    it('writes its journal through the store it hands the run, and drops it once the run is in the history', async () => {
      const { journal, files } = journalOnMemory();
      const orchestrator = orchestratorHanding();
      let during: string[] = [];
      let held: ReturnType<ForgeJournalLocks['holder']>;
      orchestrator.execute.mockImplementation(async (_graph, _config, options) => {
        const runStore = options?.stream?.store;
        runStore?.beginPart(new Date());
        runStore?.setMapping('created', '003000000000001AAA', '003000000000901AAA', 'Contact');
        runStore?.flush();
        during = [...files.values()];
        held = windowLocks.holder([...files.keys()][0] ?? '');
        return RESULT;
      });
      handler.setForgeOrchestrator(orchestrator, {
        targetAutomation: readerOf(QUIET),
        runJournal: journal,
      });

      await runOfWholeTables();

      expect(during).toHaveLength(1);
      // Its lock is held while it writes, as a window holds it, in the
      // test's own folder: never beside a storage path the disk has not.
      expect(held).toMatchObject({ ranFrom: 'editor', target: 'DEV' });
      const [head, part, created] = during[0].trim().split('\n');
      // The head says what the run was started with: what resuming it needs.
      expect(JSON.parse(head)).toMatchObject({
        run: {
          targetOrgId: 'tgt-org',
          resume: {
            sourceOrgId: 'src-org',
            fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
            startedWith: { config: { soqlQuery: 'SELECT Id FROM Contact' } },
          },
        },
      });
      expect(part).toMatch(/^\{"part":\{"n":0,/);
      expect(created).toBe('["c","003000000000001AAA","003000000000901AAA","Contact"]');
      expect(files.size).toBe(0);
      expect(posted('forge:execute:response')).toHaveLength(1);
    });

    it('is refused when its journal cannot be begun, before anything is written: a window closed part way would leave records no line names', async () => {
      const { journal } = journalOnMemory({ unwritable: true });
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, {
        targetAutomation: readerOf(QUIET),
        runJournal: journal,
      });

      await runOfWholeTables();

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(posted('forge:execute:response')).toEqual([]);
      const refused = posted('forge:execute:error')[0]?.payload;
      expect(refused).toMatchObject({ code: 'JOURNAL_UNAVAILABLE' });
      expect(refused?.message).toContain('ENOSPC');
      expect(refused?.message).toContain('then run it again. Nothing was written.');
    });

    it('never starts a run the user stopped while its journal was opened, and drops the journal', async () => {
      // The journal is opened after the run's last check of its cancel and
      // before the executor has it; the executor clears an abort on entry.
      // A Cancel landing there was taken, Live Operations listed the run as
      // stopped, and the run wrote all the same.
      const { journal } = journalOnMemory();
      let opened: () => void = () => {};
      const begin = vi.spyOn(journal, 'begin').mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            opened = resolve;
          }),
      );
      const end = vi.spyOn(journal, 'end');
      const orchestrator = orchestratorHanding();
      handler.setForgeOrchestrator(orchestrator, {
        targetAutomation: readerOf(QUIET),
        runJournal: journal,
      });

      const run = runOfWholeTables();
      await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
      await handler.handle(
        inboundRequest({
          id: 'wv-abort',
          type: 'forge:abort',
          timestamp: Date.now(),
        } as BaseMessage),
      );
      opened();
      await run;

      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(posted('forge:execute:response')).toEqual([]);
      expect(posted('forge:execute:error')).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ code: 'ABORTED_BEFORE_START' }),
        }),
      ]);
      const [id] = begin.mock.calls[0] as unknown as [string];
      expect(end).toHaveBeenCalledWith(id);
    });

    it('keeps the journal of a run from a record too, and drops it once the run is in the history', async () => {
      const { journal, files } = journalOnMemory();
      const orchestrator = orchestratorHanding();
      let during: string[] = [];
      orchestrator.execute.mockImplementation(async (_graph, _config, options) => {
        const runStore = options?.stream?.store;
        runStore?.beginPart(new Date());
        runStore?.setMapping('created', '003000000000001AAA', '003000000000901AAA', 'Contact');
        runStore?.flush();
        during = [...files.values()];
        return RESULT;
      });
      handler.setForgeOrchestrator(orchestrator, {
        targetAutomation: readerOf(QUIET),
        runJournal: journal,
      });

      await execute();

      expect(during).toHaveLength(1);
      const [head, , created] = during[0].trim().split('\n');
      expect(JSON.parse(head)).toMatchObject({
        run: { resume: { startedWith: { config: { inputMode: 'record' } } } },
      });
      expect(created).toBe('["c","003000000000001AAA","003000000000901AAA","Contact"]');
      expect(files.size).toBe(0);
    });

    it('offers what a run of 1.50 a closed window never ended created, among the runs the history dropped', async () => {
      const { journal, files } = journalOnMemory();
      files.set(
        '/storage/forge-runs/forge-run-1.ndjson',
        '{"run":{"journalId":"forge-run-1","targetOrgId":"tgt-org","startedAt":"2026-10-13T10:00:00.000Z"}}\n' +
          '{"object":"Contact","created":[["003000000000001AAA","003000000000901AAA"]]}\n',
      );
      const left: ForgeRemovalPlan = {
        forgeId: 'forge-run-1',
        targetOrgId: 'tgt-org',
        timestamp: '2026-10-13T10:00:00.000Z',
        duration: 0,
        status: 'partial',
        objects: [{ objectApiName: 'Contact', ids: ['003000000000901AAA'] }],
        linked: 0,
      };
      const plans: ForgeRemovalPlan[] = [];
      const removalPlans = {
        list: vi.fn(async () => plans),
        putIfAbsent: vi.fn(async (plan: ForgeRemovalPlan) => void plans.push(plan)),
      };
      handler.setForgeOrchestrator(orchestratorHanding(), {
        runJournal: journal,
        removalPlans: removalPlans as unknown as ForgeRemovalPlanStore,
      });

      await handler.handle(
        inboundRequest({
          id: 'wv-history',
          type: 'forge:history:list',
          timestamp: Date.now(),
          payload: {},
        } as BaseMessage),
      );

      expect(removalPlans.putIfAbsent).toHaveBeenCalledWith(left);
      expect(files.size).toBe(0);
      expect(posted('forge:history:list:response')[0].payload).toMatchObject({
        olderRuns: [left],
      });
    });
  });

  describe('what the run is about to write', () => {
    it('asks past sandforge.safety.confirmAboveRecords, with the records per object and the storage they take', async () => {
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(2_400)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([
        {
          stage: 'write',
          org: 'DEV',
          orgTier: 'development',
          objects: [
            { objectApiName: 'Contact', rows: 2_400 },
            { objectApiName: 'Account', rows: 1 },
          ],
          total: 2_401,
          aboveRecords: 2_000,
          storage: {
            estimateMB: (2_401 * 2048) / MB,
            maxMB: 200,
            remainingMB: 150,
            near: false,
          },
        },
      ]);
      expect(calls.indexOf('asked write')).toBeLessThan(calls.indexOf('written'));
      expect(runs()).toEqual([expect.objectContaining({ outcome: 'success', guard: 'confirmed' })]);
    });

    it('says in the question what it does not count, and that counted rows were not read yet', async () => {
      handler.setForgeOrchestrator(
        orchestratorHanding({
          objects: [
            {
              objectApiName: 'Contact',
              rows: [],
              counted: { rows: 2_400 },
              leftOut: { writtenBefore: 600 },
            },
            {
              objectApiName: 'Opportunity',
              rows: [],
              counted: { rows: 0 },
              leftOut: { heldBack: 30 },
            },
          ],
          dryRun: false,
        }),
        { targetAutomation: readerOf(QUIET) },
      );

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'write',
          total: 2_400,
          leftOut: { writtenBefore: 600, heldBack: [{ objectApiName: 'Opportunity', rows: 30 }] },
          counted: true,
        }),
      ]);
    });

    it('says in the question the objects that stop at Records per object with more left in the source', async () => {
      handler.setForgeOrchestrator(
        orchestratorHanding({
          ...boundaryOf(2_400),
          capped: { perObject: 100, objects: ['Case'] },
        }),
        { targetAutomation: readerOf(QUIET) },
      );

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'write',
          capped: { perObject: 100, objects: ['Case'] },
        }),
      ]);
    });

    it('asks nothing below it while the rows fit, and the run goes on', async () => {
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(1_999)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([]);
      expect(calls).toContain('written');
      expect(runs()).toEqual([expect.objectContaining({ outcome: 'success', guard: 'allowed' })]);
    });

    it('follows the setting, and asks about no volume at 0', async () => {
      settings['safety.confirmAboveRecords'] = 0;
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(5_000)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([]);
      expect(calls).toContain('written');
    });

    it('asks past a lower setting', async () => {
      settings['safety.confirmAboveRecords'] = 10;
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(10)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([expect.objectContaining({ total: 11, aboveRecords: 10 })]);
    });

    it('counts in the prices the write may read besides those in hand, and says them', async () => {
      // Read as the prices were written, a price wanted in two currencies
      // wrote 17 records where the gate had counted 13.
      settings['safety.confirmAboveRecords'] = 10;
      const priced: ForgeWriteBoundary = {
        objects: [
          { objectApiName: 'PricebookEntry', rows: contacts(8), mayAdd: 4 },
          { objectApiName: 'Account', rows: [{ Id: ACCOUNT_ID, Name: 'Acme' }] },
        ],
        dryRun: false,
      };
      handler.setForgeOrchestrator(orchestratorHanding(priced), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          total: 13,
          aboveRecords: 10,
          pricesForLines: 4,
          objects: [
            { objectApiName: 'PricebookEntry', rows: 12 },
            { objectApiName: 'Account', rows: 1 },
          ],
        }),
      ]);
    });

    it('counts in the parents it brings along from outside the run, and names their object', async () => {
      settings['safety.confirmAboveRecords'] = 8;
      const bringing: ForgeWriteBoundary = {
        objects: [
          {
            objectApiName: 'AccountContactRelation',
            rows: contacts(8),
            mayFetch: ['Contact'],
            parents: 1,
            missingParents: [{ objectApiName: 'Contact', rows: 1 }],
          },
        ],
        dryRun: false,
      };
      handler.setForgeOrchestrator(orchestratorHanding(bringing), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          total: 9,
          missingParents: [{ objectApiName: 'Contact', rows: 1 }],
          objects: [
            { objectApiName: 'AccountContactRelation', rows: 8 },
            { objectApiName: 'Contact', rows: 1 },
          ],
        }),
      ]);
    });

    it('asks before rows whose flows would send more single emails than the target has left today', async () => {
      // Live, into a Developer Edition: a contact flow's Send Email went past
      // fifteen a day, and thirty contacts were refused.
      limits = {
        DataStorageMB: { Max: 200, Remaining: 150 },
        SingleEmail: { Max: 15, Remaining: 3 },
      };
      const sending: ForgeTargetAutomation = {
        ...FIRES,
        objects: [
          {
            ...FIRES.objects[0],
            triggers: [],
            flows: [
              {
                ...FIRES.objects[0].flows[0],
                messages: [{ kind: 'email', name: 'Send welcome', limit: 'SingleEmail' }],
              },
            ],
          },
        ],
      };
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(10)), {
        targetAutomation: readerOf(sending),
      });

      await execute();

      expect(questions.map((q) => q.stage)).toEqual(['automation', 'write']);
      expect(questions[1]).toEqual(
        expect.objectContaining({
          emails: [
            {
              limit: 'SingleEmail',
              emails: 10,
              remaining: 3,
              max: 15,
              objects: [{ objectApiName: 'Contact', perRecord: 1 }],
            },
          ],
        }),
      );
      expect(calls).toContain('written');
    });

    it("counts a Developer Edition's email alerts against its single emails, and asks past them", async () => {
      // Live, on 2026-10-14: a clone of 36 contacts into the trap Developer
      // Edition said "36 workflow emails; 8019 of 8040 left", its single
      // emails at −75 of 15, and the alert of its contact rule took them to −117.
      limits = {
        DataStorageMB: { Max: 200, Remaining: 150 },
        SingleEmail: { Max: 15, Remaining: -75 },
        DailyWorkflowEmails: { Max: 8_040, Remaining: 8_019 },
      };
      const alerting: ForgeTargetAutomation = {
        ...FIRES,
        objects: [
          {
            ...FIRES.objects[0],
            triggers: [],
            flows: [],
            workflowRules: [
              {
                ...FIRES.objects[0].flows[0],
                apiName: 'Contact_Welcome_Rule',
                label: 'Contact welcome rule',
                permissions: [],
                messages: [{ kind: 'email', name: 'Contact alert', limit: 'DailyWorkflowEmails' }],
              },
            ],
          },
        ],
      };
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(36)), {
        targetAutomation: readerOf(alerting),
      });

      await execute();

      expect(questions.map((q) => q.stage)).toEqual(['automation', 'write']);
      expect(questions[1]).toEqual(
        expect.objectContaining({
          emails: [
            {
              limit: 'SingleEmail',
              emails: 36,
              remaining: -75,
              max: 15,
              objects: [{ objectApiName: 'Contact', perRecord: 1 }],
              alertsCounted: true,
            },
          ],
        }),
      );
    });

    it('asks before rows whose flows send emails against a daily limit the target did not say it has left of', async () => {
      // Execute and Clone directly dropped such a limit: said nowhere, while
      // an Autopilot run of the same rows asked about it.
      limits = { DataStorageMB: { Max: 200, Remaining: 150 } };
      const sending: ForgeTargetAutomation = {
        ...FIRES,
        objects: [
          {
            ...FIRES.objects[0],
            triggers: [],
            flows: [
              {
                ...FIRES.objects[0].flows[0],
                messages: [{ kind: 'email', name: 'Send welcome', limit: 'SingleEmail' }],
              },
            ],
          },
        ],
      };
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(10)), {
        targetAutomation: readerOf(sending),
      });

      await execute();

      expect(questions.map((q) => q.stage)).toEqual(['automation', 'write']);
      expect(questions[1]).toEqual(
        expect.objectContaining({
          total: 11,
          emailsUnread: [
            { limit: 'SingleEmail', emails: 10, unread: "the org's limits list no SingleEmail" },
          ],
        }),
      );
      expect(questions[1]).not.toHaveProperty('aboveRecords');
      expect(questions[1]).not.toHaveProperty('emails');
      expect(calls).toContain('written');
    });

    it('asks nothing of emails when the target says it has enough of them left', async () => {
      // A Developer Edition's /limits, which list both.
      limits = {
        DataStorageMB: { Max: 200, Remaining: 150 },
        SingleEmail: { Max: 15, Remaining: 15 },
        DailyWorkflowEmails: { Max: 8_040, Remaining: 8_040 },
      };
      const sending: ForgeTargetAutomation = {
        ...FIRES,
        objects: [
          {
            ...FIRES.objects[0],
            triggers: [],
            flows: [
              {
                ...FIRES.objects[0].flows[0],
                messages: [{ kind: 'email', name: 'Send welcome', limit: 'SingleEmail' }],
              },
            ],
          },
        ],
      };
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(10)), {
        targetAutomation: readerOf(sending),
      });

      await execute();

      expect(questions.map((q) => q.stage)).toEqual(['automation']);
      expect(calls).toContain('written');
    });

    describe('emails that were not counted', () => {
      /**
       * The contacts' flow after the save, as the reader gives one a package
       * installed: probed on a Developer Edition, its active version was named
       * after it, not by an id, and no user reads its definition.
       */
      const packaged = (
        over: Partial<ForgeTargetAutomation['objects'][number]['flows'][number]> = {},
      ) =>
        ({
          ...FIRES,
          objects: [
            {
              objectApiName: 'Contact',
              triggers: [],
              flows: [
                {
                  apiName: 'survey_kit__Contact_Feedback',
                  label: 'Contact feedback',
                  timing: 'afterSave',
                  startsOn: 'create',
                  condition: 'unreadable',
                  permissions: [],
                  paths: [],
                  messages: [],
                  switches: [],
                  ...over,
                },
              ],
            },
          ],
        }) satisfies ForgeTargetAutomation;

      it('asks before rows a flow a package installed fires on, saying its emails were not counted and why', async () => {
        // It fires on every contact the run creates: what it sends was
        // counted as nothing, and the gate let the run write without a word.
        handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(10)), {
          targetAutomation: readerOf(packaged()),
        });

        await execute();

        expect(questions.map((q) => q.stage)).toEqual(['automation', 'write']);
        expect(questions[1]).toEqual(
          expect.objectContaining({
            total: 11,
            emailsUncounted:
              'the definition of Contact feedback (hidden by the package survey_kit) on Contact',
          }),
        );
        expect(questions[1]).not.toHaveProperty('emails');
        expect(questions[1]).not.toHaveProperty('emailsUnread');
        expect(questions[1]).not.toHaveProperty('aboveRecords');
        expect(calls.indexOf('asked write')).toBeLessThan(calls.indexOf('written'));
      });

      it('asks nothing of a flow whose definition was read and sends no email', async () => {
        handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(10)), {
          targetAutomation: readerOf(packaged({ apiName: 'Contact_Feedback', condition: 'read' })),
        });

        await execute();

        expect(questions.map((q) => q.stage)).toEqual(['automation']);
        expect(calls).toContain('written');
      });

      it("asks when the target's automation could not be read, none of its emails counted", async () => {
        handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(10)), {
          targetAutomation: readerOf(new Error('INVALID_SESSION_ID: Session expired or invalid')),
        });

        await execute();

        expect(questions.map((q) => q.stage)).toEqual(['automation', 'write']);
        expect(questions[1]).toEqual(
          expect.objectContaining({
            emailsUncounted:
              "the target's automation: INVALID_SESSION_ID: Session expired or invalid",
          }),
        );
      });

      it('writes nothing when the user declines it', async () => {
        handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(10)), {
          targetAutomation: readerOf(packaged()),
        });
        answers = [true, false];

        await execute();

        expect(calls).not.toContain('written');
        expectStoppedAtTheGate('WRITE_DECLINED');
      });
    });

    describe('beside the last simulation of the same case', () => {
      /** Review's Simulate of `config`, its gate handed `boundary`. */
      async function simulateHanding(
        orchestrator: ReturnType<typeof orchestratorHanding>,
        boundary: ForgeWriteBoundary,
        config: ForgeConfig = CONFIG,
      ): Promise<void> {
        orchestrator.execute.mockImplementationOnce(async (_graph, _config, options) => {
          await options?.beforeWrite?.({ ...boundary, dryRun: true });
          return { ...RESULT, createdCount: 0, idRemapCount: 0, dryRun: true as const };
        });
        await handler.handle(
          inboundRequest({
            id: 'wv-simulate',
            type: 'forge:execute',
            timestamp: Date.now(),
            payload: { graph: graphOf(), config: { ...config, dryRun: true } },
          } as BaseMessage),
        );
      }

      it('asks, whatever the volume, before a run far past what the simulation counted, with the gap per object', async () => {
        // A clone whose dry run said 37 records wrote 34 216 into a sandbox:
        // a parent added to its graph widened what was read of its children.
        const orchestrator = orchestratorHanding(boundaryOf(40));
        handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });
        await simulateHanding(orchestrator, boundaryOf(5));
        expect(questions).toEqual([]);

        await execute();

        expect(questions).toEqual([
          expect.objectContaining({
            stage: 'write',
            total: 41,
            objects: [
              { objectApiName: 'Contact', rows: 40 },
              { objectApiName: 'Account', rows: 1 },
            ],
            simulated: {
              minutesBefore: 1,
              total: 6,
              objects: [
                { objectApiName: 'Contact', rows: 5 },
                { objectApiName: 'Account', rows: 1 },
              ],
              farAbove: true,
            },
          }),
        ]);
        expect(questions[0]).not.toHaveProperty('aboveRecords');
        expect(calls).toContain('written');
      });

      it('asks nothing of a run near what the simulation counted', async () => {
        const orchestrator = orchestratorHanding(boundaryOf(6));
        handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });
        await simulateHanding(orchestrator, boundaryOf(5));

        await execute();

        expect(questions).toEqual([]);
        expect(calls).toContain('written');
      });

      it('says what the simulation counted when the run is asked about for its volume', async () => {
        settings['safety.confirmAboveRecords'] = 3;
        const orchestrator = orchestratorHanding(boundaryOf(6));
        handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });
        await simulateHanding(orchestrator, boundaryOf(5));

        await execute();

        expect(questions).toEqual([
          expect.objectContaining({
            aboveRecords: 3,
            simulated: expect.objectContaining({ total: 6 }),
          }),
        ]);
        const [asked] = questions;
        expect(asked?.stage === 'write' ? asked.simulated : undefined).not.toHaveProperty(
          'farAbove',
        );
      });

      it('measures a run against no simulation of another record', async () => {
        const orchestrator = orchestratorHanding(boundaryOf(40));
        handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });
        await simulateHanding(orchestrator, boundaryOf(5), {
          ...CONFIG,
          recordId: '001000000000456',
        });

        await execute();

        expect(questions).toEqual([]);
        expect(calls).toContain('written');
      });
    });

    describe('over the copies an earlier clone left', () => {
      const COPY = '001000000000999';

      /** The history of the panel, holding a clone of the account between the two orgs. */
      const clonedBefore = (): void =>
        store.set(
          'forge:history',
          [
            {
              ...RESULT,
              duration: 60_000,
              sourceOrgId: 'src-org',
              targetOrgId: 'tgt-org',
              idRemapTable: { [ACCOUNT_ID]: COPY },
              idRemapCreated: [{ objectApiName: 'Account', sourceIds: [ACCOUNT_ID] }],
            },
          ],
          'forge',
        );

      const earlierCopies = {
        startedAt: '2026-10-05T23:59:00.000Z',
        objects: [{ objectApiName: 'Account', count: 1 }],
        asked: true,
      };

      beforeEach(() => {
        clonedBefore();
        mockGetConn.mockImplementation(
          async () =>
            ({
              query: vi.fn(async (soql: string) => ({
                records: [],
                done: true,
                totalSize: soql.startsWith('SELECT COUNT() FROM ') ? 1 : 0,
              })),
              queryMore: vi.fn(),
              request: vi.fn(async () => limits),
            }) as never,
        );
      });

      it('asks before the first write, whatever the volume, and writes nothing once declined', async () => {
        answers = [false];
        handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(2)), {
          targetAutomation: readerOf(QUIET),
        });

        await execute();

        expect(questions).toEqual([expect.objectContaining({ stage: 'write', earlierCopies })]);
        expect(calls).not.toContain('written');
        expectStoppedAtTheGate('WRITE_DECLINED');
      });

      it('asks of a clone stopped once its account was written, then resumed', async () => {
        const CONTACT = '003000000000123';
        const [stopped] = store.get('forge:history') as ForgeExecutionResult[];
        store.set(
          'forge:history',
          [
            {
              ...stopped,
              forgeId: 'resumed',
              retryOf: stopped!.forgeId,
              resumed: true,
              timestamp: '2026-10-06T01:00:00.000Z',
              idRemapTable: { [ACCOUNT_ID]: COPY, [CONTACT]: '003000000000999' },
              idRemapExisting: [ACCOUNT_ID],
              idRemapCreated: [{ objectApiName: 'Contact', sourceIds: [CONTACT] }],
            },
            stopped,
          ],
          'forge',
        );
        answers = [false];
        const [account] = boundaryOf(0).objects;
        handler.setForgeOrchestrator(
          orchestratorHanding({
            objects: [account!, { objectApiName: 'Contact', rows: [{ Id: CONTACT }] }],
            dryRun: false,
          }),
          { targetAutomation: readerOf(QUIET) },
        );

        await execute();

        expect(questions).toEqual([
          expect.objectContaining({
            stage: 'write',
            earlierCopies: {
              ...earlierCopies,
              objects: [...earlierCopies.objects, { objectApiName: 'Contact', count: 1 }],
            },
          }),
        ]);
        expect(calls).not.toContain('written');
      });

      it('says it with a simulation, which is asked nothing', async () => {
        const orchestrator = orchestratorHanding({ ...boundaryOf(2), dryRun: true });
        handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });
        config = { ...CONFIG, dryRun: true };

        await execute();

        expect(questions).toEqual([]);
        expect(posted('forge:execute:response')).toEqual([
          expect.objectContaining({
            payload: expect.objectContaining({
              result: expect.objectContaining({ earlierCopies }),
            }),
          }),
        ]);
      });

      it('asks nothing of another record between the same two orgs', async () => {
        handler.setForgeOrchestrator(
          orchestratorHanding({
            objects: [{ objectApiName: 'Account', rows: [{ Id: '001000000000456' }] }],
            dryRun: false,
          }),
          { targetAutomation: readerOf(QUIET) },
        );

        await execute();

        expect(questions).toEqual([]);
        expect(calls).toContain('written');
      });
    });

    it('refuses rows that take more data storage than the target has left, without asking', async () => {
      limits = { DataStorageMB: { Max: 200, Remaining: 1 } };
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(999)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([]);
      expect(calls).not.toContain('written');
      expectStoppedAtTheGate('STORAGE_EXCEEDED');
      const [error] = posted('forge:execute:error');
      expect(error.payload.gate).toEqual({
        code: 'STORAGE_EXCEEDED',
        storage: { estimateMB: 1.96, remainingMB: 1 },
      });
      expect(error.payload.message).toBe(
        'The records to write take about 1.96 MB of data storage, and DEV has 1 MB left of ' +
          '200 MB: leave objects out, lower the records per object, or free data storage in ' +
          'DEV. Nothing was written.',
      );
      expect(runs()).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          guard: 'allowed',
          details: { code: 'STORAGE_EXCEEDED' },
        }),
      ]);
    });

    it('refuses, minutes after a run into the same org, rows that fit only the room that run already took', async () => {
      // The target by its own id: what a run wrote is kept under it.
      const target = '00D000000000003AAA';
      // Two clones of two accounts: the same one twice would be refused as
      // the copy of what the first wrote.
      const run = (id: string, recordId: string) =>
        handler.handle(
          inboundRequest({
            id,
            type: 'forge:execute',
            timestamp: Date.now(),
            payload: { graph: graphOf(), config: { ...CONFIG, recordId, targetOrgId: target } },
          } as BaseMessage),
        );
      // The org says 5 MB left, before the first run and after it alike:
      // Salesforce counts a load minutes after it.
      limits = { DataStorageMB: { Max: 5, Remaining: 5 } };
      const first = orchestratorHanding(boundaryOf(1_023));
      first.execute.mockImplementation(async (_graph, _config, options) => {
        await options?.beforeWrite?.(boundaryOf(1_023));
        calls.push('written');
        return {
          ...RESULT,
          createdCount: 1_024,
          idRemapByObject: [
            { objectApiName: 'Account', created: 1, linked: 0 },
            { objectApiName: 'Contact', created: 1_023, linked: 0 },
          ],
        };
      });
      handler.setForgeOrchestrator(first, { targetAutomation: readerOf(QUIET) });
      await run('wv-first', ACCOUNT_ID);
      expect(calls.filter((call) => call === 'written')).toHaveLength(1);
      vi.mocked(deps.broker.postToWebview).mockClear();

      // 1 700 records, about 3.33 MB, against the 5 MB said, 2 MB of it
      // taken by the first run: refused for those 2 MB alone.
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(1_699)), {
        targetAutomation: readerOf(QUIET),
      });
      await run('wv-execute', '001000000000456');

      expect(calls.filter((call) => call === 'written')).toHaveLength(1);
      expectStoppedAtTheGate('STORAGE_EXCEEDED');
      const [error] = posted('forge:execute:error');
      expect(error.payload.gate).toEqual({
        code: 'STORAGE_EXCEEDED',
        storage: {
          estimateMB: 3.33,
          remainingMB: 5,
          uncountedWrites: { mb: 2, runs: 1, minutes: 1 },
        },
      });
      expect(error.payload.message).toBe(
        'The records to write take about 3.33 MB of data storage, and UAT has 5 MB left of 5 MB ' +
          '(about 2 MB of it taken by what a run from this machine wrote to UAT in the last 1 ' +
          'minute(s), which Salesforce has not counted yet): leave objects out, lower the ' +
          'records per object, or free data storage in UAT. Nothing was written.',
      );
    });

    it('refuses, while a run into the same org writes, rows that fit only the room that run is about to take', async () => {
      // Two runs at once did not see each other: the first noted what it
      // wrote as it ended, and the second's gate read the room it was taking.
      const target = '00D000000000004AAA';
      const run = (on: ForgeHandler, id: string, recordId: string) =>
        on.handle(
          inboundRequest({
            id,
            type: 'forge:execute',
            timestamp: Date.now(),
            payload: { graph: graphOf(), config: { ...CONFIG, recordId, targetOrgId: target } },
          } as BaseMessage),
        );
      limits = { DataStorageMB: { Max: 5, Remaining: 5 } };
      // Another window: a window runs one clone at a time.
      const other = new ForgeHandler(deps);
      other.setJournalLocks(locks.opened());
      other.setForgeOrchestrator(orchestratorHanding(boundaryOf(1_699)), {
        targetAutomation: readerOf(QUIET),
      });
      const first = orchestratorHanding(boundaryOf(1_023));
      first.execute.mockImplementation(async (_graph, _config, options) => {
        await options?.beforeWrite?.(boundaryOf(1_023));
        calls.push('written');
        // 1 700 records, about 3.33 MB, against the 5 MB said, 2 MB of it
        // the first run's, still writing: refused for those 2 MB alone.
        await run(other, 'wv-second', '001000000000456');
        return { ...RESULT, createdCount: 0, idRemapByObject: [] };
      });
      handler.setForgeOrchestrator(first, { targetAutomation: readerOf(QUIET) });

      await run(handler, 'wv-first', ACCOUNT_ID);

      expect(calls.filter((call) => call === 'written')).toHaveLength(1);
      const [error] = posted('forge:execute:error');
      expect(error.payload.gate).toMatchObject({
        code: 'STORAGE_EXCEEDED',
        storage: { remainingMB: 5, uncountedWrites: { runs: 1, minutes: 1, writing: 1 } },
      });
      expect(error.payload.message).toContain(
        'UAT has 5 MB left of 5 MB (about 2 MB of it taken by what a run from this machine is ' +
          'still writing to UAT, begun 1 minute(s) ago, which Salesforce has not counted yet)',
      );
      // Noted with what its gate weighed a record of each object at, which
      // its end is weighed by: a person account's run was taken off once
      // ended as any account's.
      const begun = readFileSync(
        path.join(storageWrittenDirOf(), `${target.slice(0, 15)}.ndjson`),
        'utf8',
      )
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .find((note) => 'begunMB' in note);
      expect(begun?.['rowBytes']).toEqual({ Account: 2048, Contact: 2048 });
    });

    it('asks near what the target has left, whatever the volume', async () => {
      // 100 records take 0.2 MB: more than 80 % of what is left once the
      // half MB of the rounding of what the org says is set aside.
      limits = { DataStorageMB: { Max: 200, Remaining: 0.72 } };
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(99)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'write',
          total: 100,
          storage: expect.objectContaining({ near: true, remainingMB: 0.72 }),
        }),
      ]);
      expect(questions[0]).not.toHaveProperty('aboveRecords');
    });

    it('asks when the rows would leave the target under a tenth of its daily API requests, whatever the volume, as a seed is asked', async () => {
      // Six records into a target with 1 400 of its 15 000 requests left: it
      // wrote without a word, where a seed of as many was asked.
      limits = {
        DataStorageMB: { Max: 200, Remaining: 150 },
        DailyApiRequests: { Max: 15_000, Remaining: 1_400 },
      };
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(5)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'write',
          total: 6,
          apiRequests: expect.objectContaining({ remaining: 1_400, max: 15_000 }),
        }),
      ]);
      expect(questions[0]).not.toHaveProperty('aboveRecords');
      expect(calls).toContain('written');
    });

    it('writes nothing when the user declines a run near the target’s daily API requests', async () => {
      limits = {
        DataStorageMB: { Max: 200, Remaining: 150 },
        DailyApiRequests: { Max: 15_000, Remaining: 1_400 },
      };
      answers = [false];
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(5)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(calls).not.toContain('written');
      expectStoppedAtTheGate('WRITE_DECLINED');
    });

    it('asks nothing of a run that leaves the target more than a tenth of its daily API requests', async () => {
      limits = {
        DataStorageMB: { Max: 200, Remaining: 150 },
        DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      };
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(5)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([]);
      expect(calls).toContain('written');
    });

    it('asks when the target will not say what it has left, and never refuses the run for that alone', async () => {
      limits = new Error('INSUFFICIENT_ACCESS: insufficient access rights on object id');
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(5)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'write',
          storage: {
            estimateMB: (6 * 2048) / MB,
            unread: 'INSUFFICIENT_ACCESS: insufficient access rights on object id',
          },
        }),
      ]);
      expect(calls).toContain('written');
    });

    it("puts the guard's large-volume warning in the question past 50 000 records on a sandbox", async () => {
      limits = { DataStorageMB: { Max: 1_000, Remaining: 900 } };
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(50_000)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({ total: 50_001, aboveRecords: 2_000, largeVolume: 50_000 }),
      ]);
    });

    it('stops the run with nothing written when the user declines', async () => {
      answers = [false];
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(2_400)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(calls).not.toContain('written');
      expectStoppedAtTheGate('WRITE_DECLINED');
      expect(runs()).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          guard: 'declined',
          details: { code: 'WRITE_DECLINED' },
        }),
      ]);
    });
  });

  describe('through a real run', () => {
    const FIELDS: Record<string, FieldInfo[]> = {
      Account: [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Name', queryable: true, createable: true, isReference: false },
      ],
      Contact: [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'LastName', queryable: true, createable: true, isReference: false },
        {
          name: 'AccountId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Account'],
          nillable: true,
        },
      ],
    };

    /** An executor over a source holding the account and `n` of its contacts. */
    function realRun(n: number): ForgeExecutorDeps {
      const executorDeps = {
        describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
        queryRecords: vi.fn(async (org: string, soql: string) => {
          if (org !== 'src-org') return [];
          if (/FROM Account\b/.test(soql)) return [{ Id: ACCOUNT_ID, Name: 'Acme' }];
          if (/FROM Contact\b/.test(soql)) return contacts(n);
          return [];
        }),
        insertRecords: vi.fn(async (_org: string, _object: string, rows: unknown[]) =>
          rows.map((_, i) => ({
            id: `003${String(900 + i).padStart(12, '0')}`,
            success: true,
            errors: [],
          })),
        ),
      } satisfies ForgeExecutorDeps;
      handler.setForgeOrchestrator(
        new ForgeOrchestrator({
          discoveryService: {} as ForgeOrchestratorDeps['discoveryService'],
          executor: new ForgeExecutor(executorDeps),
        }),
        { targetAutomation: readerOf(QUIET) },
      );
      return executorDeps;
    }

    it('writes nothing of a plan a hundred times the size its dry run said, once the user declines', async () => {
      // The dry run counted 37 records; the real read held 3 700 contacts.
      answers = [false];
      const executorDeps = realRun(3_700);

      await execute();

      expect(questions).toEqual([
        expect.objectContaining({ stage: 'write', total: 3_701, aboveRecords: 2_000 }),
      ]);
      expect(executorDeps.insertRecords).not.toHaveBeenCalled();
      expectStoppedAtTheGate('WRITE_DECLINED');
      expect(runs()).toEqual([
        expect.objectContaining({ outcome: 'stopped', objects: [], guard: 'declined' }),
      ]);
      expect(store.get('forge:history')).toBeUndefined();
    });

    it('writes nothing when the rows do not fit in the target', async () => {
      limits = { DataStorageMB: { Max: 200, Remaining: 2 } };
      const executorDeps = realRun(1_500);

      await execute();

      expect(questions).toEqual([]);
      expect(executorDeps.insertRecords).not.toHaveBeenCalled();
      expectStoppedAtTheGate('STORAGE_EXCEEDED');
    });

    it('writes once the user confirms', async () => {
      const executorDeps = realRun(2_100);

      await execute();

      expect(questions.map((q) => q.stage)).toEqual(['write']);
      expect(executorDeps.insertRecords).toHaveBeenCalled();
      expect(posted('forge:execute:response')).toHaveLength(1);
    });
  });

  describe('the requests sent the target before it', () => {
    /*
     * The command line prices with the run's writes what it sent the target
     * before its gate, discovery and the read of the target's automation
     * among it; the panel priced the writes alone. An account and a contact
     * take two calls, the target's automation is read in three, and its
     * record types, its limits and who the run writes as in one each.
     */

    /** The target's limits, `remaining` of its daily requests left. */
    const leaving = (remaining: number) => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: remaining },
    });

    /** An orchestrator whose discovery of `found` sends each org as told, and whose run hands an account and a contact to the gate. */
    function discovering(found: ForgeGraph, sent: { source: number; target: number }) {
      const orchestrator = orchestratorHanding(boundaryOf(1));
      Object.assign(orchestrator, {
        discover: vi.fn(async () => {
          discoveryRequestSent('src-org', sent.source);
          discoveryRequestSent('tgt-org', sent.target);
          return found;
        }),
      });
      Object.assign(deps.broker, { replyToRequester: vi.fn() });
      handler.setForgeOrchestrator(orchestrator, { targetAutomation: readerOf(QUIET) });
      return orchestrator;
    }

    function discover(): Promise<boolean> {
      return handler.handle(
        inboundRequest({
          id: 'wv-discover',
          type: 'forge:discover',
          timestamp: Date.now(),
          payload: { config: CONFIG },
        } as BaseMessage),
      );
    }

    /** The message the run was refused with for its requests, if it was. */
    const refusal = (): string | undefined => {
      const [error] = posted('forge:execute:error');
      return error?.payload.code === 'API_BUDGET_EXCEEDED'
        ? String(error.payload.message)
        : undefined;
    };

    it('prices with the writes what the read of the target’s automation sent it', async () => {
      limits = leaving(4);
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(1)), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(refusal()).toContain('The run takes about 8 API requests');
      // The rows the target refuses for a record lock go again, which no
      // estimate made before the write counts: said, as a sync's refusal is.
      expect(refusal()).toContain(`${LOCK_RESENDS_NOT_COUNTED} Nothing was written.`);
      expect(calls).not.toContain('written');
    });

    it('prices what copying the files of its records sends it', async () => {
      limits = leaving(4);
      handler.setForgeOrchestrator(orchestratorHanding({ ...boundaryOf(1), fileRequests: 60 }), {
        targetAutomation: readerOf(QUIET),
      });

      await execute();

      expect(refusal()).toContain('The run takes about 68 API requests');
      expect(calls).not.toContain('written');
    });

    it('prices too what the discovery of the graph it runs sent the target, never what it sent the source', async () => {
      limits = leaving(8);
      discovering(graphOf(), { source: 6, target: 4 });

      await discover();
      await execute();

      expect(refusal()).toContain('The run takes about 12 API requests');
      expect(calls).not.toContain('written');
    });

    it('prices too what the run sent the target before its gate, never what it read of the source', async () => {
      // What the executor sent the target once it had the run — its
      // describes, the records it looked for there — beside the record types
      // and limits read of it for the run: the command line prices all it
      // sent the target before its gate, and the panel's gate, priced on the
      // rest alone, let a run through below what it took of the day.
      limits = leaving(10);
      const sent = new Map<string, number>();
      const send = (orgId: string, requests: number): void => {
        sent.set(orgId, (sent.get(orgId) ?? 0) + requests);
      };
      const orchestrator = orchestratorHanding();
      orchestrator.execute.mockImplementation(async (_graph, _config, options) => {
        send('src-org', 30);
        send('tgt-org', 4);
        await options?.beforeWrite?.(boundaryOf(1));
        calls.push('written');
        return RESULT;
      });
      handler.setForgeOrchestrator(orchestrator, {
        targetAutomation: readerOf(QUIET),
        requestsSent: () => [...sent.values()].reduce((sum, n) => sum + n, 0),
        requestsSentTo: (orgId) => sent.get(orgId) ?? 0,
      });

      await execute();

      // Its 2 writes, the automation's 3, the record types', the limits' and
      // its user's 3, and the executor's 4 of the target; the source's 30 apart.
      expect(refusal()).toContain('The run takes about 12 API requests');
      expect(calls).not.toContain('written');
    });

    it('hands the run, apart from its smaller calls, the requests counted for the rows a duplicate rule may refuse', async () => {
      // Eight requests for the run, and one for its contact: the eleven left
      // allow it one smaller call, and the contact is sent again all the same.
      limits = leaving(11);
      const answers: unknown[] = [];
      const orchestrator = orchestratorHanding();
      orchestrator.execute.mockImplementation(async (_graph, _config, options) => {
        answers.push(await options?.beforeWrite?.(boundaryOf(1)));
        return RESULT;
      });
      const targetGaps = { mayBlock: () => new Set(['Contact']) } as unknown as TargetGapReader;
      handler.setForgeOrchestrator(orchestrator, {
        targetAutomation: readerOf(QUIET),
        targetGaps,
      });

      await execute();

      expect(answers).toEqual([{ splitAllowance: 1, ruledRows: 1 }]);
    });

    it('prices no discovery of another graph', async () => {
      limits = leaving(8);
      discovering(
        { ...graphOf(), nodes: [...graphOf().nodes, node('Case', 1)] },
        { source: 6, target: 4 },
      );

      await discover();
      await execute();

      expect(refusal()).toBeUndefined();
      expect(calls).toContain('written');
    });
  });

  describe('muting the target’s automation', () => {
    /** The contacts' flow, its bypass held by the permission set `Data_Load`. */
    const MUTABLE: ForgeTargetAutomation = {
      ...FIRES,
      bypassGrants: [
        {
          permission: 'Load_Data',
          permissionSets: [{ name: 'Data_Load', label: 'Data load', grants: 1 }],
        },
      ],
    };
    const SET = '0PSxx0000000001AAA';

    function muting(
      setup: Parameters<typeof memoryPermissionOrg>[0] = {},
      boundary: ForgeWriteBoundary = boundaryOf(1),
    ) {
      const dir = mkdtempSync(path.join(tmpdir(), 'forge-mute-'));
      const org = memoryPermissionOrg({
        sets: [{ id: SET, name: 'Data_Load' }],
        beforeWrite: (write) => {
          calls.push(`assignment ${write.kind}`);
        },
        ...setup,
      });
      // The executor hands the rows to the write gate before it writes one:
      // the lease is taken there, once the gate lets them through.
      handler.setForgeOrchestrator(orchestratorHanding(boundary), {
        targetAutomation: readerOf(MUTABLE),
        muteOrg: async () => muteOrgOf(org.connection),
        muteLeases: { dir, renewEveryMs: 0 },
      });
      return { org, done: () => rmSync(dir, { recursive: true, force: true }) };
    }

    function executeMuted(): Promise<boolean> {
      return handler.handle(
        inboundRequest({
          id: 'wv-execute',
          type: 'forge:execute',
          timestamp: Date.now(),
          payload: { graph: graphOf(), config: CONFIG, muteAutomation: true },
        } as BaseMessage),
      );
    }

    it('counts with its lease the record types the run reads again once the set is assigned', async () => {
      limits = {
        DataStorageMB: { Max: 200, Remaining: 150 },
        DailyApiRequests: { Max: 15_000, Remaining: 3 },
      };
      const { done } = muting({}, { ...boundaryOf(1), typesReadAgain: 4 });

      await executeMuted();

      // Who the run writes as, three reads, the set assigned and taken back; and the four.
      const [error] = posted('forge:execute:error');
      expect(error?.payload.message).toContain(
        '10 of them to assign and take back the permission sets',
      );
      expect(calls).not.toContain('written');
      done();
    });

    it('asks only about what still runs, holds the bypass while it writes, and gives it back after', async () => {
      const { org, done } = muting();

      await executeMuted();

      // The flow its bypass keeps quiet is asked about no more: the trigger is.
      expect(questions).toHaveLength(1);
      expect(questions[0]).toMatchObject({
        stage: 'automation',
        fired: [{ objectApiName: 'Contact', kind: 'trigger', name: 'ContactTrigger' }],
        // Held for the run: nothing left to assign.
        assign: [],
      });
      expect(
        calls.filter((call) => call !== 'connection tgt-org' && call !== 'connection src-org'),
      ).toEqual(['asked automation', 'assignment insert', 'written', 'assignment delete']);
      expect(org.assignments()).toEqual([]);
      const [response] = posted('forge:execute:response');
      expect(response.payload.result).toMatchObject({
        mutedAutomation: {
          state: 'muted',
          assigned: ['Data_Load'],
          released: true,
          silenced: [expect.objectContaining({ name: 'Contact welcome' })],
          stillRan: [expect.objectContaining({ name: 'ContactTrigger', why: 'noBypass' })],
        },
      });
      expect(runs()[0]).toMatchObject({
        muted: {
          state: 'muted',
          assigned: ['Data_Load'],
          silenced: 1,
          stillRan: 1,
          released: true,
        },
      });
      done();
    });

    it('says in its result and its audit entry the validation rule the set lifts beside the flow', async () => {
      // The trap org's shape: the set held for the flow's bypass grants a validation rule's too.
      const dir = mkdtempSync(path.join(tmpdir(), 'forge-mute-'));
      const org = memoryPermissionOrg({ sets: [{ id: SET, name: 'Data_Load' }] });
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(1)), {
        targetAutomation: readerOf({
          ...MUTABLE,
          bypassGrants: [
            {
              permission: 'Load_Data',
              permissionSets: [
                {
                  name: 'Data_Load',
                  label: 'Data load',
                  grants: 2,
                  customPermissions: ['Bypass_VR', 'Load_Data'],
                },
              ],
            },
          ],
          validationRuleBypasses: [
            { objectApiName: 'Contact', name: 'Email_Required', permissions: ['Bypass_VR'] },
          ],
        }),
        muteOrg: async () => muteOrgOf(org.connection),
        muteLeases: { dir, renewEveryMs: 0 },
      });

      await executeMuted();

      const [response] = posted('forge:execute:response');
      expect(response.payload.result).toMatchObject({
        mutedAutomation: {
          state: 'muted',
          alsoLifted: [
            {
              objectApiName: 'Contact',
              kind: 'validationRule',
              name: 'Email_Required',
              permission: 'Bypass_VR',
              permissionSet: 'Data_Load',
            },
          ],
        },
      });
      expect(runs()[0]).toMatchObject({ muted: { assigned: ['Data_Load'], alsoLifted: 1 } });
      rmSync(dir, { recursive: true, force: true });
    });

    it('takes the lease only once the write gate lets the rows through: a write declined there assigns nothing', async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'forge-mute-'));
      const org = memoryPermissionOrg({
        sets: [{ id: SET, name: 'Data_Load' }],
        beforeWrite: (write) => {
          calls.push(`assignment ${write.kind}`);
        },
      });
      // Past the volume that asks: the gate puts its question, which is declined.
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(2_100)), {
        targetAutomation: readerOf(MUTABLE),
        muteOrg: async () => muteOrgOf(org.connection),
        muteLeases: { dir, renewEveryMs: 0 },
      });
      answers = [true, false];

      await executeMuted();

      expect(questions.map((q) => q.stage)).toEqual(['automation', 'write']);
      expect(calls.filter((call) => call.startsWith('assignment'))).toEqual([]);
      expect(org.writes).toEqual([]);
      expect(calls).not.toContain('written');
      expectStoppedAtTheGate('WRITE_DECLINED');
      rmSync(dir, { recursive: true, force: true });
    });

    it('stops at the write gate, nothing written, when the lease cannot be taken there', async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'forge-mute-'));
      const org = memoryPermissionOrg({
        sets: [{ id: SET, name: 'Data_Load' }],
        refuseAssigning: { [SET]: 'INSUFFICIENT_ACCESS_OR_READONLY' },
      });
      handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(1)), {
        targetAutomation: readerOf(MUTABLE),
        muteOrg: async () => muteOrgOf(org.connection),
        muteLeases: { dir, renewEveryMs: 0 },
      });

      await executeMuted();

      expect(calls).not.toContain('written');
      expect(org.assignments()).toEqual([]);
      expect(posted('forge:execute:error')[0]?.payload).toMatchObject({ code: 'MUTE_FAILED' });
      expect(runs()).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          objects: [],
          details: expect.objectContaining({ code: 'MUTE_FAILED' }),
        }),
      ]);
      expect(store.get('forge:history')).toBeUndefined();
      rmSync(dir, { recursive: true, force: true });
    });

    // The journal of the leases written again once the set is assigned, to a
    // folder turned read only: the run failed uncoded, the set left assigned
    // to the user, and the lease held for its hour by the editor's process.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'stops at the write gate with its code, the set taken back, when the journal cannot be written once it is assigned',
      async () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'forge-mute-'));
        let readOnly = false;
        const org = memoryPermissionOrg({
          sets: [{ id: SET, name: 'Data_Load' }],
          beforeWrite: (write) => {
            if (write.kind === 'insert' && !readOnly) {
              chmodSync(dir, 0o500);
              readOnly = true;
            }
          },
        });
        handler.setForgeOrchestrator(orchestratorHanding(boundaryOf(1)), {
          targetAutomation: readerOf(MUTABLE),
          muteOrg: async () => muteOrgOf(org.connection),
          muteLeases: { dir, renewEveryMs: 0 },
        });

        try {
          await executeMuted();
        } finally {
          chmodSync(dir, 0o700);
        }

        expect(calls).not.toContain('written');
        expect(org.writes.map((write) => write.kind)).toEqual(['insert', 'delete']);
        expect(org.assignments()).toEqual([]);
        const payload = posted('forge:execute:error')[0]?.payload;
        expect(payload).toMatchObject({ code: 'MUTE_FAILED' });
        expect(payload?.['message']).toBe(
          `The journal of the mute leases in ${dir} could not be written (EACCES): the user ` +
            'SandForge runs as must read and write that folder, or SANDFORGE_MUTE_LEASES_DIR ' +
            'name another, the same for every run that mutes the org. What this run had ' +
            'assigned was taken back: Data_Load.',
        );
        expect(runs()).toEqual([
          expect.objectContaining({
            outcome: 'stopped',
            objects: [],
            details: expect.objectContaining({ code: 'MUTE_FAILED' }),
          }),
        ]);
        rmSync(dir, { recursive: true, force: true });
      },
    );

    it('writes nothing, and assigns nothing, for a user who cannot assign permission sets', async () => {
      const { org, done } = muting({ canAssign: false });

      await executeMuted();

      expect(calls).not.toContain('written');
      expect(org.writes).toEqual([]);
      const errors = posted('forge:execute:error');
      expect(errors[0].payload).toMatchObject({ code: 'MUTE_NO_RIGHT' });
      expect(runs()).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          details: expect.objectContaining({ code: 'MUTE_NO_RIGHT' }),
        }),
      ]);
      done();
    });

    it('asks about the flow as ever without the option', async () => {
      const { org, done } = muting();

      await execute();

      expect(questions[0]).toMatchObject({
        fired: [
          { objectApiName: 'Contact', kind: 'trigger', name: 'ContactTrigger' },
          { objectApiName: 'Contact', kind: 'flow', name: 'Contact welcome' },
        ],
      });
      expect(org.writes).toEqual([]);
      done();
    });
  });
});
