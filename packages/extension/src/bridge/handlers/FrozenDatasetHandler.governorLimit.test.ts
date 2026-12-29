import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  ForgeTargetAutomation,
  FrozenLoadReportInfo,
  FrozenProjectConfig,
} from '@sandforge/shared';

import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  FrozenLoadCancelledError,
  FrozenLoadFailedError,
  buildFrozenManifest,
  type FrozenLoadOptions,
  type FrozenDatasetLoaderDeps,
} from '../../modules/frozendataset/index.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { limitTriggerOrg, type LimitTriggerOrg } from '../../test/limitTriggerOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

/**
 * The loader's load, scripted: what it sends goes through the writers the
 * handler builds for it, over an org whose trigger runs a query per record —
 * a call of more than 50 passes the 100 queries a transaction allows, and the
 * org rolls the whole call back. What the handler hands the loader, and what
 * its report says of it, is what is tested.
 */
const loaderLoad = vi.hoisted(() => vi.fn());
vi.mock('../../modules/frozendataset/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/frozendataset/index.js')>();
  return {
    ...actual,
    FrozenDatasetLoader: vi.fn().mockImplementation(function (deps: FrozenDatasetLoaderDeps) {
      return {
        gateLoad: async () => 'allowed',
        load: (options: FrozenLoadOptions) => loaderLoad(options, deps),
        planLoad: async () => {
          throw new Error('planned past the gate');
        },
      };
    }),
  };
});

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  DATED_ACCOUNT,
  DATED_LINE,
  DATED_ORG,
  TO_AN_ACCOUNT,
  datesKept,
  withDatedAccount,
} from '../../test/datedAccount.js';

const TARGET_ORG = 'org-dev';

/** `count` accounts, each named by its place. */
function accounts(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({ Name: `Acme ${i}` }));
}

/** The report of a load that inserted `inserted` accounts and had `failed` refused. */
function loadReport(inserted: number, failed: number): Record<string, unknown> {
  return {
    status: failed === 0 ? 'completed' : 'completed-with-errors',
    orgId: TARGET_ORG,
    mode: { pilot: false, reload: false },
    startedAt: '2026-11-03T11:00:00.000Z',
    durationMs: 10,
    alignment: {
      objectResults: [],
      excludedObjects: [],
      removals: [],
      adjustments: [],
      recordTypeIssues: [],
    },
    placeholders: [],
    requiredDefaults: [],
    perObject: [
      {
        objectApiName: 'Account',
        fromFiles: inserted + failed,
        inserted,
        reused: 0,
        skippedDuplicates: [],
        failed: Array.from({ length: failed }, (_, i) => ({
          referenceId: `A${i}`,
          error: 'refused',
        })),
      },
    ],
    pass2: { resolved: 0, unresolved: [] },
    personContact: { restored: 0, sent: [], unresolved: [] },
    statuses: { restored: 0, refused: [] },
    purge: { deleted: {}, deactivated: {}, failures: [] },
    mappingPath: '',
    contractPath: path.join(os.tmpdir(), 'no-such-contract.json'),
  };
}

/** What the target runs as records go: nothing. */
async function nothingRuns(
  _orgId: string,
  objects: readonly string[],
): Promise<ForgeTargetAutomation> {
  return {
    objectsRead: [...objects],
    objects: [],
    bypassGrants: [],
    unread: [],
  } as unknown as ForgeTargetAutomation;
}

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

