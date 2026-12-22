import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildFrozenManifest } from '../../modules/frozendataset/index.js';
import { referenceIdMappingFileName } from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import { FrozenEarlierLoadOpenError } from '../../modules/frozendataset/earlierLoadOpen.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { BaseMessage, ForgeTargetAutomation, FrozenProjectConfig } from '@sandforge/shared';
import { inboundRequest } from '../../test/mockFactories.js';
import { memoryPermissionOrg } from '../../test/memoryPermissionOrg.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/** The loader's `load`, which each case scripts; its entry guards are its own. */
const loaderLoad = vi.hoisted(() => vi.fn());
vi.mock('../../modules/frozendataset/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/frozendataset/index.js')>();
  return {
    ...actual,
    FrozenDatasetLoader: vi.fn().mockImplementation(function (
      loaderDeps: ConstructorParameters<typeof actual.FrozenDatasetLoader>[0],
    ) {
      const real = new actual.FrozenDatasetLoader(loaderDeps);
      return {
        gateLoad: (options: Parameters<typeof real.gateLoad>[0]) => real.gateLoad(options),
        load: loaderLoad,
        planLoad: vi.fn(),
      };
    }),
  };
});

/*
 * A Frozen load through the panel's handler after a load of the same sas
 * into the same org killed during a call that nothing settled: refused under
 * its code before the mute's lease assigns a permission set, and before the
 * loader is asked anything. Refused by the loader alone, after the lease, it
 * assigned a set in the org for a load that wrote nothing, and its error went
 * under LOAD_ERROR, which the panel words as a load that failed.
 */

const SET = '0PSxx0000000001AAA';
const ORG = 'org-2';

/** What the target runs on the contacts: a flow its bypass, held by `Data_Load`, keeps quiet. */
const CONTACT_FLOW: ForgeTargetAutomation = {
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
          creates: ['Task'],
        },
      ],
      triggers: [],
    },
  ],
  bypassGrants: [
    {
      permission: 'Load_Data',
      permissionSets: [{ name: 'Data_Load', label: 'Data load', grants: 1 }],
    },
  ],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
};

