import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  ForgeTargetAutomation,
  FrozenProjectConfig,
  FrozenRemovalResult,
} from '@sandforge/shared';

import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  buildFrozenManifest,
  SasReferenceIdMappingStore,
  type FrozenLoadOptions,
  type FrozenDatasetLoaderDeps,
} from '../../modules/frozendataset/index.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { tiedTargetOrg, type TiedTargetOrg } from '../../test/tiedTargetOrg.js';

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
 * The loader's load, scripted as the loader runs a reload: the sweep's first
 * part, the purge of what the loads before it created, the sweep's last
 * part, then the mapping kept with the loads whose sweep left what it was to
 * take. The handler's sweeps, the store and the removal are the real ones.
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
      };
    }),
  };
});

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const TARGET_ORG = 'org-dev';
const ORGANIZATION = id('00D', 9);
const USER = id('005', 1);
const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);
/** The task the target's flow opened on the contact five minutes after it: made late. */
const TASK = id('00T', 1);

/** The load killed: begun at ten, its account and contact written, between two calls. */
const KILLED_STARTED = '2026-10-01T10:00:00.000Z';
const KILLED_LAST = '2026-10-01T10:04:51.000Z';
const KILLED_DATED = '2026-10-01T10:04:50.000+0000';
const LATE = '2026-10-01T10:10:00.000+0000';
/** A process that is not running: the window whose load was killed. */
const GONE = 2_147_483_646;

/** The reload, the next day. */
const NEW_ACCOUNT = id('001', 2);
const NEW_CONTACT = id('003', 2);
const RELOAD_FIRST = '2026-10-02T09:00:00.000Z';
const RELOAD_LAST = '2026-10-02T09:05:00.000Z';
const RELOADED_AT = '2026-10-02T09:04:50.000+0000';

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

