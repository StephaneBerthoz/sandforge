import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AutopilotHandler } from './AutopilotHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import type {
  AutopilotPlanValidationRules,
  BaseMessage,
  ForgeTargetAutomation,
  ForgeTargetFlow,
} from '@sandforge/shared';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { countingConnection, type LargeOrgRow } from '../../test/largeOrg.js';
import { fitConnection, fitOrg } from '../../test/fitOrg.js';
import { AutopilotOrchestrator } from '../../modules/autopilot/AutopilotOrchestrator.js';
import { SchemaScanner } from '../../modules/autopilot/SchemaScanner.js';
import { DependencyGraphBuilder } from '../../modules/autopilot/DependencyGraphBuilder.js';
import { ComplianceEngine } from '../../modules/autopilot/ComplianceEngine.js';
import { SmartAnonymizer } from '../../modules/autopilot/SmartAnonymizer.js';
import { ExecutionPlanGenerator } from '../../modules/autopilot/ExecutionPlanGenerator.js';
import { RecordIdRemapper } from '../../modules/autopilot/RecordIdRemapper.js';
import { AutopilotGrappeAdapter } from '../../modules/autopilot/AutopilotGrappeAdapter.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/*
 * The panel's Review of an Autopilot plan names the target's validation
 * rules on the objects it writes, as the command's --plan-only does: those
 * that may refuse its inserts, and whether the user the run writes as holds
 * what lifts each. Run for real, a plan of six records said nothing of a rule
 * that refused its three accounts, and its run wrote none.
 */

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ruleId = (n: number): string => `03d00000000${String(n).padStart(4, '0')}AAA`;

/** Four accounts, a hierarchy of three among them, and a contact of each of two. */
function rows(): Record<string, LargeOrgRow[]> {
  return {
    Account: [
      { Id: id('001', 1), Name: 'One', ParentId: null },
      { Id: id('001', 2), Name: 'Two', ParentId: id('001', 1) },
      { Id: id('001', 3), Name: 'Three', ParentId: id('001', 1) },
      { Id: id('001', 4), Name: 'Four' },
    ],
    Contact: [
      { Id: id('003', 1), Name: 'Of One', AccountId: id('001', 1) },
      { Id: id('003', 2), Name: 'Of Two', AccountId: id('001', 2) },
    ],
  };
}

/** The target's rules: one on the accounts its user cannot lift, one on the contacts a change alone meets. */
const RULES = [
  {
    Id: ruleId(1),
    ValidationName: 'Partner_Only',
    NamespacePrefix: null,
    ErrorDisplayField: null,
    ErrorMessage: 'Only partners may be edited.',
    EntityDefinition: { QualifiedApiName: 'Account' },
  },
  {
    Id: ruleId(2),
    ValidationName: 'Locked_Once_Sent',
    NamespacePrefix: null,
    ErrorDisplayField: null,
    ErrorMessage: 'Locked.',
    EntityDefinition: { QualifiedApiName: 'Contact' },
  },
];
const FORMULAS: Record<string, string> = {
  [ruleId(1)]: "AND(RecordType.DeveloperName = 'Partner', NOT($Permission.Account_Bypass))",
  [ruleId(2)]: 'ISCHANGED(Status__c)',
};

const NO_FLOWS: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
};