describe('frozen:load, after a load of its sas killed during a call', () => {
  let deps: HandlerDeps;
  let handler: FrozenDatasetHandler;
  let store: ConfigStore;
  let sasDir: string;
  const dirs: string[] = [];

  function tempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }

  /** A frozen dataset of two accounts and one contact, in a sas outside any repo. */
  function writeDataset(): FrozenProjectConfig {
    sasDir = tempDir('sandforge-frozen-earlier-load-');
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
    const data = (objectApiName: string, ids: string[]) =>
      JSON.stringify({
        objectApiName,
        records: ids.map((referenceId) => ({ referenceId, fields: { Name: referenceId } })),
      });
    fs.writeFileSync(path.join(datasetDir, 'data', 'Account.json'), data('Account', ['A1', 'A2']));
    fs.writeFileSync(path.join(datasetDir, 'data', 'Contact.json'), data('Contact', ['C1']));
    return { rootObject: 'Account', axes: [], edgeCases: [], budgetMaxRecords: 2500, sasDir };
  }

  /** The journal a load killed during its call of contacts left in the sas, its account named. */
  function killedDuringACall(): void {
    const startedAt = '2026-10-01T10:00:00.000Z';
    const lines = [
      // A process that is not running: the window whose load was killed.
      { journal: { startedAt, pid: 2_147_483_646 } },
      { at: '2026-10-01T10:00:01.000Z', object: 'Account', sending: 1 },
      {
        at: '2026-10-01T10:00:01.500Z',
        object: 'Account',
        created: [['A1', '001000000000001AAA']],
      },
      { at: '2026-10-01T10:00:02.000Z', object: 'Contact', sending: 1 },
    ];
    fs.writeFileSync(
      path.join(
        sasDir,
        referenceIdMappingFileName(ORG).replace(/\.json$/, `.load-${Date.parse(startedAt)}.ndjson`),
      ),
      lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    loaderLoad.mockReset();
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    store.set('frozen:config', writeDataset(), 'frozen');
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn(() => ({ orgType: 'Sandbox', alias: 'DEV' })),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: {
        productionGuard: new ProductionGuard(),
      } as unknown as NonNullable<HandlerDeps['infraServices']>,
      nextId: () => String(++n),
    };
    handler = new FrozenDatasetHandler(deps);
    handler.setTargetAutomation({ read: vi.fn(async () => CONTACT_FLOW) });
    handler.setMuteLeases({ dir: tempDir('frozen-leases-'), renewEveryMs: 0 });
  });

  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The target, whose permission sets the mute's lease reads and assigns. */
  function target() {
    const org = memoryPermissionOrg({ sets: [{ id: SET, name: 'Data_Load' }] });
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      request: async ({ url }: { url: string }) => {
        if (url !== '/limits') throw new Error(`not answered: ${url}`);
        return { DataStorageMB: { Max: 5, Remaining: 5 } };
      },
    } as never);
    return org;
  }

  function load(payload: Record<string, unknown> = {}): Promise<boolean> {
    return handler.handle(
      inboundRequest({
        id: 'wv-load-1',
        type: 'frozen:load',
        timestamp: Date.now(),
        payload: { targetOrgId: ORG, acceptAutomation: true, ...payload },
      } as BaseMessage) as InboundRequest,
    );
  }

  function posted(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type);
  }

  it('refuses the load under its code before its lease assigns anything, and before the loader is asked', async () => {
    killedDuringACall();
    const org = target();

    await load({ muteAutomation: true, reload: true });

    expect(org.writes).toEqual([]);
    expect(loaderLoad).not.toHaveBeenCalled();
    const [error] = posted('frozen:load:error');
    expect(error?.payload).toMatchObject({ code: 'FROZEN_EARLIER_LOAD_OPEN', written: 0 });
    expect(String(error?.payload.message)).toContain(
      'An earlier load of this sas into DEV stopped during a call: the load of ' +
        '2026-10-01T10:00:02.000Z stopped during a call of 1 Contact row(s)',
    );
    expect(
      new AuditTrailStore(store).list().entries.filter((e) => e.action === 'frozen_load'),
    ).toEqual([
      expect.objectContaining({
        outcome: 'stopped',
        details: expect.objectContaining({ code: 'FROZEN_EARLIER_LOAD_OPEN' }),
      }),
    ]);
  });

  it('gives the loader’s own refusal its code, where it went under LOAD_ERROR', async () => {
    target();
    loaderLoad.mockRejectedValue(new FrozenEarlierLoadOpenError('An earlier load…', []));

    await load();

    expect(posted('frozen:load:error')[0]?.payload).toMatchObject({
      code: 'FROZEN_EARLIER_LOAD_OPEN',
    });
  });

  it('lets a load go into a sas whose loads stopped during no call', async () => {
    target();
    loaderLoad.mockRejectedValue(new Error('the loader was asked'));

    await load();

    expect(loaderLoad).toHaveBeenCalled();
  });

  /*
   * The store the check reads is made from the sas under a guard that finds
   * the repository: made outside the load's own steps, a sas inside the
   * repository threw out of the handler, and the panel was answered nothing.
   */
  describe('whose store cannot be made', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('answers a sas inside the repository under SAS_PATH_REFUSED, as before the check', async () => {
      const repo = tempDir('frozen-fake-repo-');
      fs.mkdirSync(path.join(repo, '.git'));
      vi.spyOn(process, 'cwd').mockReturnValue(repo);
      const config = store.get<FrozenProjectConfig>('frozen:config');
      store.set('frozen:config', { ...config, sasDir: path.join(repo, 'sas') }, 'frozen');
      const org = target();

      await load();

      expect(posted('frozen:load:error')[0]?.payload).toMatchObject({ code: 'SAS_PATH_REFUSED' });
      expect(loaderLoad).not.toHaveBeenCalled();
      expect(org.writes).toEqual([]);
    });

    it('answers a sas inside another repository the same, the preview of the load too', async () => {
      const project = tempDir('frozen-project-');
      fs.mkdirSync(path.join(project, '.git'));
      vi.spyOn(process, 'cwd').mockReturnValue(tempDir('frozen-no-repo-'));
      const config = store.get<FrozenProjectConfig>('frozen:config');
      const inProject = path.join(project, 'sas');
      store.set('frozen:config', { ...config, sasDir: inProject }, 'frozen');
      const org = target();

      await load();
      await handler.handle(
        inboundRequest({
          id: 'wv-preview-1',
          type: 'frozen:load:preview',
          timestamp: Date.now(),
          payload: { targetOrgId: ORG },
        } as BaseMessage) as InboundRequest,
      );

      for (const type of ['frozen:load:error', 'frozen:load:preview:error']) {
        expect(posted(type).map((m) => m.payload)).toEqual([
          expect.objectContaining({
            code: 'SAS_PATH_REFUSED',
            path: inProject,
            repo: fs.realpathSync(project),
          }),
        ]);
      }
      expect(loaderLoad).not.toHaveBeenCalled();
      expect(org.writes).toEqual([]);
      expect(fs.existsSync(inProject)).toBe(false);
    });

    it('loads from a folder no repository holds, as an editor opened from the desktop starts in', async () => {
      // The guard found no repository and threw: every load of such an editor
      // ended on LOAD_ERROR, "No repository root found above …".
      vi.spyOn(process, 'cwd').mockReturnValue(tempDir('frozen-no-repo-'));
      target();
      loaderLoad.mockRejectedValue(new Error('the loader was asked'));

      await load();

      expect(loaderLoad).toHaveBeenCalledTimes(1);
      expect(posted('frozen:load:error')[0]?.payload).toMatchObject({
        message: 'the loader was asked',
      });
    });
  });
});
