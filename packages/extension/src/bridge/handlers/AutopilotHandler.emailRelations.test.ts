import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutopilotPlanReady, BaseMessage } from '@sandforge/shared';
import { AutopilotHandler } from './AutopilotHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { EMAIL_ORG_ROWS, emailOrg } from '../../test/emailOrg.js';
import { fitConnection } from '../../test/fitOrg.js';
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

const RELATION = 'EmailMessageRelation';

/*
 * The panel's Review of a plan of emails counted, among the records to write,
 * the relations of an address each email goes in without: the run writes
 * none, as the command's --dry-run says. Two of the five are by address
 * alone, which Salesforce writes itself.
 */
describe('autopilot:plan-ready, the email relations its run leaves out for want of an address', () => {
  let handler: AutopilotHandler;
  let orchestrator: AutopilotOrchestrator;
  let deps: HandlerDeps;
  let guard: ProductionGuard;
  let source: ReturnType<typeof fitConnection>;
  let refused: RegExp | undefined;
  /** The source as it describes itself, before a test changes it. */
  let inSource: Pick<ReturnType<typeof fitConnection>['conn'], 'describe'>;

  beforeEach(() => {
    let n = 0;
    refused = undefined;
    guard = new ProductionGuard();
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
      infraServices: { productionGuard: guard } as unknown as HandlerDeps['infraServices'],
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
    const limits = async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    });
    source = fitConnection(emailOrg(EMAIL_ORG_ROWS));
    const { describe: describeSource } = source.conn;
    inSource = { describe: (name) => describeSource(name) };
    const answered = source.conn.query;
    source.conn.query = async (soql: string) => {
      if (refused?.test(soql)) throw new Error('QUERY_TIMEOUT');
      return answered(soql);
    };
    const target = fitConnection(emailOrg({}, ['ToAddress'])).conn;
    const answeredByTarget = target.query;
    // It holds none of the source's users.
    target.query = async (soql: string) =>
      soql.includes('FROM User')
        ? { records: [], totalSize: 0, done: true }
        : answeredByTarget(soql);
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId: string) =>
        (orgId === 'src'
          ? { ...source.conn, request: limits }
          : { ...target, request: limits }) as never,
    );
  });

  const send = (id: string, type: string, payload: Record<string, unknown>) =>
    handler.handle(inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage));
  /** What the target runs on the plan's objects, as read before a fit or a run: nothing. */
  const targetRunsNothing = (): void => {
    handler.setTargetAutomation({
      read: async (_org: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 4,
      }),
    });
  };
  const scan = () =>
    send('scan-1', 'autopilot:scan-schema', {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      selectedObjects: ['Contact', 'EmailMessage', RELATION],
      includeStandardObjects: true,
    });
  const plan = (framework: string) =>
    send(`plan-${framework}`, 'autopilot:generate-plan', { complianceFramework: framework });

  const readyOf = (correlationId: string): AutopilotPlanReady['payload'] | undefined =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as AutopilotPlanReady)
      .find((m) => m.type === 'autopilot:plan-ready' && m.correlationId === correlationId)?.payload;

  const countsAsked = () => source.calls.queries.filter((soql) => /RelationType IN/.test(soql));

  it('counts them apart, off the plan, its graph and what it comes to against the target', async () => {
    await scan();
    await plan('none');

    const ready = readyOf('plan-none');
    expect(ready?.emailRelationsWithoutAddress).toBe(2);
    expect(ready?.leftToThePlatform).toEqual([{ objectApiName: RELATION, rows: 2 }]);
    expect(ready?.plan.totalRecords).toBe(4);
    expect(ready?.graph.stats.totalRecords).toBe(4);
    expect(
      ready?.graph.nodes.find(({ objectApiName }) => objectApiName === RELATION)?.recordCount,
    ).toBe(1);
    expect(ready?.writeGate?.records).toBe(4);
    // A read of each of the three objects, the relations left out among them.
    expect(ready?.writeGate?.source?.estimate).toBe(3);
  });

  it('counts apart those tied to a user the target does not hold, in the plan and before its run', async () => {
    const answered = source.conn.query;
    source.conn.describe = async (name: string) => {
      const described = await inSource.describe(name);
      return {
        ...described,
        fields: described.fields.map((field) =>
          field.name === 'RelationId' ? { ...field, referenceTo: ['Contact', 'User'] } : field,
        ),
      };
    };
    // One of the three that name somebody names a user of the source.
    source.conn.query = async (soql: string) => {
      const answer = await answered(soql);
      const records = answer.records.map((row) =>
        row['Id'] === '0CZ000000000003AAA' && 'RelationId' in row
          ? { ...row, RelationId: '005000000000001AAA' }
          : row,
      );
      return { ...answer, records };
    };
    await scan();
    await plan('none');

    const ready = readyOf('plan-none');
    expect(ready).toMatchObject({
      emailRelationsWithoutAddress: 2,
      emailRelationsUntied: 1,
      plan: { totalRecords: 3 },
      graph: { stats: { totalRecords: 3 } },
      writeGate: { records: 3 },
    });

    const checked = vi.spyOn(guard, 'check');
    await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });
    expect(checked.mock.calls[0]?.[0]).toMatchObject({ recordCount: 3 });
  });

  it('asks before its run about the records it writes, and counts the relations once for a plan', async () => {
    await scan();
    await plan('none');
    const checked = vi.spyOn(guard, 'check');

    await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });

    expect(checked.mock.calls[0]?.[0]).toMatchObject({ recordCount: 4 });
    expect(countsAsked()).toHaveLength(1);

    // Another framework may empty another list: counted again.
    await plan('gdpr');
    expect(readyOf('plan-gdpr')?.emailRelationsWithoutAddress).toBe(2);
    expect(countsAsked()).toHaveLength(2);
  });

  it('counts out of the records of the plan a run that ends short, and what a skipped object leaves', async () => {
    targetRunsNothing();
    await scan();
    await plan('none');
    const executePlan = vi.spyOn(orchestrator, 'executePlan').mockResolvedValue({
      totalSuccess: 3,
      totalFailure: 0,
      totalSkipped: 3,
      elapsedMs: 1,
      completedObjects: ['Contact', 'EmailMessage'],
      failedObjects: [],
      skippedObjects: [RELATION],
    });

    await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });

    expect(executePlan.mock.calls[0]?.[7]).toMatchObject({
      leftOutOfThePlan: { count: 2, lists: ['ToAddress'], ofThePlatform: [{ count: 2 }] },
    });
    const settled = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as unknown as BaseMessage & { payload: Record<string, unknown> })
      .filter(({ payload }) => payload?.['objectName'] === RELATION && 'notSent' in payload);
    expect(settled.map(({ payload }) => payload['notSent'])).toEqual([1]);
  });

  it('counts, of a fitted plan, those of the rows its fit read, asking no second time', async () => {
    targetRunsNothing();
    await scan();
    await plan('none');

    await send('fit-1', 'autopilot:fit-plan', { mode: { caps: { [RELATION]: 4 } } });

    const ready = readyOf('fit-1');
    // Of the four it keeps, two of an address left out and one by address alone.
    expect(ready?.emailRelationsWithoutAddress).toBe(2);
    expect(ready?.leftToThePlatform).toEqual([{ objectApiName: RELATION, rows: 1 }]);
    expect(ready?.plan.totalRecords).toBe(4);
    expect(ready?.writeGate?.records).toBe(4);
    expect(countsAsked()).toHaveLength(1);
  });

  it('leaves them among the records where the source refuses the count, and asks again with the next', async () => {
    await scan();
    refused = /RelationType IN/;
    await plan('none');

    expect(readyOf('plan-none')?.plan.totalRecords).toBe(6);
    expect(readyOf('plan-none')).not.toHaveProperty('emailRelationsWithoutAddress');
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('QUERY_TIMEOUT'));

    refused = undefined;
    const checked = vi.spyOn(guard, 'check');
    await send('exec-1', 'autopilot:execute', { grappeThreshold: 0 });
    expect(checked.mock.calls[0]?.[0]).toMatchObject({ recordCount: 4 });
  });
});