describe("autopilot:plan-ready, the target's validation rules beside the plan", () => {
  let handler: AutopilotHandler;
  let deps: HandlerDeps;
  let listed: number;
  let refuseList: boolean;
  let mayAssign: boolean;
  const answered = async (records: Array<Record<string, unknown>>) => ({
    records,
    totalSize: records.length,
    done: true as const,
  });

  beforeEach(() => {
    mockGetConn.mockReset();
    listed = 0;
    refuseList = false;
    mayAssign = true;
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn(() => ({ orgType: 'Sandbox', alias: 'TGT' })),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: {} as HandlerDeps['configStore'],
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: {
        productionGuard: new ProductionGuard(),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    handler = new AutopilotHandler(deps);
    handler.setTargetAutomation({ read: vi.fn(async () => NO_FLOWS) });
    handler.setOrchestrator(
      new AutopilotOrchestrator({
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
      }),
    );
    const sourceConn = fitConnection(fitOrg(rows())).conn;
    const target = countingConnection(fitOrg({}));
    const targetConn = {
      ...target.conn,
      version: '66.0',
      query: async (soql: string) =>
        soql.includes('FROM UserSetupEntityAccess')
          ? { records: [], totalSize: 0, done: true as const }
          : soql.includes('FROM Organization')
            ? answered([{ Id: '00D000000000002AAA', IsSandbox: true }])
            : soql.includes('FROM UserPermissionAccess')
              ? answered([{ PermissionsAssignPermissionSets: mayAssign }])
              : target.conn.query(soql),
      tooling: {
        ...target.conn.tooling,
        query: async (soql: string) => {
          if (soql.includes('FROM ValidationRule WHERE Active')) {
            listed++;
            if (refuseList) throw new Error('INSUFFICIENT_ACCESS: no Tooling access');
            return { records: RULES, totalSize: RULES.length, done: true as const };
          }
          return { records: [], totalSize: 0, done: true as const };
        },
      },
      request: vi.fn(async (req: unknown) => {
        const { url, body } = (req ?? {}) as { url?: string; body?: string };
        if (url !== '/tooling/composite') {
          return {
            DataStorageMB: { Max: 200, Remaining: 150 },
            DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
          };
        }
        const asked = (
          JSON.parse(body ?? '{}') as {
            compositeRequest: Array<{ url: string; referenceId: string }>;
          }
        ).compositeRequest;
        return {
          compositeResponse: asked.map(({ url: sub, referenceId }) => {
            const ruleOf = sub.slice(sub.lastIndexOf('/') + 1);
            return {
              referenceId,
              httpStatusCode: 200,
              body: { Id: ruleOf, Metadata: { errorConditionFormula: FORMULAS[ruleOf] } },
            };
          }),
        };
      }),
    };
    mockGetConn.mockImplementation(
      async (orgId: string) => (orgId === 'src' ? sourceConn : targetConn) as never,
    );
  });

  const send = (msgId: string, type: string, body?: Record<string, unknown>) =>
    handler.handle(
      inboundRequest({
        id: msgId,
        type,
        timestamp: Date.now(),
        ...(body ? { payload: body } : {}),
      } as BaseMessage),
    );

  async function planned(framework = 'none'): Promise<void> {
    await send('scan-1', 'autopilot:scan-schema', {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      selectedObjects: ['Account', 'Contact'],
      includeStandardObjects: true,
    });
    await send(`plan-${framework}`, 'autopilot:generate-plan', { complianceFramework: framework });
  }

  /** The rules the plan-ready answering a request carries. */
  function rulesOf(correlationId: string): AutopilotPlanValidationRules | undefined {
    const ready = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .find((m) => m.type === 'autopilot:plan-ready' && m.correlationId === correlationId);
    return ready?.payload.validationRules as AutopilotPlanValidationRules | undefined;
  }

  it('names the rules that may refuse the inserts, and whether the user the run writes as holds what lifts each', async () => {
    await planned();

    expect(rulesOf('plan-none')).toEqual({
      rules: [
        {
          objectApiName: 'Account',
          name: 'Partner_Only',
          message: 'Only partners may be edited.',
          liftedBy: ['Account_Bypass'],
        },
      ],
      onChangeOnly: [{ objectApiName: 'Contact', names: ['Locked_Once_Sent'] }],
    });
  });

  it('says of each what a mute of the run would lift it with, planned with nothing assigned, and nothing when it would be refused', async () => {
    const flow = {
      apiName: 'Welcome',
      label: 'Welcome',
      timing: 'afterSave',
      startsOn: 'create',
      condition: 'read',
      permissions: [{ name: 'Account_Bypass', bypass: true, held: false }],
      messages: [],
    } as unknown as ForgeTargetFlow;
    handler.setTargetAutomation({
      read: vi.fn(async () => ({
        ...NO_FLOWS,
        objects: [{ objectApiName: 'Account', flows: [flow], triggers: [] }],
        bypassGrants: [
          {
            permission: 'Account_Bypass',
            permissionSets: [
              {
                name: 'PS_Bypass',
                label: 'Bypass',
                grants: 1,
                customPermissions: ['Account_Bypass'],
              },
            ],
          },
        ],
        validationRuleBypasses: [
          { objectApiName: 'Account', name: 'Partner_Only', permissions: ['Account_Bypass'] },
        ],
      })),
    });

    await planned();
    expect(rulesOf('plan-none')?.rules[0]).toMatchObject({
      name: 'Partner_Only',
      liftedIfMuted: { permission: 'Account_Bypass', permissionSet: 'PS_Bypass' },
    });

    mayAssign = false;
    vi.mocked(deps.broker.postToWebview).mockClear();
    await planned();
    expect(rulesOf('plan-none')?.rules[0].liftedIfMuted).toBeUndefined();
  });

  it('reads them once for the plans of a scan', async () => {
    await planned();
    await send('plan-gdpr', 'autopilot:generate-plan', { complianceFramework: 'gdpr' });

    expect(rulesOf('plan-gdpr')?.rules.map((rule) => rule.name)).toEqual(['Partner_Only']);
    expect(listed).toBe(1);
  });

  it('says why the target would not list them, and asks again with the next plan', async () => {
    refuseList = true;
    await planned();

    expect(rulesOf('plan-none')).toEqual({
      rules: [],
      unread: 'INSUFFICIENT_ACCESS: no Tooling access',
    });

    refuseList = false;
    await send('plan-gdpr', 'autopilot:generate-plan', { complianceFramework: 'gdpr' });
    expect(rulesOf('plan-gdpr')?.rules).toHaveLength(1);
    expect(listed).toBe(2);
  });
});
