import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApiName,
  AutopilotOneLineTexts,
  AutopilotPlanWriteGate,
  BaseMessage,
  ExecutionPlan,
} from '@sandforge/shared';
import { AutopilotHandler } from './AutopilotHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import type { ExtensionHandlers } from '../ExtensionHandlers.js';
import { initAutopilotComposition } from '../../composition/autopilotComposition.js';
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
describe('what a plan says of the texts and the checkboxes its run anonymizes, or copies', () => {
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
      // Two for the names, and at most eleven for whom the records point at: a
      // page of each object's lookups, the relations of the accounts and the
      // cases, and the contacts and the owners they lead to, but those of an
      // account, whose names come with them; one for the companies of the
      // accounts each object points at past the first it copies, and one for
      // the records a case may be on.
      requests: 17,
    });
    expect(writeGate?.source?.estimate).toBe((standard.writeGate?.source?.estimate ?? 0) + 17);
  });

  it('says nothing of them under another framework', async () => {
    const encryptedFieldsLeftOut = [{ objectApiName: 'Contact', fields: ['Locker__c'] }];
    const handed = executor({ encryptedFieldsLeftOut });

    const { oneLineTexts } = await planned('gdpr');
    await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });

    expect(oneLineTexts).toBeUndefined();
    expect(handed).toHaveLength(1);
    expect(handed[0]).not.toHaveProperty('describeSource');
    expect(posted('autopilot:completed')[0]).not.toHaveProperty('namesInTexts');
    // What it left out of the records, read masked, is said under any framework.
    expect(handed[0]?.sourceDescribes?.has('Contact' as ApiName)).toBe(true);
    expect(posted('autopilot:completed')[0]).toMatchObject({ encryptedFieldsLeftOut });
  });

  it('hands the run the describes its scan read, and says in its results what it read them for', async () => {
    const shortTexts = [{ objectApiName: 'Case', fields: ['Subject'] }];
    const namesInTexts = {
      people: 40,
      companies: 20,
      requests: 2,
      unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
    };
    const heldInKeys = { Case: { Ticket_Key__c: 2 } };
    const textsCut = { Case: { Subject: 4 } };
    const encryptedFieldsLeftOut = [{ objectApiName: 'Contact', fields: ['Locker__c'] }];
    const handed = executor({
      shortTexts,
      heldInKeys,
      textsCut,
      namesInTexts,
      encryptedFieldsLeftOut,
    });

    await planned('every_personal_field');
    await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });

    expect([...(handed[0]?.sourceDescribes?.keys() ?? [])].sort()).toEqual([
      'Account',
      'Case',
      'Contact',
    ]);
    expect(posted('autopilot:completed')[0]).toMatchObject({
      shortTexts,
      heldInKeys,
      textsCut,
      namesInTexts,
      encryptedFieldsLeftOut,
    });
    // And the fields of whom they point at, of an object the plan leaves out.
    const lead = await handed[0]?.describeSource?.('Lead');
    expect(lead?.map(({ name }) => name)).toEqual(expect.arrayContaining(['LastName']));
  });

  describe('into a target that lacks a field of the source, and holds another unique', () => {
    /** The objects the target was asked to describe, in order. */
    let described: string[];
    /** Whether the target refuses to describe the cases. */
    let refuses: boolean;

    beforeEach(async () => {
      described = [];
      refuses = false;
      const text = (org: ReturnType<typeof largeOrg>, name: string) => {
        const fields = org.objects.get('Case')!.fields;
        const subject = fields.find((each) => each.name === 'Subject')!;
        fields.push({ ...subject, name, label: name });
      };
      const source = largeOrg({ customObjects: 0 });
      text(source, 'Order_Number__c');
      text(source, 'Short_Note__c');
      const target = largeOrg({ customObjects: 0 });
      text(target, 'Order_Number__c');
      target.objects.get('Case')!.fields.find((each) => each.name === 'Subject')!.unique = true;
      let created = 0;
      mockGetConn.mockImplementation(async (orgId: string) => {
        const { conn } = countingConnection(orgId === 'src' ? source : target);
        return {
          ...conn,
          describe: async (name: string) => {
            if (orgId === 'tgt') described.push(name);
            if (orgId === 'tgt' && name === 'Case' && refuses) throw new Error('no describe');
            return conn.describe(name);
          },
          request: async () => ({
            DataStorageMB: { Max: 200, Remaining: 150 },
            DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
          }),
          sobject: (name: string) => ({
            ...conn.sobject(name),
            create: async (records: unknown[]) =>
              records.map(() => ({ id: `${name}-${++created}`, success: true, errors: [] })),
            update: async (records: Array<{ Id: string }>) =>
              records.map(({ Id }) => ({ id: Id, success: true, errors: [] })),
          }),
        } as never;
      });
      // The run itself, as the extension wires it.
      await initAutopilotComposition({
        handlers: {
          setAutopilotOrchestrator: (wired: AutopilotOrchestrator) =>
            handler.setOrchestrator(wired),
        } as unknown as ExtensionHandlers,
        log: vi.fn(),
      });
    });

    it('lists the texts its run reads, and no other, the target described once for the plans of a scan', async () => {
      const { oneLineTexts } = await planned('every_personal_field');

      expect(oneLineTexts?.shortTexts).toEqual([
        { objectApiName: 'Case', fields: ['Order_Number__c'] },
      ]);
      // The other objects hold no text the run could read: their describe is not asked for.
      expect([...described].sort()).toEqual(['Account', 'Case', 'Contact']);
      await send('plan-2', 'autopilot:generate-plan', {
        complianceFramework: 'every_personal_field',
      });
      expect([...described].sort()).toEqual(['Account', 'Case', 'Contact']);

      await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });
      const [completed] = posted<{ shortTexts?: unknown }>('autopilot:completed');
      expect(completed?.shortTexts).toEqual(oneLineTexts?.shortTexts);
    });

    it("lists the source's where the target refuses its describe, and asks again for the next plan", async () => {
      refuses = true;
      const refused = await planned('every_personal_field');
      refuses = false;
      await send('plan-2', 'autopilot:generate-plan', {
        complianceFramework: 'every_personal_field',
      });

      expect(refused.oneLineTexts?.shortTexts).toEqual([
        { objectApiName: 'Case', fields: ['Order_Number__c', 'Short_Note__c', 'Subject'] },
      ]);
      expect(
        posted<{ oneLineTexts?: AutopilotOneLineTexts }>('autopilot:plan-ready').at(-1)
          ?.oneLineTexts?.shortTexts,
      ).toEqual([{ objectApiName: 'Case', fields: ['Order_Number__c'] }]);
    });
  });

  it('names the checkboxes that say something of a person in the plan of a framework that copies them', async () => {
    const org = largeOrg({ customObjects: 0 });
    const fields = org.objects.get('Contact')!.fields;
    const like = fields.find((field) => field.name === 'LastName')!;
    fields.push({ ...like, name: 'Disability__c', label: 'Disability', type: 'boolean' });
    mockGetConn.mockImplementation(async () => {
      const { conn } = countingConnection(org);
      return { ...conn, request: async () => ({}) } as never;
    });

    const gdpr = await planned('gdpr');
    const everything = await planned('every_personal_field');

    expect(gdpr.plan.anonymizationSummary.copiedCheckboxes).toEqual([
      { objectApiName: 'Contact', fieldApiName: 'Disability__c' },
    ]);
    expect(everything.plan.anonymizationSummary).not.toHaveProperty('copiedCheckboxes');
    expect(everything.plan.anonymizationSummary.methodBreakdown.nullify).toBe(
      gdpr.plan.anonymizationSummary.methodBreakdown.nullify + 1,
    );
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
