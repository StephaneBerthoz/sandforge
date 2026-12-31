import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: async () => NOTHING_RUNS }),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import type {
  AutopilotGraph,
  AutopilotPlanWriteGate,
  BaseMessage,
  ExecutionPlan,
  ForgeTargetAutomation,
} from '@sandforge/shared';
import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { AutopilotHandler } from '../src/bridge/handlers/AutopilotHandler.js';
import type { HandlerDeps } from '../src/bridge/handlers/HandlerTypes.js';
import { AutopilotGrappeAdapter } from '../src/modules/autopilot/AutopilotGrappeAdapter.js';
import { AutopilotOrchestrator } from '../src/modules/autopilot/AutopilotOrchestrator.js';
import { ComplianceEngine } from '../src/modules/autopilot/ComplianceEngine.js';
import { DependencyGraphBuilder } from '../src/modules/autopilot/DependencyGraphBuilder.js';
import { ExecutionPlanGenerator } from '../src/modules/autopilot/ExecutionPlanGenerator.js';
import { RecordIdRemapper } from '../src/modules/autopilot/RecordIdRemapper.js';
import { SchemaScanner } from '../src/modules/autopilot/SchemaScanner.js';
import { SmartAnonymizer } from '../src/modules/autopilot/SmartAnonymizer.js';
import { countingConnection, describeOf, type LargeOrgRow } from '../src/test/largeOrg';
import { fitConnection, fitOrg } from '../src/test/fitOrg';
import { inboundRequest } from '../src/test/mockFactories';
import { fakeId } from '../src/test/workedInTarget';

/*
 * One plan, asked of the command line and of the panel: the calls and the
 * duration each says of it are the same figures.
 */

const NOTHING_RUNS: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
};

/** Accounts with a parent among them, and a contact of the first two. */
const rows = (): Record<string, LargeOrgRow[]> => ({
  Account: [
    { Id: fakeId('001', 1), Name: 'One', ParentId: null },
    {
      Id: fakeId('001', 2),
      Name: 'Two',
      ParentId: fakeId('001', 1),
      Primary_Contact__c: fakeId('003', 1),
    },
    { Id: fakeId('001', 3), Name: 'Three', ParentId: fakeId('001', 1) },
  ],
  Contact: [
    { Id: fakeId('003', 1), Name: 'Of One', AccountId: fakeId('001', 1) },
    { Id: fakeId('003', 2), Name: 'Of Two', AccountId: fakeId('001', 2) },
  ],
});

/** The source holding {@link rows}, and an empty sandbox of the same objects. */
function orgs() {
  const org = fitOrg(rows());
  const limits = async () => ({
    DataStorageMB: { Max: 200, Remaining: 150 },
    DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
  });
  const target = countingConnection(fitOrg({}));
  return {
    source: { ...fitConnection(org).conn, request: limits },
    target: {
      ...target.conn,
      request: limits,
      query: async (soql: string) =>
        soql.includes('FROM Organization')
          ? { records: [{ Id: fakeId('00D', 1), IsSandbox: true }], totalSize: 1, done: true }
          : target.conn.query(soql),
      sobject: (name: string) => ({ describe: async () => describeOf(org, name) }),
    },
  };
}

/** What a surface says of the plan. */
interface Said {
  plan: ExecutionPlan;
  graph: AutopilotGraph;
}

/** `sandforge autopilot --dry-run --json`. */
async function fromTheCommandLine() {
  const { source, target } = orgs();
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    ({ alias }) => (alias === 'SRC' ? source : target) as never,
  );
  const out: string[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out.push(String(chunk));
    return true;
  });
  await main([
    ...['node', 'sandforge-autopilot.ts', '--source', 'SRC', '--target', 'TGT'],
    ...['--object', 'Account', '--object', 'Contact', '--dry-run', '--json'],
  ]);
  stdout.mockRestore();
  return JSON.parse(out.join('')) as Said & {
    writeGate: { apiRequests: { estimate: number }; sourceApiRequests: { estimate: number } };
  };
}

/** The plan of the Autopilot page, as Review shows it. */
async function fromThePanel() {
  const { source, target } = orgs();
  vi.mocked(getJsforceConnection).mockImplementation(
    async (orgId: string) => (orgId === 'src' ? source : target) as never,
  );
  const postToWebview = vi.fn<(message: BaseMessage & { payload?: unknown }) => void>();
  let n = 0;
  const handler = new AutopilotHandler({
    log: vi.fn(),
    broker: { postToWebview },
    orgManager: { getOrg: () => ({ orgType: 'Sandbox', alias: 'TGT' }) },
    configStore: { get: () => undefined, list: () => [] },
    nextId: () => String(++n),
  } as unknown as HandlerDeps);
  handler.setTargetAutomation({ read: async () => NOTHING_RUNS });
  handler.setOrchestrator(
    new AutopilotOrchestrator({
      schemaScanner: new SchemaScanner(),
      graphBuilder: new DependencyGraphBuilder(),
      complianceEngine: new ComplianceEngine(),
      anonymizer: new SmartAnonymizer(),
      planGenerator: new ExecutionPlanGenerator(),
      remapper: new RecordIdRemapper(),
      createExecutor: () => {
        throw new Error('nothing runs here');
      },
      grappeAdapter: new AutopilotGrappeAdapter(),
    }),
  );
  const send = (id: string, type: string, payload: Record<string, unknown>) =>
    handler.handle(inboundRequest({ id, type, timestamp: 0, payload } as BaseMessage));
  await send('scan', 'autopilot:scan-schema', {
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    selectedObjects: ['Account', 'Contact'],
    includeStandardObjects: true,
  });
  await send('plan', 'autopilot:generate-plan', { complianceFramework: 'none' });
  const ready = postToWebview.mock.calls.find(([{ type }]) => type === 'autopilot:plan-ready');
  return ready?.[0].payload as Said & { writeGate: AutopilotPlanWriteGate };
}

describe('the calls a plan is expected to make', () => {
  beforeEach(() => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('are the same in the JSON of a dry run and on the page, each what its gate weighs of the two orgs', async () => {
    const json = await fromTheCommandLine();
    const page = await fromThePanel();

    const { apiRequests, sourceApiRequests } = json.writeGate;
    expect(json.plan.estimatedApiCalls).toBe(apiRequests.estimate + sourceApiRequests.estimate);
    expect(page.writeGate.apiRequests?.estimate).toBe(apiRequests.estimate);
    expect(page.writeGate.source?.estimate).toBe(sourceApiRequests.estimate);
    expect(page.plan.estimatedApiCalls).toBe(json.plan.estimatedApiCalls);
  });

  it('leave the calls of its batches, and the duration they take, as the plan counts them', async () => {
    const [json, page] = [await fromTheCommandLine(), await fromThePanel()];

    for (const { graph, plan } of [json, page]) {
      const batches = graph.nodes.map((node) => node.estimatedApiCalls);
      expect(graph.stats.totalEstimatedApiCalls).toBe(batches.reduce((sum, n) => sum + n, 0));
      expect(plan.estimatedDurationSec).toBe(json.plan.estimatedDurationSec);
    }
    expect(page.graph.stats).toEqual(json.graph.stats);
  });
});