/** What the target runs: nothing that fires as anything is deleted. */
async function nothingFires(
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

/**
 * A load killed in the sas, then a reload of the dataset asked to sweep:
 * the reload kept the load killed for the task its sweep left, which came
 * late. Every removal with a sweep after it swept that load with its own,
 * refused it for a window nothing dated any more ("The target did not date
 * this run's writes"), and ended partial, exit 3, whatever it took.
 */
describe('a load killed, kept by a reload for what its sweep left', () => {
  let sasDir: string;
  let deps: HandlerDeps;
  let handler: FrozenDatasetHandler;
  let tied: TiedTargetOrg;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const errors = (type: string) =>
    posted<BaseMessage & { payload: { code: string; message: string } }>(type);
  const answer = (): FrozenRemovalResult | undefined =>
    posted<BaseMessage & { payload: { result: FrozenRemovalResult } }>('frozen:remove:response')[0]
      ?.payload.result;
  const recordedLoads = () =>
    new SasReferenceIdMappingStore(sasDir, {
      orgId: TARGET_ORG,
      organizationId: ORGANIZATION,
    }).recordedLoads();

  /** The target once the load was killed: its account, its contact, and the task made late. */
  function targetOrg(): TiedTargetOrg {
    const org = tiedTargetOrg(USER);
    org.shape('Organization', { fields: ['Id'] });
    org.add('Organization', { Id: ORGANIZATION });
    org.shape('Account', {
      children: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    org.shape('Contact', {
      references: { AccountId: ['Account'] },
      children: [{ childSObject: 'Task', field: 'WhoId' }],
    });
    org.shape('Task', { references: { WhoId: ['Contact'] } });
    const made = (recordId: string, name: string, at: string, more = {}) => ({
      Id: recordId,
      Name: name,
      CreatedById: USER,
      CreatedDate: at,
      LastModifiedDate: at,
      LastModifiedById: USER,
      SystemModstamp: at,
      ...more,
    });
    org.add('Account', made(ACCOUNT, 'Loaded account', KILLED_DATED));
    org.add('Contact', made(CONTACT, 'Loaded contact', KILLED_DATED, { AccountId: ACCOUNT }));
    org.add('Task', made(TASK, 'Follow up', LATE, { WhoId: CONTACT }));
    return org;
  }

  /** The dataset loaded again: an account and a contact. */
  function writeDataset(): void {
    const datasetDir = path.join(sasDir, 'dataset');
    fs.mkdirSync(path.join(datasetDir, 'data'), { recursive: true });
    const manifest = buildFrozenManifest({
      version: '1.2.0',
      source: { orgId: id('00D', 2), decisionDate: '2026-09-01' },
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
    const data = (objectApiName: string, ids: string[]) =>
      JSON.stringify({
        objectApiName,
        records: ids.map((referenceId) => ({ referenceId, fields: { Name: referenceId } })),
      });
    fs.writeFileSync(path.join(datasetDir, 'data', 'Account.json'), data('Account', ['A1']));
    fs.writeFileSync(path.join(datasetDir, 'data', 'Contact.json'), data('Contact', ['C1']));
  }

  /** The journal of the load killed between two calls, its account and contact written. */
  function killedJournal(): void {
    const lines = [
      { journal: { startedAt: KILLED_STARTED, pid: GONE, runUserId: USER } },
      { at: '2026-10-01T10:04:49.000Z', object: 'Account', sending: 1 },
      { at: '2026-10-01T10:04:50.000Z', object: 'Account', created: [['Account-000001', ACCOUNT]] },
      { at: '2026-10-01T10:04:50.500Z', object: 'Contact', sending: 1 },
      { at: KILLED_LAST, object: 'Contact', created: [['Contact-000001', CONTACT]] },
    ];
    fs.writeFileSync(
      path.join(
        sasDir,
        `referenceid-mapping.${TARGET_ORG}.load-${Date.parse(KILLED_STARTED)}.ndjson`,
      ),
      lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-window-'));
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
    handler.setTargetAutomation({ read: vi.fn(nothingFires) });
    tied = targetOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(tied.conn as never);
    killedJournal();
    // The reload as the loader runs it, its mapping kept as the loader keeps
    // it: the loads before it without what it purged, those whose sweep it is
    // told still owe one kept.
    loaderLoad.mockImplementation(
      async (options: FrozenLoadOptions, loaderDeps: FrozenDatasetLoaderDeps) => {
        await options.purgeSweep?.first();
        const purged: string[] = [];
        for (const object of ['Contact', 'Account']) {
          const ids = tied.ids(object).filter((one) => one === ACCOUNT || one === CONTACT);
          purged.push(...ids);
          if (ids.length > 0) await tied.conn.sobject(object).destroy(ids);
        }
        if (!options.signal?.aborted) await options.purgeSweep?.afterPurge();
        const made = (recordId: string, name: string, more = {}) => ({
          Id: recordId,
          Name: name,
          CreatedById: USER,
          CreatedDate: RELOADED_AT,
          LastModifiedDate: RELOADED_AT,
          LastModifiedById: USER,
          SystemModstamp: RELOADED_AT,
          ...more,
        });
        tied.add('Account', made(NEW_ACCOUNT, 'Reloaded account'));
        tied.add('Contact', made(NEW_CONTACT, 'Reloaded contact', { AccountId: NEW_ACCOUNT }));
        const stillToSweep = options.purgeSweep?.stillToSweep?.() ?? [];
        await loaderDeps.mappingStore.persist(
          new Map([
            ['Account-000001', NEW_ACCOUNT],
            ['Contact-000001', NEW_CONTACT],
          ]),
          {
            created: [
              { objectApiName: 'Account', referenceIds: ['Account-000001'] },
              { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
            ],
            startedAt: new Date(RELOAD_FIRST),
            writtenBetween: { first: RELOAD_FIRST, last: RELOAD_LAST },
            earlier: {
              settled: purged,
              ...(stillToSweep.length > 0 ? { stillToSweep } : {}),
            },
            runUserId: USER,
          },
        );
        return {
          status: 'completed',
          orgId: TARGET_ORG,
          mode: { pilot: false, reload: true },
          startedAt: RELOAD_FIRST,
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
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, sent: [], unresolved: [] },
          statuses: { restored: 0, refused: [] },
          purge: { deleted: { Contact: 1, Account: 1 }, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: path.join(os.tmpdir(), 'no-such-contract.json'),
        };
      },
    );
  });

  afterEach(() => {
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  /** The reload asked to sweep: the task made late left, the load killed kept for it. */
  async function reloadKeepingTheKilledLoad(): Promise<void> {
    await handler.handle(
      buildMsg('frozen:load', { targetOrgId: TARGET_ORG, reload: true, sweep: true }),
    );
    expect(errors('frozen:load:error')).toEqual([]);
    expect(tied.ids('Task')).toEqual([TASK]);
    vi.mocked(deps.broker.postToWebview).mockClear();
  }

  /** The removal of the last load, the reload's, as the page names it. */
  const remove = async (payload: Record<string, unknown> = {}) => {
    const [last] = await recordedLoads();
    await handler.handle(
      buildMsg('frozen:remove', { targetOrgId: TARGET_ORG, loadedAt: last?.endedAt, ...payload }),
    );
  };

  it('keeps with the load killed the dates of its records its sweep read, before the purge took them', async () => {
    await reloadKeepingTheKilledLoad();

    const killed = (await recordedLoads()).find((load) => load.endedAt === KILLED_LAST);
    expect(killed).toMatchObject({
      earlier: true,
      created: [],
      sweepWindow: { first: '2026-10-01T10:04:50.000Z', last: '2026-10-01T10:04:50.000Z' },
      lateEarlier: [TASK],
    });
  });

  it('ends a removal with a sweep a success, the load killed swept in the window it kept', async () => {
    await reloadKeepingTheKilledLoad();

    await remove({ sweep: true });

    expect(errors('frozen:remove:error')).toEqual([]);
    const killedSweep = answer()?.otherLoadSweeps?.find((swept) => swept.loadedAt === KILLED_LAST);
    expect(killedSweep?.result.refusal).toBeUndefined();
    expect(killedSweep?.result.status).toBe('success');
    expect(answer()?.status).toBe('success');
    // What came late, kept unasked, and said so.
    expect(tied.ids('Task')).toEqual([TASK]);
    expect(killedSweep?.result.left).toEqual([expect.objectContaining({ class: 'late' })]);
  });

  it('takes what came late once asked, and lets the load killed go', async () => {
    await reloadKeepingTheKilledLoad();
    await remove({ sweep: true });
    vi.mocked(deps.broker.postToWebview).mockClear();

    // The reload's load is taken back whole: a sweep alone, asked to take what came late.
    await remove({ sweep: true, sweepLate: true });

    expect(errors('frozen:remove:error')).toEqual([]);
    expect(answer()?.status).toBe('success');
    expect(tied.ids('Task')).toEqual([]);
    expect((await recordedLoads()).map((load) => load.endedAt)).not.toContain(KILLED_LAST);
  });
});
