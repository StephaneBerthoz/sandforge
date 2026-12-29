import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  ForgeSweepListing,
  ForgeTargetAutomation,
  FrozenLoadReportInfo,
  FrozenProjectConfig,
  FrozenReloadSweepListing,
  FrozenRemovalResult,
} from '@sandforge/shared';

import { FrozenDatasetHandler, type FrozenRemovalQuestion } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore, noteRunBegun, recordWriteRun } from '../../modules/audit/auditTrail.js';
import { MovedDates } from '../../modules/forge/movedDates.js';
import { sasMarkOf } from '../../modules/frozendataset/otherSasLoads.js';
import {
  buildFrozenManifest,
  FrozenLoadCancelledError,
  SasReferenceIdMappingStore,
  type FrozenLoadOptions,
  type FrozenDatasetLoaderDeps,
} from '../../modules/frozendataset/index.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { memoryPermissionOrg } from '../../test/memoryPermissionOrg.js';
import {
  TIED_DEFAULT_FIELDS,
  tiedTargetOrg,
  type TiedTargetOrg,
} from '../../test/tiedTargetOrg.js';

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
 * The loader's load, scripted: its purge is what is tested, as the loader
 * runs it — the sweep's first part, the deletes of what the load before
 * created, children first, then the sweep's last part — on the fake org. The
 * order the loader keeps is tested beside the loader; here, what the handler
 * hands it, asks first, and says after.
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

const TARGET_ORG = '00D000000000072AAA';
const ORGANIZATION = id('00D', 9);
const USER = id('005', 1);
const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);
/** The task the target's flow opened on the contact as the load wrote it. */
const TASK = id('00T', 1);

/** The load the reload replaces, as the target dated it. */
const FIRST_WRITE = '2026-10-01T10:00:00.000Z';
const LAST_WRITE = '2026-10-01T10:05:00.000Z';
const NEAR_ITS_END = '2026-10-01T10:04:50.000+0000';
/** A second after the contact: what a flow in the same save opens. */
const WITH_IT = '2026-10-01T10:04:51.000+0000';

/** What the target runs as a task is deleted: a flow whose bypass `Data_Load` holds. */
function onTheTask(_orgId: string, objects: readonly string[]): Promise<ForgeTargetAutomation> {
  return Promise.resolve({
    objectsRead: [...objects],
    objects: objects.includes('Task')
      ? [
          {
            objectApiName: 'Task',
            flows: [
              {
                apiName: 'Task_Gone',
                label: 'Task gone',
                timing: 'beforeSave',
                startsOn: 'delete',
                condition: 'read',
                permissions: [{ name: 'Load_Data', bypass: true }],
              },
            ],
            triggers: [],
          },
        ]
      : [],
    bypassGrants: [
      {
        permission: 'Load_Data',
        permissionSets: [{ name: 'Data_Load', label: 'Data load', grants: 1 }],
      },
    ],
    unread: [],
  } as unknown as ForgeTargetAutomation);
}

/** The objects the permission org answers for: the mute's reads of the permission sets. */
const PERMISSION_OBJECTS =
  /\bFROM\s+(UserPermissionAccess|PermissionSetAssignment|SetupEntityAccess|ObjectPermissions|CustomPermission|PermissionSet)\b/i;