describe('a Frozen load into an org whose trigger passes a Salesforce limit on a call of 200', () => {
  let sasDir: string;
  let deps: HandlerDeps;
  let handler: FrozenDatasetHandler;
  let org: LimitTriggerOrg;
  /** The daily API requests the target has left. */
  let remaining: number;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const report = (): FrozenLoadReportInfo | undefined =>
    posted<BaseMessage & { payload: { report: FrozenLoadReportInfo } }>('frozen:load:response')[0]
      ?.payload.report;
  const errors = () =>
    posted<BaseMessage & { payload: { code: string; message: string } }>('frozen:load:error').map(
      (m) => m.payload,
    );
  const load = (targetOrgId = TARGET_ORG) =>
    handler.handle(buildMsg('frozen:load', { targetOrgId }));

  /** The dataset loaded: one account. */
  function writeDataset(): void {
    const datasetDir = path.join(sasDir, 'dataset');
    fs.mkdirSync(path.join(datasetDir, 'data'), { recursive: true });
    const manifest = buildFrozenManifest({
      version: '1.2.0',
      source: { orgId: '00D000000000002AAA', decisionDate: '2026-09-01' },
      saltFingerprint: 'abcdef012345',
      rulesVersion: '1.0.0',
      volumetry: { budgetMax: 100, measured: {}, measuredAt: '2026-09-01T00:00:00.000Z' },
      nonReidentification: {
        passed: true,
        checks: [],
        author: 'qa',
        checkedAt: '2026-09-01T00:00:00.000Z',
      },
      author: 'qa',
    });
    fs.writeFileSync(path.join(datasetDir, 'manifest.json'), JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(datasetDir, 'data', 'Account.json'),
      JSON.stringify({
        objectApiName: 'Account',
        records: [{ referenceId: 'A1', fields: { Name: 'A1' } }],
      }),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-limits-'));
    writeDataset();
    const config: FrozenProjectConfig = { rootObject: 'Account', axes: [], edgeCases: [], sasDir };
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    store.set('frozen:config', config, 'frozen');
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn().mockReturnValue({ orgType: 'Sandbox', alias: 'DEV' }),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: {
        productionGuard: new ProductionGuard(),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    handler = new FrozenDatasetHandler(deps);
    handler.setTargetAutomation({ read: vi.fn(nothingRuns) });
    org = limitTriggerOrg({ above: 50 });
    remaining = 15_000;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      request: async ({ url }: { url: string }) => {
        if (url !== '/limits') throw new Error(`not answered: ${url}`);
        return {
          DataStorageMB: { Max: 1_000, Remaining: 1_000 },
          DailyApiRequests: { Max: 15_000, Remaining: remaining },
        };
      },
    } as never);
  });

  afterEach(() => {
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  it('writes every record a call of 200 was refused for, a Bulk API job’s included, in smaller calls, and its report says what they cost', async () => {
    loaderLoad.mockImplementation(
      async (options: FrozenLoadOptions, built: FrozenDatasetLoaderDeps) => {
        const outcomes = await built.writer.insert(options.orgId, 'Account', accounts(600));
        return loadReport(
          outcomes.filter((outcome) => outcome.success).length,
          outcomes.filter((outcome) => !outcome.success).length,
        );
      },
    );

    await load();

    expect(errors()).toEqual([]);
    expect(org.jobs).toEqual([600]);
    expect(org.written).toHaveLength(600);
    expect(new Set(org.written.map(({ row }) => row['Name'])).size).toBe(600);
    expect(report()?.perObject[0]).toMatchObject({ inserted: 600, failed: [] });
    expect(report()?.smallerCalls).toEqual([
      {
        objectApiName: 'Account',
        write: 'insert',
        notes: [
          'Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time, 14 calls more.',
        ],
        cost: expect.objectContaining({ from: 200, size: 50, extraCalls: 14 }),
      },
    ]);
  });

  it('sends no more smaller calls than half of what its gate read is left past it, the statuses given back included', async () => {
    loaderLoad.mockImplementation(
      async (options: FrozenLoadOptions, built: FrozenDatasetLoaderDeps) => {
        const outcomes = await built.writer.insert(options.orgId, 'Account', accounts(150));
        await built.restoringWriter?.update(
          options.orgId,
          'Order',
          Array.from({ length: 60 }, (_, i) => ({ Id: `801${i}`, Status: 'Activated' })),
        );
        return loadReport(
          outcomes.filter((outcome) => outcome.success).length,
          outcomes.filter((outcome) => !outcome.success).length,
        );
      },
    );
    // The load's own requests, as its gate prices them: read from a load
    // that writes nothing, then six more left, half of which is three.
    loaderLoad.mockResolvedValueOnce(loadReport(0, 0));
    await load();
    const estimate = Number(report()?.apiRequests?.estimate);
    expect(estimate).toBeGreaterThan(0);
    vi.mocked(deps.broker.postToWebview).mockClear();
    remaining = estimate + 6;

    await load();

    expect(errors()).toEqual([]);
    // The record on its own and the two halves of 75, refused: the three
    // calls spent, nothing left to send them smaller, nor the statuses.
    expect(org.rest).toEqual([150, 1, 75, 74, 60]);
    expect(org.written).toHaveLength(1);
    const said = report()?.smallerCalls ?? [];
    expect(said.map(({ objectApiName, write }) => `${write} ${objectApiName}`)).toEqual([
      'insert Account',
      'update Order',
    ]);
    expect(said.flatMap(({ notes }) => notes)).toEqual(
      expect.arrayContaining([
        '149 not sent in smaller calls: the run had spent the 3 smaller calls it allows itself.',
        '60 not sent in smaller calls: the run had spent the 3 smaller calls it allows itself.',
      ]),
    );
  });

  it.each([
    ['a cancel', (written: never) => new FrozenLoadCancelledError(written), 'LOAD_CANCELLED'],
    [
      'a failure',
      (written: never) => new FrozenLoadFailedError(new Error('the org went away'), written),
      'LOAD_ERROR',
    ],
  ])('says what they cost a load %s stopped, which no report follows', async (_, stop, code) => {
    loaderLoad.mockImplementation(
      async (options: FrozenLoadOptions, built: FrozenDatasetLoaderDeps) => {
        await built.writer.insert(options.orgId, 'Account', accounts(150));
        throw stop({
          perObject: loadReport(150, 0).perObject,
          placeholders: [],
          purge: { deleted: {}, deactivated: {}, failures: [] },
        } as never);
      },
    );

    await load();

    expect(errors()).toEqual([
      expect.objectContaining({
        code,
        smallerCalls: [
          {
            objectApiName: 'Account',
            write: 'insert',
            // Halved until the org took it: 75, then 38.
            notes: [
              'Ledger_Trigger hit Too many SOQL queries on a call of 150: sent 38 at a time, 6 calls more.',
            ],
            cost: expect.objectContaining({ from: 150, size: 38, extraCalls: 6 }),
          },
        ],
      }),
    ]);
  });

  it('says nothing of smaller calls when no limit refused a call', async () => {
    loaderLoad.mockImplementation(
      async (options: FrozenLoadOptions, built: FrozenDatasetLoaderDeps) => {
        const outcomes = await built.writer.insert(options.orgId, 'Account', accounts(50));
        return loadReport(outcomes.length, 0);
      },
    );

    await load();

    expect(errors()).toEqual([]);
    expect(org.rest).toEqual([50]);
    expect(report()).not.toHaveProperty('smallerCalls');
  });

  it('keeps the date its contacts give an account another run made, for the removal of that run', async () => {
    const connection = await getJsforceConnection(TARGET_ORG, deps.orgRegistry, deps.orgManager);
    vi.mocked(getJsforceConnection).mockResolvedValue(
      withDatedAccount({
        ...connection,
        describe: async () => ({ fields: [TO_AN_ACCOUNT] }),
      } as object) as never,
    );
    loaderLoad.mockImplementation(
      async (options: FrozenLoadOptions, built: FrozenDatasetLoaderDeps) => {
        const rows = [{ LastName: 'Doe', AccountId: DATED_ACCOUNT }];
        await built.writer.insert(options.orgId, 'Contact', rows);
        return loadReport(1, 0);
      },
    );

    await load(DATED_ORG);

    expect(errors()).toEqual([]);
    expect(datesKept()).toEqual([DATED_LINE]);
  });
});
