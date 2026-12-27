import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AutopilotOneLineTexts,
  AutopilotPlanWriteGate,
  BaseMessage,
  ExecutionPlan,
} from '@sandforge/shared';
import { AutopilotHandler } from './AutopilotHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import type {
  AutopilotRunOptions,
  ExecutionResult,
} from '../../modules/autopilot/AutopilotExecutor.js';
import { AutopilotGrappeAdapter } from '../../modules/autopilot/AutopilotGrappeAdapter.js';
import { AutopilotOrchestrator } from '../../modules/autopilot/AutopilotOrchestrator.js';
import { ComplianceEngine } from '../../modules/autopilot/ComplianceEngine.js';
import { DependencyGraphBuilder } from '../../modules/autopilot/DependencyGraphBuilder.js';
import { ExecutionPlanGenerator } from '../../modules/autopilot/ExecutionPlanGenerator.js';
import { RecordIdRemapper } from '../../modules/autopilot/RecordIdRemapper.js';
import { SchemaScanner } from '../../modules/autopilot/SchemaScanner.js';
import { SmartAnonymizer } from '../../modules/autopilot/SmartAnonymizer.js';
import { ProductionGuard, type RunConfirmation } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { countingConnection, largeOrg } from '../../test/largeOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/*
 * A plan that anonymizes everything says, before it writes, which texts of
 * one line its run reads and whose names it reads first; its gate counts the
 * requests that takes; the run is given what tells those texts, and its
 * results say what it read. The plan of any other framework says none of it.
 */
describe('the one-line texts of a plan that anonymizes everything', () => {
  let handler: AutopilotHandler;
  let deps: HandlerDeps;
  let orchestrator: AutopilotOrchestrator;
  let questions: RunConfirmation[];
  let sourceLeft: number;

  beforeEach(() => {
    questions = [];
    sourceLeft = 14_000;
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn((id: string) => ({ orgType: 'Sandbox', alias: id.toUpperCase() })),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: async (question) => {
            questions.push(question);
            return true;
          },
        }),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    handler = new AutopilotHandler(deps);
    orchestrator = new AutopilotOrchestrator({
      schemaScanner: new SchemaScanner(),
      graphBuilder: new DependencyGraphBuilder(),
      complianceEngine: new ComplianceEngine(),
      anonymizer: new SmartAnonymizer(),
      planGenerator: new ExecutionPlanGenerator(),
      remapper: new RecordIdRemapper(),
      createExecutor: () => {
        throw new Error('the test runs no executor');
      },
      grappeAdapter: new AutopilotGrappeAdapter(),
    });
    handler.setOrchestrator(orchestrator);
    const org = largeOrg({ customObjects: 0 });
    mockGetConn.mockReset();
    mockGetConn.mockImplementation(async (orgId: string) => {
      const { conn } = countingConnection(org);
      return {
        ...conn,
        request: async () => ({
          DataStorageMB: { Max: 200, Remaining: 150 },
          DailyApiRequests: { Max: 15_000, Remaining: orgId === 'src' ? sourceLeft : 14_000 },
        }),
      } as never;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const send = (id: string, type: string, payload: Record<string, unknown>) =>
    handler.handle(inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage));

  /** The payloads posted under `type`, in order. */
  function posted<T>(type: string): T[] {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: T })
      .filter((m) => m.type === type)
      .map((m) => m.payload);
  }

  /** Scan the contacts and the cases, and plan them under `complianceFramework`. */
  async function planned(complianceFramework: string) {
    await send('scan-1', 'autopilot:scan-schema', {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      selectedObjects: ['Contact', 'Case'],
      includeStandardObjects: true,
    });
    await send('plan-1', 'autopilot:generate-plan', { complianceFramework });
    const ready = posted<{
      plan: ExecutionPlan;
      writeGate?: AutopilotPlanWriteGate;
      oneLineTexts?: AutopilotOneLineTexts;
    }>('autopilot:plan-ready').at(-1);
    if (!ready) throw new Error('no plan');
    return ready;
  }

  /** The executor, answering `result`: the options it was handed. */
  function executor(result: Partial<ExecutionResult> = {}): AutopilotRunOptions[] {
    const handed: AutopilotRunOptions[] = [];
    vi.spyOn(orchestrator, 'executePlan').mockImplementation(async (...args) => {
      handed.push(args[7] ?? {});
      return {
        totalSuccess: 3,
        totalFailure: 0,
        totalSkipped: 0,
        elapsedMs: 10,
        completedObjects: ['Contact', 'Case'],
        failedObjects: [],
        skippedObjects: [],
        ...result,
      };
    });
    return handed;
  }

  it('says with the plan which texts its run reads and whose names it reads first, and counts those reads', async () => {
    const standard = await planned('gdpr');
    const { plan, oneLineTexts, writeGate } = await planned('every_personal_field');

    // The 20 accounts the contacts and the cases name are read by id, 200 a request.
    expect(plan.waves.flatMap((wave) => wave.objects).sort()).toEqual([
      'Account',
      'Case',
      'Contact',
    ]);
    expect(oneLineTexts).toEqual({
      shortTexts: [{ objectApiName: 'Case', fields: ['Subject'] }],
      namesFrom: expect.arrayContaining([
        { objectApiName: 'Account', records: 20 },
        { objectApiName: 'Contact', records: 40 },
      ]),
      requests: 2,
    });
    expect(writeGate?.source?.estimate).toBe((standard.writeGate?.source?.estimate ?? 0) + 2);
  });

  it('says nothing of them under another framework, whose run is handed nothing to read them by', async () => {
    const handed = executor();

    const { oneLineTexts } = await planned('gdpr');
    await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });

    expect(oneLineTexts).toBeUndefined();
    expect(handed).toHaveLength(1);
    expect(handed[0]).not.toHaveProperty('sourceDescribes');
    expect(posted('autopilot:completed')[0]).not.toHaveProperty('namesInTexts');
  });

  it('hands the run the describes its scan read, and says in its results what it read them for', async () => {
    const shortTexts = [{ objectApiName: 'Case', fields: ['Subject'] }];
    const namesInTexts = {
      people: 40,
      companies: 20,
      requests: 2,
      unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
    };
    const handed = executor({ shortTexts, namesInTexts });

    await planned('every_personal_field');
    await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });

    expect([...(handed[0]?.sourceDescribes?.keys() ?? [])].sort()).toEqual([
      'Account',
      'Case',
      'Contact',
    ]);
    expect(posted('autopilot:completed')[0]).toMatchObject({ shortTexts, namesInTexts });
  });

  it('counts the reads of the names in what its gate says of a source near its limit', async () => {
    sourceLeft = 60;
    executor();

    const { writeGate } = await planned('every_personal_field');
    await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });

    expect(questions[0]).toMatchObject({
      stage: 'write',
      sourceApiRequests: {
        org: 'SRC',
        estimate: writeGate?.source?.estimate,
        remaining: 60,
      },
    });
  });
});
