import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutopilotPlanReady, BaseMessage } from '@sandforge/shared';
import { AutopilotHandler } from './AutopilotHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import type { LargeOrgField, LargeOrgRow } from '../../test/largeOrg.js';
import { fitConnection, fitOrg, lookupField } from '../../test/fitOrg.js';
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
 * The panel's Review of an Autopilot plan names the fields the target
 * requires that its run does not write, and the records that stay out for
 * them, as the command's --dry-run does.
 */

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** Two accounts, a contact of the first and one of none. */
const ROWS: Record<string, LargeOrgRow[]> = {
  Account: [
    { Id: id('001', 1), Name: 'One' },
    { Id: id('001', 2), Name: 'Two' },
  ],
  Contact: [
    { Id: id('003', 1), Name: 'Of One', AccountId: id('001', 1) },
    { Id: id('003', 2), Name: 'Alone' },
  ],
};

const REQUIRED: LargeOrgField = {
  name: 'Target_Only__c',
  label: 'Target only',
  type: 'string',
  referenceTo: [],
  relationshipName: null,
  nillable: false,
  createable: true,
  updateable: true,
  unique: false,
  externalId: false,
  cascadeDelete: false,
  defaultValue: null,
};

describe('autopilot:plan-ready, the fields only the target requires beside the plan', () => {
  let handler: AutopilotHandler;
  let deps: HandlerDeps;
  let described: string[];
  let refuseDescribe: boolean;
  let required: LargeOrgField;

  beforeEach(() => {
    mockGetConn.mockReset();
    described = [];
    refuseDescribe = false;
    required = { ...REQUIRED };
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
    const source = fitConnection(fitOrg(ROWS)).conn;
    const inTarget = fitOrg({});
    const target = fitConnection(inTarget).conn;
    const targetConn = {
      ...target,
      describe: async (name: string) => {
        described.push(name);
        if (refuseDescribe) throw new Error('INSUFFICIENT_ACCESS');
        const answer = await target.describe(name);
        return name === 'Account'
          ? {
              ...answer,
              fields: [...answer.fields.filter((f) => f.name !== required.name), required],
            }
          : answer;
      },
    };
    mockGetConn.mockImplementation(
      async (orgId: string) => (orgId === 'src' ? source : targetConn) as never,
    );
  });

  const send = (msgId: string, type: string, body: Record<string, unknown>) =>
    handler.handle(
      inboundRequest({ id: msgId, type, timestamp: Date.now(), payload: body } as BaseMessage),
    );
  const scan = () =>
    send('scan-1', 'autopilot:scan-schema', {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      selectedObjects: ['Account', 'Contact'],
      includeStandardObjects: true,
    });
  const plan = (framework: string) =>
    send(`plan-${framework}`, 'autopilot:generate-plan', { complianceFramework: framework });

  /** What the plan-ready answering a request carries. */
  function readyOf(correlationId: string): AutopilotPlanReady['payload'] | undefined {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as AutopilotPlanReady)
      .find((m) => m.type === 'autopilot:plan-ready' && m.correlationId === correlationId)?.payload;
  }

  it('names them with the records left out, those under them included, and counts the requests it took', async () => {
    await scan();
    await plan('none');

    const ready = readyOf('plan-none');
    expect(ready?.requiredInTarget).toEqual({
      fields: [
        {
          objectApiName: 'Account',
          field: 'Target_Only__c',
          type: 'string',
          reason: 'notInSource',
          records: 2,
        },
      ],
      heldBack: [
        { objectApiName: 'Account', records: 2 },
        { objectApiName: 'Contact', records: 1, under: ['Account'] },
      ],
    });

    const alike = ready?.writeGate?.source?.readBefore?.scan ?? 0;
    required = { ...REQUIRED, nillable: true };
    await scan();
    await plan('none');
    const [, last] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as AutopilotPlanReady)
      .filter((m) => m.type === 'autopilot:plan-ready');
    // Optional, it holds nothing back, and nothing more is read of the source.
    expect(last.payload).not.toHaveProperty('requiredInTarget');
    expect(last.payload.writeGate?.source?.readBefore?.scan).toBe(alike - 1);
  });

  it('names the picklist values its list does not take, and the first of the list written for one it requires', async () => {
    // A list the target restricts and requires, which lacks one of the source's values.
    required = {
      ...REQUIRED,
      name: 'Name',
      type: 'picklist',
      ...{ restrictedPicklist: true, picklistValues: [{ value: 'Two', active: true }] },
    };
    await scan();
    await plan('none');

    const ready = readyOf('plan-none');
    expect(ready?.picklistValues).toEqual({
      changes: [
        {
          objectApiName: 'Account',
          field: 'Name',
          reason: 'not-in-target',
          values: ['One'],
          rows: 1,
          replacedBy: 'Two',
          replacement: 'first',
        },
      ],
    });
    expect(ready).not.toHaveProperty('requiredInTarget');
  });

  it('refuses the records that need a value of a list that holds none there', async () => {
    required = {
      ...REQUIRED,
      name: 'Name',
      type: 'picklist',
      ...{ restrictedPicklist: true, picklistValues: [] },
    };
    await scan();
    await plan('none');

    expect(readyOf('plan-none')?.requiredInTarget).toMatchObject({
      fields: [{ field: 'Name', reason: 'valueNotInTarget', records: 2 }],
      heldBack: [
        { objectApiName: 'Account', records: 2 },
        { objectApiName: 'Contact', records: 1, under: ['Account'] },
      ],
    });
  });

  it('lists the contacts before the accounts when the target alone requires their contact', async () => {
    const waves = (msg: string) => readyOf(msg)?.plan.waves.map((wave) => wave.objects);
    await scan();
    await plan('none');
    expect(waves('plan-none')).toEqual([['Account', 'Contact']]);

    required = lookupField('Primary_Contact__c', ['Contact'], true);
    await scan();
    await plan('gdpr');
    expect(waves('plan-gdpr')).toEqual([['Contact', 'Account']]);
    expect(
      readyOf('plan-gdpr')?.plan.cycleResolutions.find((cycle) => cycle.objects.length === 2),
    ).toMatchObject({
      objects: ['Contact', 'Account'],
      description:
        'Insert Contact without Account lookup, insert Account with Contact lookup, update Contact',
    });
  });

  it('describes the target once for the plans of a scan', async () => {
    await scan();
    described = [];
    await plan('none');
    await plan('gdpr');

    expect(described.sort()).toEqual(['Account', 'Contact']);
    expect(readyOf('plan-gdpr')?.requiredInTarget?.fields).toHaveLength(1);
  });

  it('says the objects the target would not describe, and asks again with the next plan', async () => {
    await scan();
    refuseDescribe = true;
    await plan('none');

    expect(readyOf('plan-none')?.requiredInTarget).toEqual({
      fields: [],
      heldBack: [],
      notRead: [
        { objectApiName: 'Account', why: 'INSUFFICIENT_ACCESS' },
        { objectApiName: 'Contact', why: 'INSUFFICIENT_ACCESS' },
      ],
    });

    refuseDescribe = false;
    await plan('gdpr');
    expect(readyOf('plan-gdpr')?.requiredInTarget?.fields).toHaveLength(1);
  });
});
