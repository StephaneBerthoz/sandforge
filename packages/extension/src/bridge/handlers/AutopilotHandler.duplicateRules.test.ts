import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutopilotPlanDuplicateRules, BaseMessage } from '@sandforge/shared';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { AutopilotHandler } from './AutopilotHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/*
 * An Autopilot run into an org whose contact rule reports left a duplicate
 * record set there, empty once its contacts were deleted, and neither the
 * plan nor the result had named a duplicate rule.
 */

const PLAN = {
  waves: [
    { order: 0, objects: ['Account'], dependsOn: [] },
    { order: 1, objects: ['Contact', 'Case'], dependsOn: [0] },
  ],
  totalRecords: 9,
  estimatedDurationSec: 1,
  estimatedApiCalls: 2,
  complianceFramework: 'none',
  anonymizationSummary: { totalRules: 0, rulesByType: {} },
  cycleResolutions: [],
};

const RULE_ROWS = [
  { DeveloperName: 'Same_Contact', MasterLabel: 'Same contact', SobjectType: 'Contact' },
  { DeveloperName: 'Same_Account', MasterLabel: 'Same account', SobjectType: 'Account' },
  { DeveloperName: 'Same_Lead', MasterLabel: 'Same lead', SobjectType: 'Lead' },
];

describe('AutopilotHandler — the duplicate rules of the target', () => {
  let handler: AutopilotHandler;
  let deps: HandlerDeps;
  let asked: number;
  let refuse: boolean;

  beforeEach(() => {
    asked = 0;
    refuse = false;
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      orgManager: { getOrg: vi.fn() },
      infraServices: { productionGuard: new ProductionGuard() },
      nextId: () => String(++n),
    } as unknown as HandlerDeps;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      request: async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } }),
      query: async (soql: string) => {
        if (!soql.includes('FROM DuplicateRule ')) return { records: [], done: true };
        asked++;
        if (refuse) throw new Error('INSUFFICIENT_ACCESS: no view of Setup');
        return { records: RULE_ROWS, done: true };
      },
    } as never);
    handler = new AutopilotHandler(deps);
    handler.setTargetAutomation({
      read: async () => ({
        objectsRead: ['Account', 'Contact'],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 6,
      }),
    });
    handler.setOrchestrator({
      scanSchemas: vi.fn(async () => ({
        objectDescribes: new Map(),
        recordCounts: new Map([
          ['Account', 4],
          ['Contact', 5],
          ['Case', 0],
        ]),
        totalObjectsScanned: 3,
      })),
      buildGraph: vi.fn(() => ({ nodes: [], edges: [] })),
      buildCompliance: vi.fn(() => ({ profile: {}, rules: [] })),
      generatePlan: vi.fn(() => PLAN),
      // The target takes the accounts, and refuses every contact.
      executePlan: vi.fn(async () => ({
        totalSuccess: 4,
        totalFailure: 5,
        totalSkipped: 0,
        elapsedMs: 1,
        completedObjects: ['Account'],
        failedObjects: ['Contact'],
        skippedObjects: [],
        objectOutcomes: {
          Account: { written: 4, linked: 0, failed: 0, refusals: [] },
          Contact: { written: 0, linked: 0, failed: 5, refusals: [] },
        },
      })),
      generateReport: vi.fn(),
    } as unknown as Parameters<AutopilotHandler['setOrchestrator']>[0]);
  });

  const send = (id: string, type: string, payload: Record<string, unknown>) =>
    handler.handle(inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage));

  const plan = (id: string) =>
    send(id, 'autopilot:generate-plan', { complianceFramework: id === 'plan-1' ? 'none' : 'gdpr' });

  const scan = () =>
    send('scan-1', 'autopilot:scan-schema', {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      selectedObjects: ['Account', 'Contact', 'Case'],
      includeStandardObjects: true,
    });

  /** What the message of `type` answering a request says of the rules. */
  function rulesIn(type: string, correlationId: string): AutopilotPlanDuplicateRules | undefined {
    const message = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .find((m) => m.type === type && m.correlationId === correlationId);
    expect(message, `${type} of ${correlationId}`).toBeDefined();
    return message?.payload.duplicateRules as AutopilotPlanDuplicateRules | undefined;
  }

  it('names them with the plan, on the objects that hold records, then with the result, on those it wrote', async () => {
    await scan();
    await plan('plan-1');
    await plan('plan-2');

    const named = {
      objects: [
        { objectApiName: 'Account', rules: ['Same account'] },
        { objectApiName: 'Contact', rules: ['Same contact'] },
      ],
    };
    expect(rulesIn('autopilot:plan-ready', 'plan-1')).toEqual(named);
    expect(rulesIn('autopilot:plan-ready', 'plan-2')).toEqual(named);

    await send('run-1', 'autopilot:execute', { grappeThreshold: 0 });

    // No contact went in: no set reports one.
    expect(rulesIn('autopilot:completed', 'run-1')).toEqual({ objects: [named.objects[0]] });
    expect(asked).toBe(1);
  });

  it('says why the target would not list them, and asks again with the next plan', async () => {
    refuse = true;
    await scan();
    await plan('plan-1');
    expect(rulesIn('autopilot:plan-ready', 'plan-1')).toEqual({
      objects: [],
      unread: 'INSUFFICIENT_ACCESS: no view of Setup',
    });

    refuse = false;
    await plan('plan-2');
    expect(rulesIn('autopilot:plan-ready', 'plan-2')?.objects).toHaveLength(2);
    expect(asked).toBe(2);
  });
});