/** The report of a reload whose purge took the account and the contact. */
function reloadReport(): Record<string, unknown> {
  return {
    status: 'completed',
    orgId: TARGET_ORG,
    mode: { pilot: false, reload: true },
    startedAt: '2026-10-02T09:00:00.000Z',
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
}

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

describe('a reload asked to sweep what the automation made for the loads it replaces', () => {
  let sasDir: string;
  let deps: HandlerDeps;
  let store: ConfigStore;
  let handler: FrozenDatasetHandler;
  let tied: TiedTargetOrg;
  let read: ReturnType<typeof vi.fn<typeof onTheTask>>;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const report = (): FrozenLoadReportInfo | undefined =>
    posted<BaseMessage & { payload: { report: FrozenLoadReportInfo } }>('frozen:load:response')[0]
      ?.payload.report;
  const errors = (type = 'frozen:load:error') =>
    posted<BaseMessage & { payload: { code: string; message: string } }>(type);
  const reload = (payload: Record<string, unknown> = {}) =>
    handler.handle(buildMsg('frozen:load', { targetOrgId: TARGET_ORG, reload: true, ...payload }));

  /**
   * The target after the load: its account, its contact, and the task the
   * target's flow opened on the contact as the load's user, which the load's
   * mapping does not hold.
   */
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
    org.add('Account', made(ACCOUNT, 'Loaded account', NEAR_ITS_END));
    org.add('Contact', made(CONTACT, 'Loaded contact', NEAR_ITS_END, { AccountId: ACCOUNT }));
    org.add('Task', made(TASK, 'Follow up', WITH_IT, { WhoId: CONTACT }));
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

  beforeEach(async () => {
    vi.clearAllMocks();
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-reload-sweep-'));
    writeDataset();
    const config: FrozenProjectConfig = {
      rootObject: 'Account',
      axes: [],
      edgeCases: [],
      sasDir,
    };
    store = new ConfigStore(new InMemoryConfigStoreBackend());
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
    read = vi.fn(onTheTask);
    handler.setTargetAutomation({ read });
    tied = targetOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(tied.conn as never);
    await new SasReferenceIdMappingStore(sasDir, {
      orgId: TARGET_ORG,
      organizationId: ORGANIZATION,
      now: () => new Date(LAST_WRITE),
    }).persist(
      new Map([
        ['Account-000001', ACCOUNT],
        ['Contact-000001', CONTACT],
      ]),
      {
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-000001'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
        ],
        startedAt: new Date(FIRST_WRITE),
        writtenBetween: { first: FIRST_WRITE, last: LAST_WRITE },
        runUserId: USER,
      },
    );
    // The purge as the loader runs it: the sweep's first part, the load
    // before's records, children first, then the sweep's last part.
    loaderLoad.mockImplementation(async (options: FrozenLoadOptions) => {
      await options.purgeSweep?.first();
      for (const object of ['Contact', 'Account']) {
        const ids = tied.ids(object);
        if (ids.length > 0) await tied.conn.sobject(object).destroy(ids);
      }
      if (!options.signal?.aborted) await options.purgeSweep?.afterPurge();
      return reloadReport();
    });
  });

  afterEach(() => {
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  it('leaves the task the flow opened without the sweep, as the purge alone did on a real org', async () => {
    await reload();

    expect(errors()).toEqual([]);
    expect(tied.ids('Contact')).toEqual([]);
    expect(tied.ids('Task')).toEqual([TASK]);
    expect(report()).not.toHaveProperty('sweeps');
    expect(loaderLoad.mock.calls[0]?.[0]).not.toHaveProperty('purgeSweep');
  });

  it('takes the task before the load’s records go, and says so in the report, per load replaced', async () => {
    await reload({ sweep: true });

    expect(errors()).toEqual([]);
    expect(tied.ids('Task')).toEqual([]);
    const objects = tied.deletes.map((call) => call.object);
    expect(objects.indexOf('Task')).toBeLessThan(objects.indexOf('Contact'));
    expect(report()?.sweeps).toEqual([
      {
        loadedAt: LAST_WRITE,
        result: expect.objectContaining({
          status: 'success',
          objects: [expect.objectContaining({ objectApiName: 'Task', deleted: 1 })],
        }),
      },
    ]);
    expect(
      posted<BaseMessage & { payload: unknown }>('operation:completed').at(-1)?.payload,
    ).toMatchObject({
      result: { status: 'completed' },
    });
  });

  it('counts the reads of the dates it moves with the load’s, not two hundred each', async () => {
    const written = vi.spyOn(MovedDates.prototype, 'writing');
    const swept = vi.spyOn(MovedDates.prototype, 'watching');
    await reload({ sweep: true });
    const writers = [...written.mock.contexts];
    const others = [...swept.mock.contexts];
    written.mockRestore();
    swept.mockRestore();

    expect(report()?.sweeps).toHaveLength(1);
    expect(writers).toHaveLength(2);
    expect(new Set(writers).size).toBe(1);
    // The sweep of the load it replaces; what looked at that load before wrote nothing.
    expect(others.filter((one) => one === writers[0])).toHaveLength(1);
  });

  it('records the sweep in the audit trail beside the load, dated by the load it swept', async () => {
    await reload({ sweep: true });

    const entries = new AuditTrailStore(store).list().entries;
    expect(entries.find((entry) => entry.action === 'frozen_load')).toBeDefined();
    expect(
      entries.find((entry) => entry.action === 'cleanup_delete' && entry.module === 'frozen'),
    ).toMatchObject({
      outcome: 'success',
      details: expect.objectContaining({ loadedAt: LAST_WRITE }),
    });
  });

  it('ends partial, never a success, when Production Guard refused the sweep, and settles nothing of it', async () => {
    const guard = new ProductionGuard();
    const check = guard.check.bind(guard);
    vi.spyOn(guard, 'check').mockImplementation((request) =>
      request.objectName === 'Task'
        ? { ...check(request), allowed: false, blockedReason: 'no deletes of tasks here' }
        : check(request),
    );
    deps.infraServices = { productionGuard: guard } as unknown as HandlerDeps['infraServices'];
    handler = new FrozenDatasetHandler(deps);
    handler.setTargetAutomation({ read });

    await reload({ sweep: true });

    expect(tied.ids('Task')).toEqual([TASK]);
    // Said completed, the Load tab drew a green badge above a refused sweep.
    expect(report()?.status).toBe('partial');
    expect(report()?.sweeps?.[0]?.result).toMatchObject({
      status: 'refused',
      refusal: expect.stringContaining('no deletes of tasks here'),
    });
    expect(
      posted<BaseMessage & { payload: unknown }>('operation:completed').at(-1)?.payload,
    ).toMatchObject({
      result: { status: 'partial' },
    });
    expect(store.get<{ status: string }>('frozen:lastRun')?.status).toBe('partial');
  });

  it('stays completed when its sweep took all it was asked to and kept what came late', async () => {
    // Made five minutes after the contact: late, listed and kept unasked.
    const LATE = '2026-10-01T10:10:00.000+0000';
    Object.assign(tied.row('Task', TASK)!, {
      CreatedDate: LATE,
      LastModifiedDate: LATE,
      SystemModstamp: LATE,
    });

    await reload({ sweep: true });

    expect(report()?.sweeps?.[0]?.result.status).toBe('success');
    expect(report()?.status).toBe('completed');
  });

  it('mutes what fires as the sweep deletes, read with the rest, or the flow on the task runs', async () => {
    const leases = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-reload-leases-'));
    try {
      handler.setMuteLeases({ dir: leases, renewEveryMs: 0 });
      const permissions = memoryPermissionOrg({
        userId: USER,
        organizationId: ORGANIZATION,
        sets: [{ id: '0PS000000000001AAA', name: 'Data_Load' }],
      });
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...tied.conn,
        identity: permissions.connection.identity,
        query: (soql: string, options?: { scanAll?: boolean }) =>
          soql.startsWith('SELECT Id, IsSandbox')
            ? Promise.resolve({ records: [{ Id: ORGANIZATION, IsSandbox: true }] })
            : PERMISSION_OBJECTS.test(soql)
              ? permissions.connection.query(soql)
              : tied.conn.query(soql, options),
        sobject: (name: string) =>
          name === 'PermissionSetAssignment'
            ? permissions.connection.sobject(name)
            : tied.conn.sobject(name),
      } as never);

      await reload({ sweep: true, muteAutomation: true });

      expect(errors()).toEqual([]);
      expect(read.mock.calls.at(-1)?.[1]).toEqual(expect.arrayContaining(['Task']));
      expect(report()?.mutedAutomation).toMatchObject({
        state: 'muted',
        assigned: ['Data_Load'],
        released: true,
        silenced: [expect.objectContaining({ objectApiName: 'Task' })],
      });
      expect(permissions.assignments()).toEqual([]);
    } finally {
      fs.rmSync(leases, { recursive: true, force: true });
    }
  });

  it('says what its mute assigned and took back when stopped in its sweep, as a load that ran through says it', async () => {
    // Run on the trap org, a reload stopped in the first part of its sweep
    // said nothing of its mute: the org had assigned the bypass set, then
    // taken it back, and neither the error nor the command line named it.
    const leases = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-reload-leases-'));
    try {
      handler.setMuteLeases({ dir: leases, renewEveryMs: 0 });
      const permissions = memoryPermissionOrg({
        userId: USER,
        organizationId: ORGANIZATION,
        sets: [{ id: '0PS000000000001AAA', name: 'Data_Load' }],
      });
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...tied.conn,
        identity: permissions.connection.identity,
        query: (soql: string, options?: { scanAll?: boolean }) =>
          soql.startsWith('SELECT Id, IsSandbox')
            ? Promise.resolve({ records: [{ Id: ORGANIZATION, IsSandbox: true }] })
            : PERMISSION_OBJECTS.test(soql)
              ? permissions.connection.query(soql)
              : tied.conn.query(soql, options),
        sobject: (name: string) =>
          name === 'PermissionSetAssignment'
            ? permissions.connection.sobject(name)
            : tied.conn.sobject(name),
      } as never);
      // Stopped once the sweep's first part went, before the purge.
      loaderLoad.mockImplementation(async (options: FrozenLoadOptions) => {
        await options.purgeSweep?.first();
        throw new FrozenLoadCancelledError(
          {
            perObject: [],
            placeholders: [],
            purge: { deleted: {}, deactivated: {}, failures: [] },
          },
          false,
        );
      });

      await reload({ sweep: true, muteAutomation: true });

      expect(errors()[0]?.payload).toMatchObject({
        code: 'LOAD_CANCELLED',
        written: 0,
        mutedAutomation: { state: 'muted', assigned: ['Data_Load'], released: true },
      });
      expect(permissions.assignments()).toEqual([]);
    } finally {
      fs.rmSync(leases, { recursive: true, force: true });
    }
  });

  describe('on the command line, which asks before the first delete', () => {
    it('asks of what fires on what the sweep takes, once it has read it, and writes nothing when stopped', async () => {
      let asked: FrozenRemovalQuestion | undefined;
      handler.setRemovalAsker(async (question) => {
        asked = question;
        return { message: 'not accepted', code: 'AUTOMATION_NOT_ACCEPTED' };
      });

      await reload({ sweep: true });

      expect(asked?.steps.delete).toEqual(['Task']);
      expect(asked?.read).toMatchObject({
        objects: [expect.objectContaining({ objectApiName: 'Task' })],
      });
      expect(errors()[0]?.payload).toMatchObject({ code: 'AUTOMATION_NOT_ACCEPTED' });
      expect(loaderLoad).not.toHaveBeenCalled();
      expect(tied.deletes).toEqual([]);
      expect(
        new AuditTrailStore(store).list().entries.find((entry) => entry.action === 'frozen_load'),
      ).toMatchObject({ outcome: 'stopped', details: { code: 'AUTOMATION_NOT_ACCEPTED' } });
    });

    it('asks nothing of a reload with no sweep: the command line asked of its purge before it sent it', async () => {
      const asker = vi.fn(async () => undefined);
      handler.setRemovalAsker(asker);

      await reload();

      expect(asker).not.toHaveBeenCalled();
      expect(loaderLoad).toHaveBeenCalledTimes(1);
    });
  });

  it('lists what the sweep would take for each load it replaces, and deletes nothing', async () => {
    await handler.handle(
      buildMsg('frozen:remove:sweep', {
        targetOrgId: TARGET_ORG,
        loadedAt: LAST_WRITE,
        reload: true,
      }),
    );

    const answer = posted<BaseMessage & { payload: { loads: FrozenReloadSweepListing[] } }>(
      'frozen:remove:sweep:response',
    )[0]?.payload;
    expect(answer?.loads).toEqual([
      {
        loadedAt: LAST_WRITE,
        listing: expect.objectContaining({
          found: [expect.objectContaining({ objectApiName: 'Task' })],
        }),
      },
    ]);
    expect(tied.deletes).toEqual([]);
  });

  it('lists nothing to take of a target refreshed since, rather than another load recorded since', async () => {
    // The command line reads this list before a reload with a sweep, and
    // stopped on its error: a refreshed target, which leaves the sweep
    // nothing, could not be reloaded.
    tied.rows.set('Organization', [{ Id: id('00D', 8) }]);

    await handler.handle(
      buildMsg('frozen:remove:sweep', {
        targetOrgId: TARGET_ORG,
        loadedAt: LAST_WRITE,
        reload: true,
      }),
    );

    expect(errors('frozen:remove:sweep:error')).toEqual([]);
    expect(
      posted<BaseMessage & { payload: { loads: FrozenReloadSweepListing[] } }>(
        'frozen:remove:sweep:response',
      )[0]?.payload.loads,
    ).toEqual([]);
  });

  it('refuses a list of a load another one replaced since it was shown', async () => {
    await handler.handle(
      buildMsg('frozen:remove:sweep', {
        targetOrgId: TARGET_ORG,
        loadedAt: '2026-09-01T00:00:00.000Z',
        reload: true,
      }),
    );

    expect(errors('frozen:remove:sweep:error').map((e) => e.payload.code)).toEqual([
      'LOAD_CHANGED',
    ]);
  });

  it('reads what fires on what the sweep takes with the purge’s deletes', async () => {
    await handler.handle(
      buildMsg('frozen:remove:automation', {
        targetOrgId: TARGET_ORG,
        loadedAt: LAST_WRITE,
        reload: true,
        sweptObjects: ['Task'],
      }),
    );

    const answer = posted<BaseMessage & { payload: { steps: { delete?: string[] } } }>(
      'frozen:remove:automation:response',
    )[0]?.payload;
    expect(answer?.steps.delete).toEqual(['Contact', 'Account', 'Task']);
    expect(read).toHaveBeenCalledWith(TARGET_ORG, ['Contact', 'Account', 'Task']);
  });

  describe('what its sweep leaves, kept the load’s for the next sweep', () => {
    /** The records the reload inserts, as the target dated them the next day. */
    const NEW_ACCOUNT = id('001', 2);
    const NEW_CONTACT = id('003', 2);
    const RELOAD_FIRST = '2026-10-02T09:00:00.000Z';
    const RELOAD_LAST = '2026-10-02T09:05:00.000Z';
    const RELOADED_AT = '2026-10-02T09:04:50.000+0000';

    /** The recorded loads, as the next reload reads them. */
    const recordedLoads = () =>
      new SasReferenceIdMappingStore(sasDir, {
        orgId: TARGET_ORG,
        organizationId: ORGANIZATION,
      }).recordedLoads();

    /** Production Guard refusing every delete of a task, the rest let through. */
    function refusingTasks(): void {
      const guard = new ProductionGuard();
      const check = guard.check.bind(guard);
      vi.spyOn(guard, 'check').mockImplementation((request) =>
        request.objectName === 'Task'
          ? { ...check(request), allowed: false, blockedReason: 'no deletes of tasks here' }
          : check(request),
      );
      deps.infraServices = { productionGuard: guard } as unknown as HandlerDeps['infraServices'];
      handler = new FrozenDatasetHandler(deps);
      handler.setTargetAutomation({ read });
    }

    /** Production Guard as it stands by default, letting deletes on a sandbox through. */
    function lettingThrough(): void {
      deps.infraServices = {
        productionGuard: new ProductionGuard(),
      } as unknown as HandlerDeps['infraServices'];
      handler = new FrozenDatasetHandler(deps);
      handler.setTargetAutomation({ read });
    }

    beforeEach(() => {
      // The purge as the loader runs it, then the mapping kept as the loader
      // keeps it: the records it inserted, and the loads before it without
      // what it purged — those whose sweep it is told still owe one kept.
      loaderLoad.mockImplementation(
        async (options: FrozenLoadOptions, loaderDeps: FrozenDatasetLoaderDeps) => {
          await options.purgeSweep?.first();
          const purged: string[] = [];
          for (const object of ['Contact', 'Account']) {
            const ids = tied.ids(object);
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
          return reloadReport();
        },
      );
    });

    it('lets the load it replaced go once its sweep took all it found', async () => {
      await reload({ sweep: true });

      expect(tied.ids('Task')).toEqual([]);
      expect((await recordedLoads()).map((load) => load.endedAt)).not.toContain(LAST_WRITE);
    });

    it('marks the load in the audit trail with the last write its mapping keeps, which another sas’s sweep dates it by', async () => {
      // Run for real on the trap org: dated by when it ended, seconds after
      // its last write, a load refused another sas's --sweep-untied.
      await reload({ sweep: true });

      const load = new AuditTrailStore(store)
        .list()
        .entries.find((entry) => entry.action === 'frozen_load');
      expect(load?.details).toMatchObject({
        sas: sasMarkOf(sasDir),
        lastWriteAt: RELOAD_LAST,
      });
    });

    it('keeps the load a refused sweep left its task of, and the next reload’s sweep takes it', async () => {
      refusingTasks();
      await reload({ sweep: true });

      expect(tied.ids('Task')).toEqual([TASK]);
      expect(tied.ids('Contact')).toEqual([NEW_CONTACT]);
      const replaced = (await recordedLoads()).find((load) => load.endedAt === LAST_WRITE);
      expect(replaced).toMatchObject({ created: [], madeEarlier: [TASK] });

      vi.mocked(deps.broker.postToWebview).mockClear();
      lettingThrough();
      await reload({ sweep: true });

      expect(errors()).toEqual([]);
      expect(tied.ids('Task')).toEqual([]);
      expect(report()?.sweeps).toEqual(
        expect.arrayContaining([
          {
            loadedAt: LAST_WRITE,
            result: expect.objectContaining({
              status: 'success',
              objects: [expect.objectContaining({ objectApiName: 'Task', deleted: 1 })],
            }),
          },
        ]),
      );
      expect((await recordedLoads()).map((load) => load.endedAt)).not.toContain(LAST_WRITE);
    });

    it('keeps the task the flow made late, which a reload asked to take what came late then takes', async () => {
      // Five minutes after the contact: what a scheduled path opens.
      const LATE = '2026-10-01T10:10:00.000+0000';
      Object.assign(tied.row('Task', TASK)!, {
        CreatedDate: LATE,
        LastModifiedDate: LATE,
        SystemModstamp: LATE,
      });

      await reload({ sweep: true });

      expect(tied.ids('Task')).toEqual([TASK]);
      expect(report()?.sweeps?.[0]?.result.left).toEqual([
        expect.objectContaining({ class: 'late', option: '--sweep-late' }),
      ]);
      const replaced = (await recordedLoads()).find((load) => load.endedAt === LAST_WRITE);
      expect(replaced).toMatchObject({ created: [], lateEarlier: [TASK] });

      vi.mocked(deps.broker.postToWebview).mockClear();
      await reload({ sweep: true });
      expect(tied.ids('Task')).toEqual([TASK]);

      vi.mocked(deps.broker.postToWebview).mockClear();
      await reload({ sweep: true, sweepLate: true });

      expect(errors()).toEqual([]);
      expect(tied.ids('Task')).toEqual([]);
      expect((await recordedLoads()).map((load) => load.endedAt)).not.toContain(LAST_WRITE);
    });

    describe('a task someone edited since the load the reload replaces', () => {
      /** Edited two hours after the load, by another user than the load's. */
      const EDITED = '2026-10-01T12:00:00.000+0000';
      beforeEach(() => {
        Object.assign(tied.row('Task', TASK)!, {
          LastModifiedDate: EDITED,
          LastModifiedById: id('005', 2),
          SystemModstamp: EDITED,
        });
      });

      it('keeps it and says so, without ending that reload or the next one partial', async () => {
        // Every reload kept it with includeChanged false, ended partial, exit
        // 3, and no reload could ever take it.
        await reload({ sweep: true });

        expect(tied.ids('Task')).toEqual([TASK]);
        expect(report()?.status).toBe('completed');
        expect(report()?.sweeps?.[0]?.result).toMatchObject({
          status: 'success',
          objects: [expect.objectContaining({ objectApiName: 'Task', keptChanged: 1, deleted: 0 })],
        });
        // Kept recorded with what its sweep found, for a sweep asked to take it.
        const replaced = (await recordedLoads()).find((load) => load.endedAt === LAST_WRITE);
        expect(replaced).toMatchObject({ created: [], madeEarlier: [TASK] });
        expect(new AuditTrailStore(store).list().entries).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              action: 'cleanup_delete',
              outcome: 'success',
              details: expect.objectContaining({ sweep: true, keptChanged: 1 }),
            }),
          ]),
        );

        vi.mocked(deps.broker.postToWebview).mockClear();
        await reload({ sweep: true });

        expect(tied.ids('Task')).toEqual([TASK]);
        expect(report()?.status).toBe('completed');
      });

      it('takes it once the reload is asked to include what changed since, as a removal is', async () => {
        await reload({ sweep: true });
        vi.mocked(deps.broker.postToWebview).mockClear();

        await reload({ sweep: true, includeChanged: true });

        expect(errors()).toEqual([]);
        expect(tied.ids('Task')).toEqual([]);
        expect(report()?.sweeps).toEqual(
          expect.arrayContaining([
            {
              loadedAt: LAST_WRITE,
              result: expect.objectContaining({
                status: 'success',
                objects: [expect.objectContaining({ objectApiName: 'Task', deleted: 1 })],
              }),
            },
          ]),
        );
        expect((await recordedLoads()).map((load) => load.endedAt)).not.toContain(LAST_WRITE);
      });

      it('still ends partial when the sweep left what it was asked to take', async () => {
        // Refused by Production Guard: that is no change since the load.
        refusingTasks();
        await reload({ sweep: true, includeChanged: true });

        expect(tied.ids('Task')).toEqual([TASK]);
        expect(report()?.status).toBe('partial');
      });
    });
  });

  describe('of a load whose contacts the configuration deactivates and never deletes', () => {
    /**
     * A contact someone made by hand as the load's user, nine seconds after
     * the load's, its box unticked, under the load's account; and the task the
     * target's flow opened on it.
     */
    const BY_HAND = id('003', 5);
    const ITS_TASK = id('00T', 5);
    const NINE_SECONDS_LATER = '2026-10-01T10:04:59.000+0000';

    beforeEach(() => {
      tied.shape('Contact', {
        fields: [...TIED_DEFAULT_FIELDS, 'IsActive__c'],
        references: { AccountId: ['Account'] },
        children: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }],
      });
      tied.row('Contact', CONTACT)!.IsActive__c = true;
      const byHand = (recordId: string, more: Record<string, unknown>) => ({
        Id: recordId,
        Name: 'Made by hand',
        CreatedById: USER,
        CreatedDate: NINE_SECONDS_LATER,
        LastModifiedDate: NINE_SECONDS_LATER,
        LastModifiedById: USER,
        SystemModstamp: NINE_SECONDS_LATER,
        ...more,
      });
      tied.add('Contact', byHand(BY_HAND, { AccountId: ACCOUNT, IsActive__c: false }));
      tied.add('Task', byHand(ITS_TASK, { WhoId: BY_HAND }));
      store.set(
        'frozen:config',
        {
          rootObject: 'Account',
          axes: [],
          edgeCases: [],
          sasDir,
          undeletableObjects: { Contact: 'IsActive__c' },
        } satisfies FrozenProjectConfig,
        'frozen',
      );
      // The purge as the loader runs it of such an object: the load's contact
      // deactivated, and its account kept for the contacts that hang from it.
      loaderLoad.mockImplementation(async (options: FrozenLoadOptions) => {
        await options.purgeSweep?.first();
        tied.row('Contact', CONTACT)!.IsActive__c = false;
        if (!options.signal?.aborted) await options.purgeSweep?.afterPurge();
        return {
          ...reloadReport(),
          purge: {
            deleted: {},
            deactivated: { Contact: 1 },
            failures: [],
            keptUnderDeactivated: { Account: 1 },
            othersUnderKept: { someones: { Contact: 1 }, untold: {} },
          },
        };
      });
    });

    it('leaves the contact made by hand beside it, and what hangs from it, and says so', async () => {
      // Run for real: one output called the contact someone's, then said
      // "sweep: Contact: 1 deleted" of that very contact.
      await reload({ sweep: true });

      expect(errors()).toEqual([]);
      expect(tied.ids('Contact')).toEqual([CONTACT, BY_HAND]);
      expect(tied.ids('Task')).toEqual([ITS_TASK]);
      expect(report()?.status).toBe('completed');
      expect(report()?.purge.othersUnderKept?.someones).toEqual({ Contact: 1 });
      expect(report()?.sweeps?.[0]?.result).toMatchObject({
        status: 'success',
        objects: [expect.objectContaining({ objectApiName: 'Task', deleted: 1 })],
        leftInPlace: [
          { objectApiName: 'Contact', count: 1 },
          { objectApiName: 'Task', count: 1 },
        ],
        handWork: [],
      });
    });

    it('leaves it at the next reload too, which says so again', async () => {
      await reload({ sweep: true });
      vi.mocked(deps.broker.postToWebview).mockClear();

      await reload({ sweep: true, sweepLate: true, sweepUntied: true, includeChanged: true });

      expect(errors()).toEqual([]);
      expect(tied.ids('Contact')).toEqual([CONTACT, BY_HAND]);
      expect(report()?.sweeps?.[0]?.result.leftInPlace).toEqual([
        { objectApiName: 'Contact', count: 1 },
        { objectApiName: 'Task', count: 1 },
      ]);
    });

    it('says it in its dry run, and counts neither among what the sweep would delete', async () => {
      await handler.handle(
        buildMsg('frozen:remove:sweep', {
          targetOrgId: TARGET_ORG,
          loadedAt: LAST_WRITE,
          reload: true,
        }),
      );

      const [load] =
        posted<BaseMessage & { payload: { loads: FrozenReloadSweepListing[] } }>(
          'frozen:remove:sweep:response',
        )[0]?.payload.loads ?? [];
      expect(load?.listing.found.map(({ objectApiName, count }) => [objectApiName, count])).toEqual(
        [['Task', 1]],
      );
      expect(load?.listing.leftInPlace).toEqual([
        { objectApiName: 'Contact', count: 1 },
        { objectApiName: 'Task', count: 1 },
      ]);
      expect(tied.deletes).toEqual([]);
    });

    it('is said once, by the sweep of the load it was made under, when the load after it wrote in the same minute', async () => {
      // Run for real: the first load's sweep deleted the contact, and the
      // second's said "where neither the run nor its automation writes:
      // Contact: 1 (left)" of it in the same output.
      const WHILE_THE_NEXT_WROTE = '2026-10-01T10:05:05.000+0000';
      Object.assign(tied.row('Contact', BY_HAND)!, {
        CreatedDate: WHILE_THE_NEXT_WROTE,
        LastModifiedDate: WHILE_THE_NEXT_WROTE,
        SystemModstamp: WHILE_THE_NEXT_WROTE,
      });
      const next = {
        account: id('001', 6),
        first: '2026-10-01T10:05:02.000Z',
        last: '2026-10-01T10:05:20.000Z',
      };
      tied.add('Account', {
        ...tied.row('Account', ACCOUNT)!,
        Id: next.account,
        CreatedDate: '2026-10-01T10:05:20.000+0000',
        LastModifiedDate: '2026-10-01T10:05:20.000+0000',
        SystemModstamp: '2026-10-01T10:05:20.000+0000',
      });
      await new SasReferenceIdMappingStore(sasDir, {
        orgId: TARGET_ORG,
        organizationId: ORGANIZATION,
        now: () => new Date(next.last),
      }).persist(new Map([['Account-000001', next.account]]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
        startedAt: new Date(next.first),
        writtenBetween: { first: next.first, last: next.last },
        // The reload that wrote it deactivated the first load's contact.
        earlier: { settled: [CONTACT], deactivated: [CONTACT] },
        runUserId: USER,
      });

      await reload({ sweep: true });

      expect(errors()).toEqual([]);
      expect(tied.ids('Contact')).toContain(BY_HAND);
      const swept = Object.fromEntries(
        (report()?.sweeps ?? []).map(({ loadedAt, result }) => [loadedAt, result]),
      );
      expect(Object.keys(swept)).toEqual([next.last, LAST_WRITE]);
      expect(swept[next.last].handWork).toEqual([]);
      expect(swept[next.last].leftInPlace).toBeUndefined();
      expect(swept[LAST_WRITE].leftInPlace).toEqual([
        { objectApiName: 'Task', count: 1 },
        { objectApiName: 'Contact', count: 1 },
      ]);
      // The contact that reload deactivated is the first load's own: counted
      // nowhere, where it read as "kept, changed since the load". What the
      // flow made for it goes still.
      expect(swept[LAST_WRITE].objects.map(({ objectApiName }) => objectApiName)).toEqual(['Task']);
      expect(tied.ids('Task')).toEqual([ITS_TASK]);
    });

    it('is taken by the sweep of a removal, which deletes contacts where a reload deactivates them', async () => {
      await handler.handle(
        buildMsg('frozen:remove:sweep', { targetOrgId: TARGET_ORG, loadedAt: LAST_WRITE }),
      );

      const listing = posted<BaseMessage & { payload: { listing: ForgeSweepListing } }>(
        'frozen:remove:sweep:response',
      )[0]?.payload.listing;
      expect(listing?.leftInPlace).toBeUndefined();
      expect(listing?.found.map(({ objectApiName, count }) => [objectApiName, count])).toEqual([
        ['Contact', 1],
        ['Task', 2],
      ]);
    });
  });

  describe('a chain of reloads a few minutes apart, each load’s flow opening a task tied to nothing', () => {
    /**
     * Each reload of the chain, as the target dated it: two minutes after the
     * load, then five after that, as the trap org's chain ran. Each writes its
     * account and contact, and the target's flow opens a task on nothing.
     */
    const RELOADS = [
      { n: 2, first: '2026-10-01T10:07:00.000Z', last: '2026-10-01T10:07:30.000Z' },
      { n: 3, first: '2026-10-01T10:12:00.000Z', last: '2026-10-01T10:12:30.000Z' },
    ] as const;
    /** The task the flow opened as the first load wrote, tied to nothing of it. */
    const FIRST_TASK = id('00T', 11);
    const taskOf = (n: number): string => id('00T', 10 + n);
    let reloaded = 0;

    /** The recorded loads, as the next reload or removal reads them. */
    const recordedLoads = () =>
      new SasReferenceIdMappingStore(sasDir, {
        orgId: TARGET_ORG,
        organizationId: ORGANIZATION,
      }).recordedLoads();

    beforeEach(() => {
      reloaded = 0;
      // The trap org's flow opens its follow-up task on no record.
      tied.rows.set('Task', []);
      tied.add('Task', {
        Id: FIRST_TASK,
        Name: 'Follow-up',
        CreatedById: USER,
        CreatedDate: WITH_IT,
        LastModifiedDate: WITH_IT,
        LastModifiedById: USER,
        SystemModstamp: WITH_IT,
      });
      loaderLoad.mockImplementation(async (options: FrozenLoadOptions) => {
        const { n, first, last } = RELOADS[reloaded++];
        await options.purgeSweep?.first();
        const purged: string[] = [];
        for (const object of ['Contact', 'Account']) {
          const ids = tied.ids(object);
          purged.push(...ids);
          if (ids.length > 0) await tied.conn.sobject(object).destroy(ids);
        }
        if (!options.signal?.aborted) await options.purgeSweep?.afterPurge();
        const at = `${last.slice(0, 19)}.000+0000`;
        const made = (recordId: string, name: string, more = {}) => ({
          Id: recordId,
          Name: name,
          CreatedById: USER,
          CreatedDate: at,
          LastModifiedDate: at,
          LastModifiedById: USER,
          SystemModstamp: at,
          ...more,
        });
        tied.add('Account', made(id('001', n), `Account ${n}`));
        tied.add('Contact', made(id('003', n), `Contact ${n}`, { AccountId: id('001', n) }));
        tied.add('Task', made(taskOf(n), `Follow-up ${n}`));
        const stillToSweep = options.purgeSweep?.stillToSweep?.() ?? [];
        await new SasReferenceIdMappingStore(sasDir, {
          orgId: TARGET_ORG,
          organizationId: ORGANIZATION,
          now: () => new Date(last),
        }).persist(
          new Map([
            ['Account-000001', id('001', n)],
            ['Contact-000001', id('003', n)],
          ]),
          {
            created: [
              { objectApiName: 'Account', referenceIds: ['Account-000001'] },
              { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
            ],
            startedAt: new Date(first),
            writtenBetween: { first, last },
            earlier: {
              settled: purged,
              ...(stillToSweep.length > 0 ? { stillToSweep } : {}),
            },
            runUserId: USER,
          },
        );
        return reloadReport();
      });
    });

    it('takes what the load it replaced left once asked, though the load that replaced it wrote within a quarter of an hour', async () => {
      // Run for real: "--sweep-untied is refused: Another run of this machine
      // wrote to the target in this run's window", the run being the reload
      // that had replaced it two minutes later; the tasks went from 30 to 60.
      await reload({ sweep: true });
      expect(tied.ids('Task')).toEqual([FIRST_TASK, taskOf(2)]);
      expect((await recordedLoads()).find((load) => load.endedAt === LAST_WRITE)).toMatchObject({
        created: [],
      });

      vi.mocked(deps.broker.postToWebview).mockClear();
      await reload({ sweep: true, sweepUntied: true });

      expect(errors()).toEqual([]);
      expect(tied.ids('Task')).toEqual([taskOf(3)]);
      expect(report()?.sweeps).toEqual([
        {
          loadedAt: RELOADS[0].last,
          result: expect.objectContaining({ status: 'success' }),
        },
        {
          loadedAt: LAST_WRITE,
          result: expect.objectContaining({
            status: 'success',
            objects: [expect.objectContaining({ objectApiName: 'Task', deleted: 1 })],
          }),
        },
      ]);
      expect(report()?.status).toBe('completed');
      expect((await recordedLoads()).map((load) => load.endedAt)).toEqual([RELOADS[1].last]);
    });

    it('lists it with the reload’s dry run, its tasks to take, where it listed them refused', async () => {
      await reload({ sweep: true });
      vi.mocked(deps.broker.postToWebview).mockClear();

      await handler.handle(
        buildMsg('frozen:remove:sweep', {
          targetOrgId: TARGET_ORG,
          loadedAt: RELOADS[0].last,
          reload: true,
        }),
      );

      const loads = posted<BaseMessage & { payload: { loads: FrozenReloadSweepListing[] } }>(
        'frozen:remove:sweep:response',
      )[0]?.payload.loads;
      expect(loads?.map((load) => load.loadedAt)).toEqual([RELOADS[0].last, LAST_WRITE]);
      expect(loads?.every((load) => load.listing.untied?.refusal === undefined)).toBe(true);
      expect(loads?.[1]?.listing.untied?.objects).toEqual([{ objectApiName: 'Task', count: 1 }]);
    });

    it('still keeps what is tied to nothing while a run it does not sweep wrote in the window', async () => {
      // A run of another module is none of the loads the reload replaces:
      // whose a task on nothing is cannot be told.
      await reload({ sweep: true });
      handler.setOtherModuleRuns(async () => [
        { ids: [], idsUntold: true, from: Date.parse(LAST_WRITE), to: Date.parse(LAST_WRITE) },
      ]);
      vi.mocked(deps.broker.postToWebview).mockClear();

      await reload({ sweep: true, sweepUntied: true });

      expect(tied.ids('Task')).toEqual(expect.arrayContaining([FIRST_TASK]));
      expect(report()?.status).toBe('partial');
    });

    it('still keeps what is tied to nothing while a load from another sas wrote into the org in the window', async () => {
      // A sas read no load but its own: a second sas's load into the same
      // org, in the window, was no other run, and --sweep-untied took the
      // tasks its flow had opened.
      await reload({ sweep: true });
      const otherSas = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-other-sas-'));
      try {
        recordWriteRun(
          deps,
          {
            action: 'frozen_load',
            module: 'frozen',
            operationId: 'req-other-sas',
            orgId: TARGET_ORG,
            outcome: 'success',
            details: { sas: sasMarkOf(otherSas), startedAt: FIRST_WRITE },
          },
          new Date(LAST_WRITE),
        );
        vi.mocked(deps.broker.postToWebview).mockClear();

        await reload({ sweep: true, sweepUntied: true });

        expect(tied.ids('Task')).toEqual(expect.arrayContaining([FIRST_TASK]));
        expect(report()?.status).toBe('partial');
        expect(
          report()
            ?.sweeps?.find((swept) => swept.loadedAt === LAST_WRITE)
            ?.result.left?.find((left) => left.class === 'untied')?.refusal,
        ).toContain('Another run of this machine wrote to the target');
      } finally {
        fs.rmSync(otherSas, { recursive: true, force: true });
      }
    });

    it.each([
      ['keeps it', 'another sas', () => path.join(sasDir, 'elsewhere'), [FIRST_TASK], 'partial'],
      ['takes it', 'its own sas', () => sasDir, [], 'completed'],
    ] as const)(
      '%s while a load begun in the window, of %s, has no end noted',
      async (_does, _of, folder, kept, status) => {
        // Its entry comes as it ends: a load another terminal was still
        // running, or one killed, was no other run of the window.
        await reload({ sweep: true });
        noteRunBegun(
          {
            action: 'frozen_load',
            orgId: TARGET_ORG,
            operationId: 'req-under-way',
            sas: sasMarkOf(folder()),
          },
          0,
          new Date(FIRST_WRITE),
        );
        vi.mocked(deps.broker.postToWebview).mockClear();

        await reload({ sweep: true, sweepUntied: true });

        expect(tied.ids('Task').filter((id) => id === FIRST_TASK)).toEqual(kept);
        expect(report()?.status).toBe(status);
      },
    );

    it('takes it all the same when the load in the window is one of its own sas, its mapping naming it', async () => {
      await reload({ sweep: true });
      recordWriteRun(
        deps,
        {
          action: 'frozen_load',
          module: 'frozen',
          operationId: 'req-own-sas',
          orgId: TARGET_ORG,
          outcome: 'success',
          details: { sas: sasMarkOf(sasDir), startedAt: FIRST_WRITE },
        },
        new Date(LAST_WRITE),
      );
      vi.mocked(deps.broker.postToWebview).mockClear();

      await reload({ sweep: true, sweepUntied: true });

      expect(tied.ids('Task')).toEqual([taskOf(3)]);
      expect(report()?.status).toBe('completed');
    });

    describe('removed with a sweep once a reload’s sweep left what it was to take', () => {
      const answer = (): FrozenRemovalResult | undefined =>
        posted<BaseMessage & { payload: { result: FrozenRemovalResult } }>(
          'frozen:remove:response',
        )[0]?.payload.result;
      const remove = (payload: Record<string, unknown> = {}) =>
        handler.handle(
          buildMsg('frozen:remove', {
            targetOrgId: TARGET_ORG,
            loadedAt: RELOADS[0].last,
            ...payload,
          }),
        );

      beforeEach(async () => {
        // The reload left the first load's task, unasked: the first load is
        // kept with none of its records for that task.
        await reload({ sweep: true });
        vi.mocked(deps.broker.postToWebview).mockClear();
      });

      it('sweeps the load kept for what its sweep left with the one it removes, and lets it go once that is taken', async () => {
        // Run for real: the removal swept the last load's window alone, and
        // sixty tasks stayed that only a delete by hand took.
        await remove({ sweep: true, sweepUntied: true });

        expect(errors('frozen:remove:error')).toEqual([]);
        expect(tied.ids('Task')).toEqual([]);
        expect(tied.ids('Contact')).toEqual([]);
        expect(answer()).toMatchObject({
          status: 'success',
          sweep: { status: 'success' },
          otherLoadSweeps: [
            {
              loadedAt: LAST_WRITE,
              result: expect.objectContaining({
                status: 'success',
                objects: [expect.objectContaining({ objectApiName: 'Task', deleted: 1 })],
              }),
            },
          ],
        });
        expect((await recordedLoads()).map((load) => load.endedAt)).toEqual([RELOADS[0].last]);
      });

      it('keeps it while its sweep leaves what it was not asked to take', async () => {
        await remove({ sweep: true });

        expect(tied.ids('Task')).toEqual([FIRST_TASK, taskOf(2)]);
        expect(answer()).toMatchObject({
          status: 'success',
          otherLoadSweeps: [
            {
              loadedAt: LAST_WRITE,
              result: expect.objectContaining({
                status: 'success',
                left: [expect.objectContaining({ class: 'untied' })],
              }),
            },
          ],
        });
        expect((await recordedLoads()).find((load) => load.endedAt === LAST_WRITE)).toMatchObject({
          created: [],
        });
      });

      it('says nothing left of what the sweep of the load beside it takes', async () => {
        // A task made late for the first load, as the second one wrote: tied
        // to nothing of the second, whose sweep said it had left it.
        const made = '2026-10-01T10:07:20.000+0000';
        tied.add('Task', {
          Id: id('00T', 20),
          Name: 'Late',
          CreatedById: USER,
          CreatedDate: made,
          LastModifiedDate: made,
          LastModifiedById: USER,
          SystemModstamp: made,
        });
        await new SasReferenceIdMappingStore(sasDir, {
          orgId: TARGET_ORG,
          organizationId: ORGANIZATION,
        }).recordMade(LAST_WRITE, new Set(), new Set([id('00T', 20)]), new Set(), undefined);

        await remove({ sweep: true, sweepLate: true });

        expect(tied.ids('Task')).not.toContain(id('00T', 20));
        expect(answer()?.otherLoadSweeps?.[0]?.result.objects).toEqual([
          expect.objectContaining({ objectApiName: 'Task', deleted: 1 }),
        ]);
        expect(answer()?.sweep?.goneAlong).toBeUndefined();
        expect(answer()?.sweep?.left).toEqual([
          expect.objectContaining({
            class: 'untied',
            objects: [{ objectApiName: 'Task', count: 1 }],
          }),
        ]);
      });

      it('lists what it takes for that load too, before anything is deleted', async () => {
        const deleted = tied.deletes.length;
        await handler.handle(
          buildMsg('frozen:remove:sweep', { targetOrgId: TARGET_ORG, loadedAt: RELOADS[0].last }),
        );

        const answered = posted<
          BaseMessage & {
            payload: {
              loadedAt: string;
              listing: ForgeSweepListing;
              otherLoads?: FrozenReloadSweepListing[];
            };
          }
        >('frozen:remove:sweep:response')[0]?.payload;
        expect(answered?.loadedAt).toBe(RELOADS[0].last);
        expect(answered?.listing.untied?.objects).toEqual([{ objectApiName: 'Task', count: 1 }]);
        expect(answered?.otherLoads).toEqual([
          {
            loadedAt: LAST_WRITE,
            listing: expect.objectContaining({
              untied: { objects: [{ objectApiName: 'Task', count: 1 }] },
            }),
          },
        ]);
        expect(tied.deletes).toHaveLength(deleted);
      });
    });
  });
});
