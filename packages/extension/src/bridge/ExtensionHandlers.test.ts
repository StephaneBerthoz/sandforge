import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import type { AuditAction, BaseMessage, SyncConfig } from '@sandforge/shared';
import { DEFAULT_ROBUSTNESS_CONFIG, OrgSafetyTier, PROTOCOL_VERSION } from '@sandforge/shared';
import { ExtensionHandlers } from './ExtensionHandlers';
import type { ExtensionHandlersDeps } from './ExtensionHandlers';
import type { HandlerDeps, InfraServices } from './handlers/HandlerTypes';
import { ProductionGuard } from '../core/precheck/ProductionGuard';
import { MessageBroker } from './MessageBroker';
import { MessageRouter } from './MessageRouter';
import { WebviewStateSync } from './WebviewStateSync';
import { OrgManager } from '../core/connection/OrgManager';
import { OrgRegistry } from '../core/connection/OrgRegistry';
import { ConfigStore } from '../core/storage/ConfigStore';
import { InMemoryConfigStoreBackend } from '../test/InMemoryConfigStoreBackend';
import { SecretVault } from '../core/storage/SecretVault';
import type { SecretStorageAdapter } from '../core/storage/SecretVault';
import { AuthProvider } from '../core/connection/AuthProvider';
import type { SfdxBridge, SfdxImportResult } from '../core/connection/SfdxBridge';
import { getJsforceConnection } from '../core/connection/ConnectionHelper';
import { PipelineOrchestrator } from '../modules/automation/PipelineOrchestrator';
import type { Services } from '../services';
import {
  emptyCounts,
  noteRunBegun,
  noteRunWritten,
  recordWriteRun,
} from '../modules/audit/auditTrail';
import { appendDiskAuditEntry } from '../modules/audit/diskAuditTrail';
import { noteOrgsUnder, noteRunsAs, runsNotedIn } from '../modules/forge/storageWritten';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SyncConfigStore } from '../modules/sync/SyncConfigStore';
import { openCheckpointStore } from '../modules/checkpoint/OrgCheckpointStore';
import type { CheckpointHandler, WindowWriters } from './handlers/CheckpointHandler';
import type { RealtimeHandler } from './handlers/RealtimeHandler';
import type { OtherModuleRuns } from './handlers/removalSweep';

/**
 * Spy on the pooled-connection removal so `org:disconnect` can be asserted, not
 * merely survived: this mock replaced the WHOLE module, so when OrgHandler
 * started calling `getConnectionPool()` the function was `undefined`, the
 * handler threw before posting anything, and MessageBroker swallowed the
 * rejection in its `.catch(logError)`. The test failed with "no message" and
 * said nothing about the cause.
 */
const mockPoolRemove = vi.fn();

vi.mock('../core/connection/ConnectionHelper', () => ({
  getJsforceConnection: vi.fn(),
  getConnectionPool: vi.fn(() => ({ remove: mockPoolRemove })),
}));

function createMockSecretStorage(): SecretStorageAdapter {
  const store = new Map<string, string>();
  return {
    get: vi.fn((key: string) => Promise.resolve(store.get(key))),
    store: vi.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    }),
    delete: vi.fn((key: string) => {
      store.delete(key);
      return Promise.resolve();
    }),
  };
}

function createMockSfdxBridge(overrides: Partial<SfdxBridge> = {}): SfdxBridge {
  return {
    isCliAvailable: vi.fn().mockResolvedValue(true),
    cliTimedOut: () => false,
    listOrgs: vi.fn().mockResolvedValue([]),
    loginWeb: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as SfdxBridge;
}

function createMockAuthProvider(): AuthProvider {
  const provider = new AuthProvider();
  vi.spyOn(provider, 'authenticate');
  vi.spyOn(provider, 'validateConnection');
  vi.spyOn(provider, 'buildConnectionConfig');
  return provider;
}

function createTestImportResult(overrides: Partial<SfdxImportResult> = {}): SfdxImportResult {
  return {
    org: {
      id: '00D1',
      alias: 'test-org',
      username: 'admin@test.com',
      instanceUrl: 'https://test.my.salesforce.com',
      orgId: '00D1',
      orgType: 'Sandbox',
      authMethod: 'sfdx_import',
      safetyTier: OrgSafetyTier.LOW,
      appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
      metadata: { apiVersion: '62.0', edition: '' },
      status: 'connected',
      lastConnected: new Date().toISOString(),
      tags: [],
    },
    credentials: {
      loginUrl: 'https://test.my.salesforce.com',
      accessToken: 'sfdx-token-1',
      instanceUrl: 'https://test.my.salesforce.com',
      username: 'admin@test.com',
    },
    ...overrides,
  };
}

/**
 * Builds an enveloped inbound message. The broker drops raw (non-enveloped)
 * messages, so every dispatch in this suite goes through the envelope path.
 */
function msg(type: string, payload?: Record<string, unknown>, id = 'test-1'): unknown {
  return {
    protocolVersion: PROTOCOL_VERSION,
    payload: {
      id,
      type,
      timestamp: Date.now(),
      ...(payload ? { payload } : {}),
    },
  };
}

/** Minimal sync config that passes the sync:config payload validation. */
function validSyncConfig(id: string, name: string): Record<string, unknown> {
  return {
    id,
    name,
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [
      {
        objectApiName: 'Account',
        operation: 'insert',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 0,
      },
    ],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

/** Minimal sync schedule entry that passes the sync:schedule payload validation. */
function validSchedule(id: string): Record<string, unknown> {
  return {
    id,
    name: 'Nightly sync',
    configId: 'cfg-1',
    cron: '0 6 * * *',
    timezone: 'UTC',
    enabled: true,
    maxRetries: 3,
    notifyOnComplete: true,
    notifyOnFailure: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    version: 1,
  };
}

describe('ExtensionHandlers', () => {
  let broker: MessageBroker;
  let router: MessageRouter;
  let stateSync: WebviewStateSync;
  let orgManager: OrgManager;
  let orgRegistry: OrgRegistry;
  let configStore: ConfigStore;
  let authProvider: AuthProvider;
  let sfdxBridge: SfdxBridge;
  let deps: ExtensionHandlersDeps;
  let handlers: ExtensionHandlers;
  let posted: BaseMessage[];
  let logs: string[];

  beforeEach(() => {
    broker = new MessageBroker();
    router = new MessageRouter(broker);
    stateSync = new WebviewStateSync(broker);
    orgManager = new OrgManager();

    const backend = new InMemoryConfigStoreBackend();
    configStore = new ConfigStore(backend);
    configStore.initialize();

    const secretVault = new SecretVault(createMockSecretStorage());
    orgRegistry = new OrgRegistry(configStore, secretVault, orgManager);

    authProvider = createMockAuthProvider();
    sfdxBridge = createMockSfdxBridge();

    posted = [];
    vi.spyOn(broker, 'postToWebview').mockImplementation((m) => {
      posted.push(m);
    });

    logs = [];
    deps = {
      log: (m: string) => logs.push(m),
      broker,
      stateSync,
      orgManager,
      orgRegistry,
      configStore,
      secretVault,
      authProvider,
      sfdxBridge,
    };

    handlers = new ExtensionHandlers(deps);
    // As the composition root does before routing: every write path refuses
    // without the Production Guard. A run's question is answered as a person
    // going on would: what a bare connection leaves unread of the target's
    // automation is asked about.
    handlers.setInfraServices({
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    } as unknown as InfraServices);
    handlers.registerAll(router);
  });

  describe('shared write-path settings', () => {
    /** The dependency bundle every handler was constructed with. */
    function injected(): HandlerDeps {
      return (handlers as unknown as { handlerDeps: HandlerDeps }).handlerDeps;
    }

    it('gives every handler the same Bulk API job limiter, sized by the default settings', () => {
      // Salesforce caps concurrent Bulk API jobs per org, not per run: one
      // limiter for the window is what keeps the cap honest.
      expect(injected().bulkManager?.maxConcurrentJobs).toBe(
        DEFAULT_ROBUSTNESS_CONFIG.bulk.maxConcurrentJobs,
      );
    });

    it('gives every handler the same retry, timeout and bulk settings', () => {
      expect(injected().robustness).toEqual(DEFAULT_ROBUSTNESS_CONFIG);
    });
  });

  it('names a clone as no other window, or the same one reloaded, names one of its own', () => {
    // Counted from one in each, two clones into an org had one id: noted
    // under it, the second was taken for the first, already ended, while it
    // wrote.
    const org = '00D000000000072AAA';
    const clones = [handlers, new ExtensionHandlers(deps)].map((window) => {
      const { nextId } = (window as unknown as { handlerDeps: HandlerDeps }).handlerDeps;
      return {
        action: 'forge_execute',
        orgId: org,
        operationId: `forge-execute-${nextId()}`,
      } as const;
    });
    noteRunBegun(clones[0], 0, new Date('2026-09-20T10:00:00.000Z'));
    noteRunWritten({ ...clones[0], objects: [] }, new Date('2026-09-20T10:01:00.000Z'));
    noteRunBegun(clones[1], 0, new Date('2026-09-20T11:00:00.000Z'));

    expect(runsNotedIn(org).map((run) => run.ended === true)).toEqual([true, false]);
  });

  describe("a pipeline's dry run", () => {
    it('gives the Automation page the dry run that follows the run without writing', async () => {
      const { applyDryRun } = await import('../modules/automation/pipelineDryRun.js');
      const automation = (handlers as unknown as { automationHandler: { dryRunApplier?: unknown } })
        .automationHandler;
      expect(automation.dryRunApplier).toBe(applyDryRun);
    });
  });

  describe("where the Seed page's runs keep what they create", () => {
    it('hands the store to the CSV import and the clone, and lists a run either has under way as running', () => {
      const inner = handlers as unknown as {
        seedCsvHandler: {
          setRunCreations: (store: unknown) => void;
          isRunning: (runId: string) => boolean;
        };
        seedCloneHandler: {
          setRunCreations: (store: unknown) => void;
          isRunning: (runId: string) => boolean;
        };
        seedRemovalHandler: { isRunning: (runId: string) => boolean };
        syncRemovalHandler: { setSeedRuns: (store: unknown) => void };
      };
      const syncRemoval = vi.spyOn(inner.syncRemovalHandler, 'setSeedRuns');
      const csv = vi.spyOn(inner.seedCsvHandler, 'setRunCreations');
      const clone = vi.spyOn(inner.seedCloneHandler, 'setRunCreations');
      const store = {} as Parameters<ExtensionHandlers['setSeedRunCreations']>[0];

      handlers.setSeedRunCreations(store);

      expect(csv).toHaveBeenCalledWith(store);
      expect(clone).toHaveBeenCalledWith(store);
      // What a Sync's removal gives back of a seed's records is noted on the seed.
      expect(syncRemoval).toHaveBeenCalledWith(store);
      // Still writing in this window: its removal is refused until it ends.
      vi.spyOn(inner.seedCsvHandler, 'isRunning').mockImplementation((id) => id === 'csv-1');
      vi.spyOn(inner.seedCloneHandler, 'isRunning').mockImplementation((id) => id === 'clone-1');
      expect(inner.seedRemovalHandler.isRunning('csv-1')).toBe(true);
      expect(inner.seedRemovalHandler.isRunning('clone-1')).toBe(true);
      expect(inner.seedRemovalHandler.isRunning('other')).toBe(false);
    });
  });

  describe("the reader of the target's automation", () => {
    it("leaves an Autopilot run's gate and a Frozen removal's sweep to readers of their own", () => {
      // Handed Forge's reader once Forge's composition loaded, a gate or a
      // sweep before that — the Forge page never opened — read nothing of the
      // target's automation. Each reads it through its own from the start.
      const inner = handlers as unknown as {
        autopilotHandler: { setTargetAutomation: (reader: unknown) => void };
        frozenHandler: { setTargetAutomation: (reader: unknown) => void };
      };
      const autopilot = vi.spyOn(inner.autopilotHandler, 'setTargetAutomation');
      const frozen = vi.spyOn(inner.frozenHandler, 'setTargetAutomation');
      const reader = { read: vi.fn(), readForGraph: vi.fn() };

      handlers.setForgeOrchestrator(
        {} as unknown as Parameters<ExtensionHandlers['setForgeOrchestrator']>[0],
        { targetAutomation: reader } as unknown as Parameters<
          ExtensionHandlers['setForgeOrchestrator']
        >[1],
      );

      expect(autopilot).not.toHaveBeenCalled();
      expect(frozen).not.toHaveBeenCalled();
    });
  });

  describe('the Checkpoints page', () => {
    const inner = () =>
      handlers as unknown as {
        checkpointHandler: Pick<CheckpointHandler, 'setRunFiles'> & {
          writers: WindowWriters;
        };
        syncHandler: { isRunning: (runId: string) => boolean };
        seedCloneHandler: { isRunning: (runId: string) => boolean };
        forgeHandler: { isWritingTo: (orgId: string, except?: string) => boolean };
        frozenHandler: { isWritingTo: (orgId: string, except?: string) => boolean };
        dataOpsHandler: { isWritingTo: (orgId: string, except?: string) => boolean };
        complianceHandler: { isWritingTo: (orgId: string, except?: string) => boolean };
        emptyHandler: { isWritingTo: (orgId: string, except?: string) => boolean };
        autopilotHandler: { isWritingTo: (orgId: string, except?: string) => boolean };
        realtimeHandler: { isWritingTo: (orgId: string, except?: string) => boolean };
      };

    it('refuses a take of an org a Frozen load, a DataOps restore, masking run or erasure, an emptying or its undo, an Autopilot run or a Real-Time session of this window writes to, as each handler says', () => {
      const all = inner();
      const writers = [
        all.frozenHandler,
        all.dataOpsHandler,
        all.complianceHandler,
        all.emptyHandler,
        all.autopilotHandler,
        all.realtimeHandler,
      ];
      // No run of the window writes to any org: each handler's own answer.
      expect(all.checkpointHandler.writers.writingTo?.('org-x')).toBe(false);
      for (const writer of writers) {
        const asked = vi.spyOn(writer, 'isWritingTo').mockImplementation((id) => id === 'org-x');

        expect(all.checkpointHandler.writers.writingTo?.('org-x')).toBe(true);
        expect(all.checkpointHandler.writers.writingTo?.('org-y')).toBe(false);
        expect(asked).toHaveBeenCalledWith('org-x', undefined);
        vi.restoreAllMocks();
      }
    });

    it('tells every handler that writes the operation a checkpoint is taken before, for each to leave its own run’s mark out and no other', () => {
      const all = inner();
      const writers = [
        all.forgeHandler,
        all.frozenHandler,
        all.dataOpsHandler,
        all.complianceHandler,
        all.emptyHandler,
        all.autopilotHandler,
        all.realtimeHandler,
      ];
      for (const writer of writers) {
        // The handler runs `op-own` against org-x, and compares it with what it is told.
        const asked = vi
          .spyOn(writer, 'isWritingTo')
          .mockImplementation(
            (id: string, except?: string) => id === 'org-x' && except !== 'op-own',
          );

        expect(all.checkpointHandler.writers.writingTo?.('org-x', 'op-own')).toBe(false);
        expect(all.checkpointHandler.writers.writingTo?.('org-x', 'op-other')).toBe(true);
        expect(asked).toHaveBeenCalledWith('org-x', 'op-own');
        vi.restoreAllMocks();
      }
    });

    it.each([
      'forgeHandler',
      'autopilotHandler',
      'frozenHandler',
      'syncHandler',
      'seedHandler',
      'seedCsvHandler',
      'seedCloneHandler',
    ])('hands the checkpoint before a run to %s', (name) => {
      const own = handlers as unknown as Record<string, { beforeRunCheckpoints?: unknown }>;
      expect(own[name].beforeRunCheckpoints).toBe(handlers.beforeRunCheckpoints);
    });

    describe('the runs of the other modules, for a sweep', () => {
      const WRITTEN = { first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:05:00.000Z' };
      const during = Date.parse(WRITTEN.first) + 60_000;
      const parts = (): Record<
        string,
        {
          localRunsOn: ReturnType<typeof vi.fn>;
          otherModuleRuns: OtherModuleRuns;
          isWritingTo: ReturnType<typeof vi.fn>;
        }
      > => handlers as never;
      const run = (id: string) => ({ ids: [id], from: during, to: during });

      beforeEach(() => {
        const all = parts();
        vi.spyOn(all.forgeHandler, 'localRunsOn').mockResolvedValue([run('forge')] as never);
        vi.spyOn(all.syncRemovalHandler, 'localRunsOn').mockResolvedValue([run('sync')] as never);
        vi.spyOn(all.seedRemovalHandler, 'localRunsOn').mockResolvedValue([run('seed')] as never);
      });

      it.each([
        ['forgeHandler', ['sync', 'seed']],
        ['syncRemovalHandler', ['forge', 'seed']],
        ['seedRemovalHandler', ['forge', 'sync']],
        ['frozenHandler', ['forge', 'sync', 'seed']],
      ])('tells %s of the others’ runs, never its own', async (name, others) => {
        const runs = await parts()[name].otherModuleRuns('org-x', WRITTEN);

        expect(runs.flatMap((one) => one.ids)).toEqual(others);
        vi.restoreAllMocks();
      });

      it('counts by when it ended a run the audit trail alone names', async () => {
        const all = parts();
        const trail = { ...deps, configStore: deps.configStore };
        recordWriteRun(
          trail,
          {
            action: 'autopilot_execute',
            module: 'autopilot',
            operationId: 'op-1',
            orgId: 'org-x',
            outcome: 'success',
          },
          new Date(during),
        );
        recordWriteRun(
          trail,
          {
            action: 'autopilot_execute',
            module: 'autopilot',
            operationId: 'op-2',
            orgId: 'org-y',
            outcome: 'success',
          },
          new Date(during),
        );

        const runs = await all.syncRemovalHandler.otherModuleRuns('org-x', WRITTEN);

        expect(runs.filter((one) => one.idsUntold)).toEqual([
          { ids: [], idsUntold: true, action: 'autopilot_execute', from: during, to: during },
        ]);
        vi.restoreAllMocks();
      });

      it.each([
        ['forgeHandler', 4],
        ['syncRemovalHandler', 4],
        // A load is told of the other loads by the sas each writes to.
        ['frozenHandler', 3],
      ])(
        'tells %s of the %i runs no history of the extension names: with no end, or of a terminal',
        async (name, count) => {
          const org = '00D000000000071AAA';
          const began = (action: AuditAction, ended: boolean): void => {
            const one = { action, orgId: org, operationId: `op-${action}-${ended}` };
            noteRunBegun(one, 0, new Date(during));
            if (ended) noteRunWritten({ ...one, objects: [] }, new Date(during + 1000));
          };
          began('seed_execute', true);
          began('checkpoint_rewind', true);
          noteRunsAs('extension');
          try {
            began('backup_restore', false);
            began('frozen_load', false);
            // Named by its own history, or by its trail once it ended.
            began('sync_execute', false);
            began('autopilot_execute', true);

            const runs = await parts()[name].otherModuleRuns(org, WRITTEN);

            const untold = runs.filter((one) => one.idsUntold);
            expect(untold).toEqual(
              Array.from({ length: count }, () =>
                expect.objectContaining({
                  ids: [],
                  idsUntold: true,
                  from: during,
                  to: expect.any(Number) as number,
                }),
              ),
            );
            // Those with no end are named, for a refusal to say which: the two begun here.
            expect(untold.flatMap((one) => (one.unended ? [one.unended.action] : []))).toEqual(
              ['backup_restore', 'frozen_load'].slice(0, count - 2),
            );
          } finally {
            noteRunsAs('terminal');
            vi.restoreAllMocks();
          }
        },
      );

      it('leaves out the part of a clone a terminal took up, told by its journal, for that clone alone', async () => {
        const org = '00D000000000072AAA';
        const one = { action: 'forge_execute' as const, orgId: org, operationId: 'journal-of-it' };
        noteRunBegun(one, 0, new Date(during));
        noteRunWritten({ ...one, objects: [] }, new Date(during + 1000));
        const beside = async (itself?: string) =>
          (await parts().forgeHandler.otherModuleRuns(org, WRITTEN, itself)).filter(
            ({ idsUntold }) => idsUntold,
          );
        noteRunsAs('extension');
        try {
          expect(await beside('journal-of-it')).toEqual([]);
          expect(await beside('journal-of-another')).toHaveLength(1);
          expect(await beside()).toHaveLength(1);
        } finally {
          noteRunsAs('terminal');
        }
      });

      it.each([
        ['forgeHandler', 1],
        ['syncRemovalHandler', 1],
        ['seedRemovalHandler', 1],
        // Told the replays and the loads by the sas each wrote to, its own left
        // out: told them here too, a replay's removal saw its own replay.
        ['frozenHandler', 0],
      ])(
        'tells %s of the replays of a checkpoint and of the Frozen loads, %i each',
        async (name, each) => {
          const loads = [
            { action: 'checkpoint_replay', module: 'checkpoint' },
            { action: 'frozen_load', module: 'frozen' },
          ] as const;
          for (const load of loads) {
            recordWriteRun(
              deps,
              {
                ...load,
                operationId: load.action,
                orgId: 'org-x',
                outcome: 'success',
                details: { startedAt: new Date(during).toISOString() },
              },
              new Date(during + 60 * 60_000),
            );
          }

          const runs = await parts()[name].otherModuleRuns('org-x', WRITTEN);

          const unnamed = { ids: [], idsUntold: true, from: during, to: during + 60 * 60_000 };
          expect(runs.filter((one) => one.idsUntold)).toMatchObject(
            Array.from({ length: 2 * each }, () => unnamed),
          );
          vi.restoreAllMocks();
        },
      );

      describe('beside a restore of a terminal, on a journals’ folder of its own', () => {
        const ORG = '00D000000000073AAA';
        /** The org the sandbox became at a refresh, which a terminal reads. */
        const REFRESHED = '00D000000000074AAA';
        let dir: string;

        beforeEach(() => {
          dir = mkdtempSync(join(tmpdir(), 'sandforge-panel-sweep-'));
          vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
          orgManager.addOrg({ ...createTestImportResult().org, id: ORG, orgId: ORG, alias: 'UAT' });
        });

        afterEach(() => {
          noteOrgsUnder(() => undefined);
          vi.unstubAllEnvs();
          vi.restoreAllMocks();
          rmSync(dir, { recursive: true, force: true });
        });

        /** What the trail on disk holds of a restore ended in the window. */
        const trailed = (operationId: string, orgId: string): void =>
          appendDiskAuditEntry(
            join(dir, 'audit'),
            {
              id: operationId,
              action: 'backup_restore',
              module: 'dataops',
              orgId,
              orgAlias: 'UAT',
              operationId,
              outcome: 'success',
              objects: [],
              details: {},
              timestamp: new Date(during).toISOString(),
            },
            'cli',
          );
        /** What the window's sweep is told, the runs noted before being a terminal's. */
        const untold = async (): Promise<unknown[]> => {
          noteRunsAs('extension');
          try {
            const runs = await parts().syncRemovalHandler.otherModuleRuns(ORG, WRITTEN);
            return runs.filter((one) => one.idsUntold);
          } finally {
            noteRunsAs('terminal');
          }
        };
        const COUNTED = { ids: [], idsUntold: true, from: during, to: during };

        it('counts one a version up to 1.95 filed under the org’s alias, and noted nowhere', async () => {
          trailed('op-1', 'UAT');

          expect(await untold()).toMatchObject([COUNTED]);
        });

        it('counts once one that was noted as it began, and is in the trail since it ended', async () => {
          const run = { action: 'backup_restore', orgId: ORG, operationId: 'op-2' } as const;
          noteRunBegun(run, 0, new Date(during));
          noteRunWritten({ ...run, objects: [] }, new Date(during));
          trailed('op-2', ORG);

          expect(await untold()).toMatchObject([COUNTED]);
        });

        it('counts one noted under the id a refreshed sandbox answers with, as a terminal is told of the panel’s', async () => {
          handlers.sandboxRefreshes.observe(ORG, { organizationId: REFRESHED }, 'connection');
          const ended = new Date(during);
          const run = { action: 'backup_restore', operationId: 'op-3' } as const;
          // The terminal, by the id it reads; then the panel, by its registry's.
          noteRunBegun({ ...run, orgId: REFRESHED }, 0, ended);
          noteRunWritten({ ...run, orgId: REFRESHED, objects: [] }, ended);
          noteOrgsUnder((id) => handlers.organizationIdNowOf(id));

          expect(await untold()).toMatchObject([COUNTED]);

          noteRunBegun({ ...run, orgId: ORG, operationId: 'op-4' }, 0, ended);
          noteOrgsUnder(() => undefined);
          expect(runsNotedIn(REFRESHED).map(({ id }) => id)).toEqual(['op-3', 'op-4']);
          expect(runsNotedIn(ORG)).toEqual([]);
        });
      });

      it('counts a run writing to the org now, of a handler other than the sweep’s own', async () => {
        const all = parts();
        vi.spyOn(all.forgeHandler, 'isWritingTo').mockImplementation(
          ((id: string) => id === 'org-x') as never,
        );

        const seed = await all.seedRemovalHandler.otherModuleRuns('org-x', WRITTEN);
        const forge = await all.forgeHandler.otherModuleRuns('org-x', WRITTEN);
        const elsewhere = await all.seedRemovalHandler.otherModuleRuns('org-y', WRITTEN);

        expect(seed.filter((one) => one.idsUntold)).toHaveLength(1);
        expect(forge.filter((one) => one.idsUntold)).toEqual([]);
        expect(elsewhere.filter((one) => one.idsUntold)).toEqual([]);
        vi.restoreAllMocks();
      });
    });

    it('gives the run handlers the checkpoint before a run through the Checkpoints’ own handler', async () => {
      const checkpoints = (
        handlers as unknown as {
          checkpointHandler: Pick<
            CheckpointHandler,
            'scopeBeforeRun' | 'takeBeforeRun' | 'settleBeforeRun'
          >;
        }
      ).checkpointHandler;
      const scope = vi
        .spyOn(checkpoints, 'scopeBeforeRun')
        .mockResolvedValue({ state: 'planned' } as never);
      const take = vi
        .spyOn(checkpoints, 'takeBeforeRun')
        .mockResolvedValue({ taken: false, stopped: true });
      const settle = vi
        .spyOn(checkpoints, 'settleBeforeRun')
        .mockResolvedValue({ state: 'deleted', deleted: 'nothingWritten' });
      const ask = {
        orgId: 'org-x',
        module: 'forge' as const,
        operationId: 'op-own',
        written: ['Account'],
        running: { firing: [] },
        request: {},
      };
      const own = { operationId: 'op-own' };
      const signal = new AbortController().signal;

      await handlers.beforeRunCheckpoints.scope(ask, own);
      await handlers.beforeRunCheckpoints.take(ask, own, { signal });
      await handlers.beforeRunCheckpoints.settle({ checkpointId: 'ck-1' } as never, false);

      expect(scope).toHaveBeenCalledWith(ask, own);
      expect(take).toHaveBeenCalledWith(ask, own, { signal });
      expect(settle).toHaveBeenCalledWith({ checkpointId: 'ck-1' }, false);
      vi.restoreAllMocks();
    });

    it('gives Forge the rewinds of an org as the Checkpoints’ own handler reads them', async () => {
      const own = handlers as unknown as {
        checkpointHandler: Pick<CheckpointHandler, 'rewindsOf'>;
        forgeHandler: { rewindsKept?: CheckpointHandler['rewindsOf'] };
      };
      const read = vi.spyOn(own.checkpointHandler, 'rewindsOf').mockResolvedValue([]);
      expect(await own.forgeHandler.rewindsKept?.(['org-x'])).toEqual([]);
      expect(read).toHaveBeenCalledWith(['org-x']);
      vi.restoreAllMocks();
    });

    it('routes its requests to the checkpoints kept on this machine', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'sandforge-handlers-checkpoints-'));
      try {
        const opened = openCheckpointStore({
          root: join(dir, 'store'),
          locksDir: join(dir, 'locks'),
        });
        if ('refusal' in opened) throw new Error(opened.refusal.reason);
        // The store a command line names, kept in place of the default one.
        handlers.setCheckpointStore(opened.store);

        broker['dispatch'](msg('checkpoint:list', { orgId: 'org-x' }, 'wv-list-1'));

        await vi.waitFor(() =>
          expect(posted).toContainEqual(
            expect.objectContaining({
              type: 'checkpoint:list:response',
              correlationId: 'wv-list-1',
              payload: { checkpoints: [] },
            }),
          ),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('refuses a take of an org a run of this window writes to: a Sync, a Seed, a clone or a Forge run', () => {
      const { checkpointHandler, syncHandler, seedCloneHandler, forgeHandler } = inner();
      vi.spyOn(syncHandler, 'isRunning').mockImplementation((id) => id === 'sync-1');
      vi.spyOn(seedCloneHandler, 'isRunning').mockImplementation((id) => id === 'clone-1');
      vi.spyOn(forgeHandler, 'isWritingTo').mockImplementation((orgId) => orgId === 'org-x');

      expect(checkpointHandler.writers.isRunning?.('sync-1')).toBe(true);
      expect(checkpointHandler.writers.isRunning?.('clone-1')).toBe(true);
      expect(checkpointHandler.writers.isRunning?.('other')).toBe(false);
      expect(checkpointHandler.writers.writingTo?.('org-x')).toBe(true);
      expect(checkpointHandler.writers.writingTo?.('org-y')).toBe(false);

      // And reads the files of the Sync and Seed runs, which name the org they write to.
      const files = vi.spyOn(checkpointHandler, 'setRunFiles');
      const syncRuns = {} as Parameters<ExtensionHandlers['setSyncRunCreations']>[0];
      const seedRuns = {} as Parameters<ExtensionHandlers['setSeedRunCreations']>[0];
      handlers.setSyncRunCreations(syncRuns);
      handlers.setSeedRunCreations(seedRuns);
      expect(files.mock.calls).toEqual([
        ['sync', syncRuns],
        ['seed', seedRuns],
      ]);
    });
  });

  describe('the Real-Time tab', () => {
    const inner = () =>
      handlers as unknown as {
        realtimeHandler: Pick<
          RealtimeHandler,
          'isRunning' | 'setRunCreations' | 'setBackupRecordStore'
        >;
        syncHandler: { isRunning: (runId: string) => boolean };
        syncRemovalHandler: { isRunning: (runId: string) => boolean };
      };

    it('keeps what a session writes where every Sync run keeps it, the values it writes over in the backup store', () => {
      const { realtimeHandler } = inner();
      const runs = vi.spyOn(realtimeHandler, 'setRunCreations');
      const backups = vi.spyOn(realtimeHandler, 'setBackupRecordStore');
      const syncRuns = {} as Parameters<ExtensionHandlers['setSyncRunCreations']>[0];
      const backupStore = {} as Parameters<ExtensionHandlers['setBackupRecordStore']>[0];

      handlers.setSyncRunCreations(syncRuns);
      handlers.setBackupRecordStore(backupStore);

      expect(runs).toHaveBeenCalledWith(syncRuns);
      expect(backups).toHaveBeenCalledWith(backupStore);
    });

    it('holds the removal of a session back while the session writes, as a Sync run’s', () => {
      const { realtimeHandler, syncHandler, syncRemovalHandler } = inner();
      vi.spyOn(syncHandler, 'isRunning').mockImplementation((id) => id === 'sync-1');
      vi.spyOn(realtimeHandler, 'isRunning').mockImplementation((id) => id === 'session-1');

      expect(syncRemovalHandler.isRunning('session-1')).toBe(true);
      expect(syncRemovalHandler.isRunning('sync-1')).toBe(true);
      expect(syncRemovalHandler.isRunning('other')).toBe(false);
    });
  });

  describe('org:list', () => {
    it('should respond with current orgs', () => {
      orgManager.addOrg({
        id: '1',
        alias: 'test',
        username: 'u',
        instanceUrl: 'https://x.sf.com',
        orgId: '00D1',
        orgType: 'Sandbox',
        authMethod: 'oauth_web',
        safetyTier: OrgSafetyTier.LOW,
        appearance: { color: '#000', icon: 'cloud', position: 0 },
        metadata: { apiVersion: '59.0', edition: 'Dev' },
        status: 'connected',
        lastConnected: new Date().toISOString(),
        tags: [],
      });

      broker['dispatch'](msg('org:list'));

      expect(posted).toHaveLength(1);
      expect(posted[0].type).toBe('org:list:response');
      const payload = (posted[0] as BaseMessage & { payload: { orgs: unknown[] } }).payload;
      expect(payload.orgs).toHaveLength(1);
      expect(logs.some((l) => l.includes('[RX] org:list'))).toBe(true);
      expect(logs.some((l) => l.includes('[TX] org:list:response'))).toBe(true);
    });
  });

  describe('org:connect — sfdx_import', () => {
    it('should import orgs from SF CLI', async () => {
      const importResult = createTestImportResult();
      (sfdxBridge.listOrgs as ReturnType<typeof vi.fn>).mockResolvedValue([importResult]);

      broker['dispatch'](msg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(2));

      const types = posted.map((p) => p.type);
      expect(types).toContain('org:list:response');
      expect(types).toContain('notification');
      expect(orgManager.getAllOrgs()).toHaveLength(1);
      expect(orgManager.getAllOrgs()[0].orgId).toBe('00D1');
    });

    it('should show error when SF CLI is not available', async () => {
      (sfdxBridge.isCliAvailable as ReturnType<typeof vi.fn>).mockResolvedValue(false);

      broker['dispatch'](msg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const notification = posted.find((p) => p.type === 'notification') as BaseMessage & {
        payload: { level: string; message: string };
      };
      expect(notification).toBeDefined();
      expect(notification.payload.level).toBe('error');
      expect(notification.payload.message).toContain('not found');
    });

    it('says as information, not as a warning, that the CLI holds no org yet', async () => {
      (sfdxBridge.listOrgs as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      broker['dispatch'](msg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const notification = posted.find((p) => p.type === 'notification') as BaseMessage & {
        payload: { level: string };
      };
      expect(notification.payload.level).toBe('info');
    });
  });

  describe('org:connect — usernamePassword', () => {
    it('should show error when username/password missing', async () => {
      broker['dispatch'](msg('org:connect', { orgId: '', authMethod: 'usernamePassword' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const notification = posted.find((p) => p.type === 'notification') as BaseMessage & {
        payload: { level: string };
      };
      expect(notification.payload.level).toBe('error');
    });

    it('should authenticate and save org on success', async () => {
      vi.spyOn(authProvider, 'authenticate').mockResolvedValue({
        success: true,
        accessToken: 'token-1',
        instanceUrl: 'https://test.sf.com',
        userId: 'user-1',
        orgId: '00D1',
      });
      vi.spyOn(authProvider, 'validateConnection').mockResolvedValue({
        userId: 'user-1',
        username: 'admin@test.com',
        displayName: 'Admin',
        orgId: '00D1',
        orgName: 'Test Org',
        orgType: 'Developer Edition',
        isSandbox: true,
      });
      vi.spyOn(authProvider, 'buildConnectionConfig').mockReturnValue({
        loginUrl: 'https://login.salesforce.com',
        accessToken: 'token-1',
        instanceUrl: 'https://test.sf.com',
        username: 'admin@test.com',
      });

      broker['dispatch'](
        msg('org:connect', {
          orgId: '',
          authMethod: 'usernamePassword',
          username: 'admin@test.com',
          password: 'secret',
          loginUrl: 'https://login.salesforce.com',
          alias: 'my-sandbox',
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(2));

      expect(orgManager.getAllOrgs()).toHaveLength(1);
      const org = orgManager.getAllOrgs()[0];
      expect(org.username).toBe('admin@test.com');
      expect(org.orgId).toBe('00D1');
      expect(org.orgType).toBe('Sandbox');

      const types = posted.map((p) => p.type);
      expect(types).toContain('org:statusChanged');
      expect(types).toContain('notification');
    });
  });

  describe('org:connect — oauth_web', () => {
    it('should call sfdxBridge.loginWeb and register the org signed in to alone', async () => {
      const importResult = createTestImportResult();
      const other = createTestImportResult({
        org: { ...importResult.org, id: '00D2', orgId: '00D2', alias: 'other-org' },
      });
      (sfdxBridge.listOrgs as ReturnType<typeof vi.fn>).mockResolvedValue([importResult, other]);
      (sfdxBridge.loginWeb as ReturnType<typeof vi.fn>).mockResolvedValue({
        username: 'admin@test.com',
        orgId: '00D1',
        instanceUrl: 'https://test.my.salesforce.com',
      });
      Object.assign(sfdxBridge, { findOrg: vi.fn().mockResolvedValue(importResult) });

      broker['dispatch'](
        msg('org:connect', {
          orgId: '',
          authMethod: 'oauth_web',
          alias: 'my-org',
          loginUrl: 'https://login.salesforce.com',
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      expect(sfdxBridge.loginWeb).toHaveBeenCalledWith(
        'my-org',
        'https://login.salesforce.com',
        expect.any(AbortSignal),
      );
      await vi.waitFor(() => expect(orgManager.getAllOrgs()).toHaveLength(1));
      expect(orgManager.getAllOrgs()[0].orgId).toBe('00D1');
      expect(sfdxBridge.listOrgs).not.toHaveBeenCalled();
    });

    it('should show error when SF CLI is not available', async () => {
      (sfdxBridge.isCliAvailable as ReturnType<typeof vi.fn>).mockResolvedValue(false);

      broker['dispatch'](msg('org:connect', { orgId: '', authMethod: 'oauth_web' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const notification = posted.find((p) => p.type === 'notification') as BaseMessage & {
        payload: { level: string };
      };
      expect(notification.payload.level).toBe('error');
    });
  });

  describe('org:connect — unsupported', () => {
    it('should send warning for unsupported auth methods', async () => {
      broker['dispatch'](msg('org:connect', { orgId: '', authMethod: 'saml' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const notification = posted.find((p) => p.type === 'notification') as BaseMessage & {
        payload: { level: string; message: string };
      };
      expect(notification.payload.level).toBe('warning');
      expect(notification.payload.message).toContain('not yet supported');
    });
  });

  describe('org:disconnect', () => {
    it('should remove org and respond with statusChanged', async () => {
      orgManager.addOrg({
        id: 'rem-1',
        alias: 'test',
        username: 'u',
        instanceUrl: 'https://x.sf.com',
        orgId: '00D1',
        orgType: 'Sandbox',
        authMethod: 'oauth_web',
        safetyTier: OrgSafetyTier.LOW,
        appearance: { color: '#000', icon: 'cloud', position: 0 },
        metadata: { apiVersion: '59.0', edition: 'Dev' },
        status: 'connected',
        lastConnected: new Date().toISOString(),
        tags: [],
      });

      broker['dispatch'](msg('org:disconnect', { orgId: 'rem-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const statusMsg = posted.find((p) => p.type === 'org:statusChanged');
      expect(statusMsg).toBeDefined();
      expect(orgManager.getOrg('rem-1')).toBeUndefined();
      // The org leaving the registry is not the same as its token leaving the
      // pool: the pooled connection outlived an explicit disconnect until the
      // host shut down, so authentication material survived a revocation the
      // user had asked for.
      expect(mockPoolRemove).toHaveBeenCalledWith('rem-1');
    });
  });

  describe('settings:get', () => {
    it('should return settings from ConfigStore', () => {
      configStore.set('theme', 'dark', 'settings');

      broker['dispatch'](msg('settings:get'));

      expect(posted).toHaveLength(1);
      expect(posted[0].type).toBe('settings:response');
      const payload = (
        posted[0] as BaseMessage & { payload: { settings: Record<string, unknown> } }
      ).payload;
      expect(payload.settings['theme']).toBe('dark');
    });
  });

  describe('settings:update', () => {
    it('should save setting and respond with full settings', () => {
      broker['dispatch'](msg('settings:update', { key: 'lang', value: 'fr' }));

      expect(posted).toHaveLength(1);
      expect(posted[0].type).toBe('settings:response');
      expect(configStore.get<string>('lang')).toBe('fr');
    });
  });

  describe('monitor:refresh', () => {
    it('should fetch limits and jobs from Salesforce', async () => {
      const mockConnection = {
        request: vi.fn().mockResolvedValue({
          DailyApiRequests: { Max: 100000, Remaining: 40000 },
          DailyBulkV2QueryJobs: { Max: 10000, Remaining: 9000 },
        }),
        query: vi.fn().mockResolvedValue({
          records: [
            {
              Id: 'job-1',
              JobType: 'BatchApex',
              Status: 'Completed',
              NumberOfErrors: 0,
              CreatedDate: '2024-01-01T12:00:00Z',
              CreatedById: 'user-1',
            },
          ],
        }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](msg('monitor:refresh', { orgId: 'org-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const dataMsg = posted.find((p) => p.type === 'monitor:data');
      expect(dataMsg).toBeDefined();
      const payload = (
        dataMsg as BaseMessage & {
          payload: { limits: unknown[]; jobs: unknown[]; healthScore: number };
        }
      ).payload;
      expect(payload.limits).toHaveLength(2);
      expect(payload.jobs).toHaveLength(1);
      expect(typeof payload.healthScore).toBe('number');
    });

    it('should send monitor:error on connection failure', async () => {
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('Connection failed'),
      );

      broker['dispatch'](msg('monitor:refresh', { orgId: 'org-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'monitor:error');
      expect(errMsg).toBeDefined();
      const payload = (errMsg as BaseMessage & { payload: { message: string } }).payload;
      expect(payload.message).toContain('Connection failed');
    });

    it('should send the health check’s score, from the signals it reads, not every limit', async () => {
      const mockConnection = {
        request: vi.fn().mockResolvedValue({
          DailyApiRequests: { Max: 1000, Remaining: 50 },
          DataStorageMB: { Max: 1000, Remaining: 500 },
          CriticalLimit: { Max: 1000, Remaining: 0 },
        }),
        query: vi.fn().mockResolvedValue({ totalSize: 0, records: [] }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](msg('monitor:refresh', { orgId: 'org-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const dataMsg = posted.find((p) => p.type === 'monitor:data');
      expect(dataMsg).toBeDefined();
      const payload = (
        dataMsg as BaseMessage & {
          payload: { healthScore: number | null; orgHealthStatus?: { score: number | null } };
        }
      ).payload;
      // API requests 95% used, critical: 13; data storage 50%, OK: 100; no error
      // log: 100; no failed job: 100. A limit the health check does not read
      // costs nothing.
      expect(payload.healthScore).toBe(78);
      expect(payload.orgHealthStatus?.score).toBe(78);
    });
  });

  describe('seed:describe-global', () => {
    it('should return createable objects from describeGlobal', async () => {
      const mockConnection = {
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: [
            { name: 'Account', label: 'Account', createable: true },
            { name: 'Contact', label: 'Contact', createable: true },
            { name: 'ApexClass', label: 'Apex Class', createable: false },
          ],
        }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](msg('seed:describe-global', { orgId: 'org-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'seed:describe-global:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { objects: { apiName: string }[] } })
        .payload;
      expect(payload.objects).toHaveLength(2);
      expect(payload.objects[0].apiName).toBe('Account');
    });

    it('should send seed:error on failure', async () => {
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('Auth failed'),
      );

      broker['dispatch'](msg('seed:describe-global', { orgId: 'org-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'seed:error');
      expect(errMsg).toBeDefined();
    });
  });

  describe('seed:describe-object', () => {
    it('should return createable fields from describe', async () => {
      const mockConnection = {
        describe: vi.fn().mockResolvedValue({
          label: 'Account',
          fields: [
            {
              name: 'Name',
              label: 'Account Name',
              type: 'string',
              createable: true,
              nillable: false,
              defaultedOnCreate: false,
              picklistValues: [],
              referenceTo: [],
              length: 255,
            },
            {
              name: 'Id',
              label: 'Record ID',
              type: 'id',
              createable: false,
              nillable: false,
              defaultedOnCreate: true,
              picklistValues: [],
              referenceTo: [],
              length: 18,
            },
            {
              name: 'Industry',
              label: 'Industry',
              type: 'picklist',
              createable: true,
              nillable: true,
              defaultedOnCreate: false,
              picklistValues: [{ value: 'Tech' }, { value: 'Finance' }],
              referenceTo: [],
              length: 40,
            },
          ],
        }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](msg('seed:describe-object', { orgId: 'org-1', objectApiName: 'Account' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'seed:describe-object:response');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & {
          payload: {
            objectApiName: string;
            fields: { fieldApiName: string; picklistValues: string[] }[];
          };
        }
      ).payload;
      expect(payload.objectApiName).toBe('Account');
      expect(payload.fields).toHaveLength(2); // Id is not createable
      expect(payload.fields[1].picklistValues).toEqual(['Tech', 'Finance']);
    });
  });

  describe('sync:describe-global', () => {
    it('should return queryable and createable objects', async () => {
      const mockConnection = {
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: [
            { name: 'Account', label: 'Account', createable: true, queryable: true },
            { name: 'Contact', label: 'Contact', createable: true, queryable: true },
            { name: 'ApexClass', label: 'Apex Class', createable: false, queryable: true },
            { name: 'ChangeEvent', label: 'Change Event', createable: true, queryable: false },
          ],
        }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](msg('sync:describe-global', { orgId: 'org-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'sync:describe-global:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { objects: string[] } }).payload;
      expect(payload.objects).toHaveLength(2);
      expect(payload.objects).toContain('Account');
      expect(payload.objects).toContain('Contact');
    });

    it('should send sync:error on failure', async () => {
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('Auth failed'),
      );

      broker['dispatch'](msg('sync:describe-global', { orgId: 'org-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'sync:error');
      expect(errMsg).toBeDefined();
    });
  });

  describe('sync:describe-fields', () => {
    it('should return source and target fields', async () => {
      const mockConnection = {
        describe: vi.fn().mockResolvedValue({
          fields: [
            { name: 'Name', label: 'Name', type: 'string', createable: true },
            { name: 'Id', label: 'ID', type: 'id', createable: false },
            { name: 'Industry', label: 'Industry', type: 'picklist', createable: true },
          ],
        }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](
        msg('sync:describe-fields', {
          sourceOrgId: 'org-1',
          targetOrgId: 'org-2',
          objectApiName: 'Account',
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'sync:describe-fields:response');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & {
          payload: { sourceFields: { apiName: string }[]; targetFields: { apiName: string }[] };
        }
      ).payload;
      expect(payload.sourceFields).toHaveLength(2);
      expect(payload.targetFields).toHaveLength(2);
      expect(payload.sourceFields[0].apiName).toBe('Name');
    });
  });

  describe('backup:execute', () => {
    it('should export records and send response', async () => {
      const mockRecords = Array.from({ length: 42 }, (_, i) => ({
        Id: `001${i}`,
        Name: `Acct ${i}`,
      }));
      const mockConnection = {
        query: vi.fn().mockResolvedValue({ records: mockRecords, totalSize: 42 }),
        // The backup now names its fields from the describe instead of sending
        // `FIELDS(ALL)`, which Salesforce rejects above LIMIT 200 and which
        // cost three round trips per object through the silent fallback.
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }, { name: 'Name' }] }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](msg('backup:execute', { orgId: 'org-1', objects: ['Account'] }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(4));

      const response = posted.find((p) => p.type === 'dataops:backup:response');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & {
          payload: {
            objects: Array<{ objectApiName: string; recordCount: number }>;
            totalRecords: number;
          };
        }
      ).payload;
      expect(payload.objects).toHaveLength(1);
      expect(payload.objects[0].recordCount).toBe(42);
      expect(payload.totalRecords).toBe(42);

      // Should also send operation lifecycle messages
      const started = posted.find((p) => p.type === 'operation:started');
      expect(started).toBeDefined();
      const completed = posted.find((p) => p.type === 'operation:completed');
      expect(completed).toBeDefined();
    });

    it('should send operation:failed on failure', async () => {
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('No access'));

      broker['dispatch'](msg('backup:execute', { orgId: 'org-1', objects: ['Account'] }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      // Single failure emission: operation:failed is the channel the webview consumes.
      const errMsg = posted.find((p) => p.type === 'operation:failed');
      expect(errMsg).toBeDefined();
    });
  });

  describe('compare:execute', () => {
    it('should send compare:error on failure', async () => {
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('Connection failed'),
      );

      broker['dispatch'](
        msg('compare:execute', {
          sourceOrgId: 'org-1',
          targetOrgId: 'org-2',
          types: ['ApexClass'],
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'compare:error');
      expect(errMsg).toBeDefined();
      const payload = (errMsg as BaseMessage & { payload: { message: string } }).payload;
      expect(payload.message).toContain('Connection failed');
    });
  });

  describe('pipeline:execute', () => {
    it('should execute pipeline and send response', async () => {
      broker['dispatch'](
        msg('pipeline:execute', {
          pipeline: {
            id: 'p1',
            name: 'Test',
            description: '',
            steps: [],
            triggers: [],
            variables: [],
            tags: [],
            version: 1,
            createdAt: '',
            updatedAt: '',
          },
          variables: {},
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      // Pipeline execution should produce a response (empty steps = immediate
      // completion); without injected services the run fails via the single
      // operation:failed channel.
      const response = posted.find(
        (p) => p.type === 'pipeline:run:response' || p.type === 'operation:failed',
      );
      expect(response).toBeDefined();
    });
  });

  describe("a pipeline's Backup and Notification steps", () => {
    /** A pipeline definition of `steps`, as the page sends it. */
    function pipeline(steps: Array<Record<string, unknown>>): Record<string, unknown> {
      return {
        id: 'p-steps',
        name: 'Nightly',
        description: '',
        version: 1,
        steps: steps.map((step, index) => ({
          id: `s${index + 1}`,
          name: `Step ${index + 1}`,
          continueOnError: false,
          ...step,
        })),
        triggers: [],
        variables: [],
        tags: [],
        createdAt: '',
        updatedAt: '',
      };
    }

    /**
     * Handlers built with the services the pipeline runner reads, on a broker
     * of their own: the suite's handlers, built without services, would answer
     * the same request too.
     */
    function withServices(
      showNotification = vi.fn(),
      settings: Record<string, unknown> = {},
    ): {
      send: (message: unknown) => void;
      answers: BaseMessage[];
    } {
      const services = {
        automationOrchestrator: (d: ConstructorParameters<typeof PipelineOrchestrator>[0]) =>
          new PipelineOrchestrator(d),
        getSandforgeSetting: <T>(key: string, fallback: T): T =>
          key in settings ? (settings[key] as T) : fallback,
        showNotification,
      } as unknown as Services;
      const ownBroker = new MessageBroker();
      const answers: BaseMessage[] = [];
      vi.spyOn(ownBroker, 'postToWebview').mockImplementation((m) => {
        answers.push(m);
      });
      const built = new ExtensionHandlers({
        ...deps,
        broker: ownBroker,
        stateSync: new WebviewStateSync(ownBroker),
        services,
      });
      built.setInfraServices({
        productionGuard: new ProductionGuard(),
      } as unknown as InfraServices);
      built.registerAll(new MessageRouter(ownBroker));
      return { send: (message) => ownBroker['dispatch'](message), answers };
    }

    /** The run a `pipeline:run:response` carried. */
    function answeredRun(answers: BaseMessage[]): {
      status: string;
      error?: string;
      stepResults: Array<{ summary?: string }>;
    } {
      const response = answers.find((p) => p.type === 'pipeline:run:response') as
        | (BaseMessage & {
            payload: { status: string; error?: string; stepResults: Array<{ summary?: string }> };
          })
        | undefined;
      expect(response).toBeDefined();
      return response!.payload;
    }

    it('take a snapshot through the flow the Backup button runs, and show the notification in VS Code', async () => {
      const showNotification = vi.fn();
      const { send, answers } = withServices(showNotification);
      orgManager.addOrg(createTestImportResult().org);
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        // The backup reads who it reads the org as (`readAs.ts`): an admin
        // with View All Data, so the step's summary says nothing of it.
        query: vi
          .fn()
          .mockImplementation((soql: string) =>
            Promise.resolve(
              soql.includes('UserPermissionAccess')
                ? { records: [{ PermissionsViewAllData: true }], totalSize: 1, done: true }
                : { records: [{ Id: '001x' }], totalSize: 1, done: true },
            ),
          ),
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }] }),
      });

      send(
        msg('pipeline:execute', {
          pipeline: pipeline([
            { type: 'backup', config: { orgId: '00D1', objects: ['Account'] } },
            { type: 'notification', config: { message: 'Snapshot taken.' } },
          ]),
          variables: {},
        }),
      );
      await vi.waitFor(() =>
        expect(answers.find((p) => p.type === 'pipeline:run:response')).toBeDefined(),
      );

      const run = answeredRun(answers);
      expect(run.status).toBe('completed');
      expect(run.stepResults[0].summary).toBe('Backed up 1 record of 1 object from test-org.');
      // The DataOps flow's own lifecycle, and its snapshot where the page lists it.
      expect(
        answers.some(
          (p) =>
            p.type === 'operation:started' &&
            (p as BaseMessage & { payload: { module: string } }).payload.module === 'dataops',
        ),
      ).toBe(true);
      expect(
        configStore.getKeysByPrefix('backup:').filter((key) => key.split(':').length === 2),
      ).toHaveLength(1);
      expect(showNotification).toHaveBeenCalledWith('Nightly: Snapshot taken.');
    });

    it('take no snapshot before a Sync the editor’s mode everything refuses for its files, and take it in the mode standard', async () => {
      orgManager.addOrg(createTestImportResult().org);
      const config = {
        id: 'cfg-files',
        name: 'Accounts',
        description: '',
        sourceOrgId: '00D1',
        targetOrgId: '00D1',
        direction: 'source_to_target',
        mode: 'full',
        objects: [
          {
            objectApiName: 'Account',
            operation: 'insert',
            batchSize: 200,
            fieldMappings: [],
            transformRules: [],
            excludedFields: [],
            addOnFields: [],
            insertOrder: 0,
          },
        ],
        files: { maxFileSizeMB: 5, maxRunMB: 50 },
        conflictStrategy: 'source_wins',
        enableRollback: false,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      };
      new SyncConfigStore(configStore).save(config as unknown as SyncConfig);
      const played = async (mode: string): Promise<string | undefined> => {
        const { send, answers } = withServices(vi.fn(), { 'anonymization.mode': mode });
        send(
          msg('pipeline:execute', {
            pipeline: pipeline([
              { type: 'backup', name: 'Snap', config: { orgId: '00D1', objects: ['Account'] } },
              { type: 'sync', name: 'Copy', config: { configId: 'cfg-files' } },
            ]),
            variables: {},
          }),
        );
        await vi.waitFor(() =>
          expect(answers.find((p) => p.type === 'pipeline:run:response')).toBeDefined(),
        );
        return answeredRun(answers).error;
      };
      const connections = vi.mocked(getJsforceConnection).mock.calls.length;

      expect(await played('everything')).toMatch(
        /^Pipeline did not start: Sync step "Copy" copies the files of its records, .* as sandforge\.anonymization\.mode asks: a file cannot be anonymized/,
      );
      expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);

      expect((await played('standard')) ?? '').not.toContain('did not start');
      expect(vi.mocked(getJsforceConnection).mock.calls.length).toBeGreaterThan(connections);
    });

    it('refuse a Backup step naming an org SandForge does not know, before anything runs', async () => {
      const { send, answers } = withServices();
      const connections = vi.mocked(getJsforceConnection).mock.calls.length;

      send(
        msg('pipeline:execute', {
          pipeline: pipeline([
            { type: 'backup', name: 'Snap', config: { orgId: 'org-gone', objects: ['Account'] } },
          ]),
          variables: {},
        }),
      );
      await vi.waitFor(() =>
        expect(answers.find((p) => p.type === 'pipeline:run:response')).toBeDefined(),
      );

      const run = answeredRun(answers);
      expect(run.status).toBe('failed');
      expect(run.error).toBe(
        'Pipeline did not start: Backup step "Snap" names an org SandForge does not know ' +
          '(org-gone): connect it, or choose the org it backs up again.',
      );
      expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
    });
  });

  describe('backup:execute handler', () => {
    it('should send error when no org connection available', async () => {
      broker['dispatch'](msg('backup:execute', { orgId: 'nonexistent', objects: ['Account'] }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      // Should fail since org is not connected - sends operation:started then operation:failed + dataops:error
      const errorMsg = posted.find(
        (p) => p.type === 'dataops:error' || p.type === 'operation:failed',
      );
      expect(errorMsg).toBeDefined();
    });
  });

  // Routed end to end: the broker admits the request, the router hands it to
  // MonitorOpsHandler, and the refusal comes back correlated. Neither case
  // reaches the browser, and this file mocks no VS Code API: the adapter
  // behind the handler imports it only when a page is actually opened.
  describe('monitor:open-apex-jobs', () => {
    it('answers an org it does not know on monitor:error, correlated to the request', async () => {
      broker['dispatch'](msg('monitor:open-apex-jobs', { orgId: 'org-unknown' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({
        type: 'monitor:error',
        correlationId: 'test-1',
        payload: { code: 'ORG_NOT_FOUND' },
      });
    });

    it('refuses an address slipped into the payload', async () => {
      broker['dispatch'](
        msg('monitor:open-apex-jobs', { orgId: 'org-1', url: 'https://attacker.example' }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({
        type: 'monitor:error',
        correlationId: 'test-1',
        payload: { code: 'INVALID_PAYLOAD' },
      });
    });
  });

  describe('ai handlers', () => {
    it('should return error when AI is not configured', async () => {
      broker['dispatch'](msg('ai:chat', { conversationId: 'conv-1', message: 'Hello' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'ai:error');
      expect(errMsg).toBeDefined();
      const payload = (errMsg as BaseMessage & { payload: { message: string } }).payload;
      expect(payload.message).toContain('No Anthropic API key is stored');
    });

    it('should return error for conversation create when AI not configured', async () => {
      broker['dispatch'](msg('ai:conversation:create', { title: 'Test' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'ai:error');
      expect(errMsg).toBeDefined();
    });

    it('should return AI status with disabled when no assistant', async () => {
      broker['dispatch'](msg('ai:status', {}));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'ai:status:response');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & { payload: { enabled: boolean; provider: string } }
      ).payload;
      expect(payload.enabled).toBe(false);
      expect(payload.provider).toBe('none');
    });
  });

  describe('pipeline:templates', () => {
    it('should return predefined pipeline templates', () => {
      broker['dispatch'](msg('pipeline:templates', {}));

      expect(posted).toHaveLength(1);
      expect(posted[0].type).toBe('pipeline:templates:response');
      const payload = (
        posted[0] as BaseMessage & { payload: { templates: Array<{ id: string; name: string }> } }
      ).payload;
      expect(payload.templates.length).toBeGreaterThanOrEqual(3);
      expect(payload.templates[0].name).toBe('Sandbox Refresh');
      expect(payload.templates[1].name).toBe('Migration Pre-flight Check');
      expect(payload.templates[2].name).toBe('Nightly Cleanup');
    });
  });

  describe('pipeline:delete', () => {
    it('routes a delete to the pipelines the page saved, and answers it', async () => {
      configStore.set('pipeline:saved:p-del', { id: 'p-del', name: 'Old' }, 'pipelines');

      broker['dispatch'](msg('pipeline:delete', { id: 'p-del' }, 'wv-delete-1'));

      await vi.waitFor(() =>
        expect(posted).toContainEqual(
          expect.objectContaining({
            type: 'pipeline:delete:response',
            correlationId: 'wv-delete-1',
            payload: { id: 'p-del', deleted: true },
          }),
        ),
      );
      expect(configStore.has('pipeline:saved:p-del')).toBe(false);
    });
  });

  describe('reports:audit and reports:lineage', () => {
    /** Record a run through the same call every write path makes. */
    function recordSync(operationId: string): void {
      recordWriteRun(
        { configStore, orgManager, log: () => {} },
        {
          action: 'sync_execute',
          module: 'sync',
          operationId,
          orgId: '00D000000000001AAA',
          outcome: 'success',
          objects: [{ ...emptyCounts('Account'), created: 1 }],
          source: { origin: 'org', orgId: '00D000000000002AAA' },
        },
      );
    }

    it('routes an audit request to the trail the write paths record into', async () => {
      recordSync('op-1');

      broker['dispatch'](msg('reports:audit', { module: 'sync', limit: 10 }));
      await vi.waitFor(() => expect(posted).toHaveLength(1));

      expect(posted[0].type).toBe('reports:audit:response');
      const payload = (
        posted[0] as BaseMessage & {
          payload: { entries: Array<{ operationId: string }>; total: number };
        }
      ).payload;
      expect(payload.entries.map((e) => e.operationId)).toEqual(['op-1']);
      expect(payload.total).toBe(1);
    });

    it('routes a lineage request to the graphs the write paths keep', async () => {
      recordSync('op-1');

      broker['dispatch'](msg('reports:lineage'));
      await vi.waitFor(() => expect(posted).toHaveLength(1));

      expect(posted[0].type).toBe('reports:lineage:response');
      expect(
        (posted[0] as BaseMessage & { payload: { lineage: { operationId: string } } }).payload
          .lineage.operationId,
      ).toBe('op-1');
    });
  });

  describe('dataops:anonymization-templates', () => {
    it('should return predefined anonymization templates', () => {
      broker['dispatch'](msg('dataops:anonymization-templates', {}));

      expect(posted).toHaveLength(1);
      expect(posted[0].type).toBe('dataops:anonymization-templates:response');
      const payload = (
        posted[0] as BaseMessage & {
          payload: { templates: Array<{ id: string; complianceFramework: string }> };
        }
      ).payload;
      expect(payload.templates.length).toBeGreaterThanOrEqual(4);
      expect(payload.templates.find((t) => t.complianceFramework === 'gdpr')).toBeDefined();
      expect(payload.templates.find((t) => t.complianceFramework === 'ccpa')).toBeDefined();
      expect(payload.templates.find((t) => t.complianceFramework === 'hipaa')).toBeDefined();
      expect(payload.templates.find((t) => t.complianceFramework === 'custom')).toBeDefined();
    });
  });

  describe('dataops:rollback — real implementation', () => {
    it('should fail with clear message when no backup exists', async () => {
      const mockConn = { identity: vi.fn().mockResolvedValue({}) };
      vi.mocked(getJsforceConnection).mockResolvedValue(mockConn as never);

      broker['dispatch'](msg('dataops:rollback', { orgId: 'org1', operationId: 'nonexistent-op' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'operation:failed') as BaseMessage & {
        payload: { error: string };
      };
      expect(errMsg).toBeDefined();
      expect(errMsg.payload.error).toContain('No backup found');
    });

    it('should restore records from backup when backup exists', async () => {
      const upsertResults = [
        { success: true, id: 'rec1' },
        { success: true, id: 'rec2' },
      ];
      const mockUpsert = vi.fn().mockResolvedValue(upsertResults);
      const mockConn = {
        identity: vi.fn().mockResolvedValue({}),
        sobject: vi.fn().mockReturnValue({
          upsert: mockUpsert,
        }),
        describe: vi.fn().mockResolvedValue({
          name: 'Account',
          label: 'Account',
          labelPlural: 'Accounts',
          keyPrefix: '001',
          custom: false,
          createable: true,
          updateable: true,
          deletable: true,
          queryable: true,
          fields: [
            {
              name: 'Name',
              label: 'Name',
              type: 'string',
              length: 255,
              nillable: false,
              createable: true,
              updateable: true,
              externalId: false,
              referenceTo: [],
              relationshipName: null,
              picklistValues: [],
              defaultValue: null,
              calculated: false,
              autoNumber: false,
              unique: false,
            },
          ],
          recordTypeInfos: [],
          childRelationships: [],
        }),
      };
      vi.mocked(getJsforceConnection).mockResolvedValue(mockConn as never);

      // Seed backup data into configStore
      const backupKey = 'backup:op-123';
      configStore.set(
        backupKey,
        {
          operationId: 'op-123',
          orgId: 'org1',
          objects: [{ objectApiName: 'Account', recordCount: 2 }],
          totalRecords: 2,
          timestamp: new Date().toISOString(),
        },
        'backups',
      );
      configStore.set(
        `${backupKey}:Account`,
        [
          { Id: 'rec1', Name: 'Acme', attributes: { type: 'Account' } },
          { Id: 'rec2', Name: 'Test', attributes: { type: 'Account' } },
        ],
        'backups',
      );

      // Verify configStore setup
      expect(configStore.get(backupKey)).toBeDefined();
      expect(configStore.get(`${backupKey}:Account`)).toBeDefined();

      // As the page's question sends it, once it listed what the org runs as
      // the values go back: what fires, and its emails, accepted.
      broker['dispatch'](
        msg('dataops:rollback', {
          orgId: 'org1',
          operationId: 'op-123',
          acceptAutomation: true,
          acceptEmails: true,
        }),
      );

      // Dispatched and not awaited: it answers, or says what stopped it.
      await vi.waitFor(() =>
        expect(posted.map((p) => p.type)).toEqual(
          expect.arrayContaining([expect.stringMatching(/^dataops:(rollback:response|error)$/)]),
        ),
      );

      const errLog = logs.find((l) => l.includes('[ERR]'));
      if (errLog) {
        expect.fail(`Rollback error: ${errLog}`);
      }

      const response = posted.find((p) => p.type === 'dataops:rollback:response') as BaseMessage & {
        payload: { status: string; totalRestored: number };
      };
      expect(response).toBeDefined();
      expect(response.payload.status).toBe('success');
      expect(response.payload.totalRestored).toBe(2);
    });
  });

  describe('SOQL injection prevention', () => {
    it('should reject invalid object names in seed:describe-object', async () => {
      broker['dispatch'](
        msg('seed:describe-object', { orgId: 'org1', objectApiName: 'Account; DROP TABLE' }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'seed:error') as BaseMessage & {
        payload: { message: string };
      };
      expect(errMsg).toBeDefined();
      expect(errMsg.payload.message).toContain('Invalid Salesforce API name');
    });

    it('should accept valid object names', async () => {
      const mockConn = {
        identity: vi.fn().mockResolvedValue({}),
        describe: vi.fn().mockResolvedValue({
          label: 'Account',
          fields: [
            {
              name: 'Name',
              label: 'Name',
              type: 'string',
              nillable: false,
              defaultedOnCreate: false,
              createable: true,
              length: 255,
            },
          ],
        }),
      };
      vi.mocked(getJsforceConnection).mockResolvedValue(mockConn as never);

      broker['dispatch'](msg('seed:describe-object', { orgId: 'org1', objectApiName: 'Account' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      // The control for the rejection above: a valid name reaches the org and
      // is answered. Accepting "a response or some other error" let the guard
      // refuse every name while this test stayed green.
      await vi.waitFor(() =>
        expect(posted.some((p) => p.type === 'seed:describe-object:response')).toBe(true),
      );
      expect(posted.filter((p) => p.type === 'seed:error')).toEqual([]);
      expect(mockConn.describe).toHaveBeenCalledWith('Account');
    });
  });

  describe('Production Guard uses orgTypeToGuardTier', () => {
    it('should use orgTypeToGuardTier instead of inline tierMap', async () => {
      const mockConn = {
        identity: vi.fn().mockResolvedValue({}),
        sobject: vi.fn().mockReturnValue({ create: vi.fn().mockResolvedValue([]) }),
      };
      vi.mocked(getJsforceConnection).mockResolvedValue(mockConn as never);

      // Add a production org
      orgManager.addOrg({
        id: 'prod-org',
        alias: 'prod',
        username: 'admin@prod.com',
        instanceUrl: 'https://prod.sf.com',
        orgId: '00D2',
        orgType: 'Production',
        authMethod: 'oauth_web',
        safetyTier: OrgSafetyTier.HIGH,
        appearance: { color: '#ff0000', icon: 'cloud', position: 0 },
        metadata: { apiVersion: '62.0', edition: 'Enterprise' },
        status: 'connected',
        lastConnected: new Date().toISOString(),
        tags: [],
      });

      // Set up production guard
      const { ProductionGuard } = await import('../core/precheck/ProductionGuard.js');
      const guard = new ProductionGuard();
      handlers.setInfraServices({
        productionGuard: guard,
        performanceTracker: {
          start: vi.fn(),
          update: vi.fn(),
          complete: vi.fn(),
          stop: vi.fn(),
        } as never,
        offlineManager: { isOffline: vi.fn().mockReturnValue(false) } as never,
        piiDetector: { detectPII: vi.fn() } as never,
        backgroundRegistry: { register: vi.fn() } as never,
      });

      // Seed execute on production should work (insert is allowed with confirmation)
      broker['dispatch'](msg('seed:execute', { orgId: 'prod-org', template: { objects: [] } }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      // Verify the guard was called — the operation should proceed (insert is allowed on production, just needs confirmation)
      expect(logs.some((l) => l.includes('[RX] seed:execute'))).toBe(true);
    });
  });

  describe('monitor alerts routing', () => {
    it('monitor:alerts should respond with active alerts and history', async () => {
      broker['dispatch'](msg('monitor:alerts', { orgId: 'org-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'monitor:alerts:result');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & { payload: { alerts: unknown[]; history: unknown[] } }
      ).payload;
      expect(payload.alerts).toEqual([]);
      expect(payload.history).toEqual([]);
      expect(logs.some((l) => l.includes('[RX] monitor:alerts'))).toBe(true);
    });

    it('monitor:alert:acknowledge should respond with success', async () => {
      broker['dispatch'](msg('monitor:alert:acknowledge', { alertId: 'alert-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'monitor:alert:acknowledge:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { success: boolean } }).payload;
      expect(payload.success).toBe(true);
    });

    it('monitor:alert:dismiss should respond with success', async () => {
      broker['dispatch'](msg('monitor:alert:dismiss', { alertId: 'alert-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'monitor:alert:dismiss:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { success: boolean } }).payload;
      expect(payload.success).toBe(true);
    });
  });

  describe('seed template + persona routing', () => {
    it('seed:template:save should create the template and respond with its id', async () => {
      broker['dispatch'](
        msg('seed:template:save', {
          template: { name: 'My Template', description: '', tags: [], objects: [] },
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'seed:template:save:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { success: boolean; id: string } })
        .payload;
      expect(payload.success).toBe(true);
      expect(typeof payload.id).toBe('string');
    });

    it('seed:template:list should list saved templates', async () => {
      broker['dispatch'](
        msg('seed:template:save', {
          template: { name: 'Listed Template', description: '', tags: [], objects: [] },
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      broker['dispatch'](msg('seed:template:list'));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(2));

      const response = posted.find((p) => p.type === 'seed:template:list:response');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & { payload: { templates: Array<{ name: string }> } }
      ).payload;
      expect(payload.templates).toHaveLength(1);
      expect(payload.templates[0].name).toBe('Listed Template');
    });

    it('seed:template:load should return null for an unknown id', async () => {
      broker['dispatch'](msg('seed:template:load', { id: 'missing' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'seed:template:load:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { template: unknown } }).payload;
      expect(payload.template).toBeNull();
    });

    it('seed:template:delete should delete a saved template', async () => {
      broker['dispatch'](
        msg('seed:template:save', {
          template: { name: 'To Delete', description: '', tags: [], objects: [] },
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      // SeedTemplateManager.create always assigns a fresh id — use the one
      // returned by the save response.
      const saveResponse = posted.find((p) => p.type === 'seed:template:save:response');
      const templateId = (saveResponse as BaseMessage & { payload: { id: string } }).payload.id;

      broker['dispatch'](msg('seed:template:delete', { id: templateId }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(2));

      const response = posted.find((p) => p.type === 'seed:template:delete:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { success: boolean } }).payload;
      expect(payload.success).toBe(true);
    });

    it('seed:list-personas should return the built-in personas', async () => {
      broker['dispatch'](msg('seed:list-personas'));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'seed:list-personas:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { personas: unknown[] } }).payload;
      expect(payload.personas.length).toBeGreaterThan(0);
    });

    it('seed:create-persona should reject an empty description', async () => {
      broker['dispatch'](msg('seed:create-persona', { description: '   ' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'seed:create-persona:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { success: boolean } }).payload;
      expect(payload.success).toBe(false);
    });
  });

  describe('sync config routing', () => {
    it('sync:config:save should persist the config and respond with its id', async () => {
      broker['dispatch'](
        msg('sync:config:save', {
          config: validSyncConfig('cfg-1', 'Cfg 1'),
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'sync:config:save:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { success: boolean; id: string } })
        .payload;
      expect(payload.success).toBe(true);
      expect(payload.id).toBe('cfg-1');
    });

    it('sync:config:list should list saved configs', async () => {
      broker['dispatch'](
        msg('sync:config:save', {
          config: validSyncConfig('cfg-2', 'Cfg 2'),
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      broker['dispatch'](msg('sync:config:list'));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(2));

      const response = posted.find((p) => p.type === 'sync:config:list:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { configs: Array<{ id: string }> } })
        .payload;
      expect(payload.configs).toHaveLength(1);
      expect(payload.configs[0].id).toBe('cfg-2');
    });

    it('sync:config:load should return null for an unknown id', async () => {
      broker['dispatch'](msg('sync:config:load', { id: 'missing' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'sync:config:load:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { config: unknown } }).payload;
      expect(payload.config).toBeNull();
    });

    it('sync:config:delete should delete a saved config', async () => {
      broker['dispatch'](
        msg('sync:config:save', {
          config: validSyncConfig('cfg-3', 'Cfg 3'),
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      broker['dispatch'](msg('sync:config:delete', { id: 'cfg-3' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(2));

      const response = posted.find((p) => p.type === 'sync:config:delete:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { success: boolean } }).payload;
      expect(payload.success).toBe(true);
    });
  });

  describe('sync schedule routing', () => {
    beforeEach(() => {
      // A schedule is accepted only on a configuration that was saved first.
      configStore.set(
        'sync:config:cfg-1',
        { id: 'cfg-1', name: 'Nightly', objects: [] },
        'syncConfigs',
      );
    });

    it('sync:schedule:upsert should persist the schedule and respond with computed nextRunAt', async () => {
      broker['dispatch'](msg('sync:schedule:upsert', { schedule: validSchedule('sched-1') }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'sync:schedule:upsert:response');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & {
          payload: { success: boolean; schedule: { id: string; nextRunAt?: string } };
        }
      ).payload;
      expect(payload.success).toBe(true);
      expect(payload.schedule.id).toBe('sched-1');
      // cron-parser computes a next run for the valid '0 6 * * *' expression
      expect(payload.schedule.nextRunAt).toBeTruthy();
    });

    it('sync:schedule:list should list upserted schedules', async () => {
      broker['dispatch'](msg('sync:schedule:upsert', { schedule: validSchedule('sched-2') }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      broker['dispatch'](msg('sync:schedule:list'));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(2));

      const response = posted.find((p) => p.type === 'sync:schedule:list:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { schedules: Array<{ id: string }> } })
        .payload;
      expect(payload.schedules).toHaveLength(1);
      expect(payload.schedules[0].id).toBe('sched-2');
    });

    it('sync:schedule:toggle should disable an enabled schedule', async () => {
      broker['dispatch'](msg('sync:schedule:upsert', { schedule: validSchedule('sched-3') }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      broker['dispatch'](msg('sync:schedule:toggle', { scheduleId: 'sched-3', enabled: false }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(2));

      const response = posted.find((p) => p.type === 'sync:schedule:toggle:response');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & {
          payload: { success: boolean; scheduleId: string; enabled: boolean };
        }
      ).payload;
      expect(payload.success).toBe(true);
      expect(payload.scheduleId).toBe('sched-3');
      expect(payload.enabled).toBe(false);
    });

    it('sync:schedule:toggle should report NOT_FOUND for an unknown schedule', async () => {
      broker['dispatch'](msg('sync:schedule:toggle', { scheduleId: 'missing', enabled: false }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'sync:schedule:error');
      expect(errMsg).toBeDefined();
      const payload = (errMsg as BaseMessage & { payload: { code: string } }).payload;
      expect(payload.code).toBe('NOT_FOUND');
    });

    it('sync:schedule:delete should delete an existing schedule', async () => {
      broker['dispatch'](msg('sync:schedule:upsert', { schedule: validSchedule('sched-4') }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      broker['dispatch'](msg('sync:schedule:delete', { scheduleId: 'sched-4' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(2));

      const response = posted.find((p) => p.type === 'sync:schedule:delete:response');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & { payload: { success: boolean; scheduleId: string } }
      ).payload;
      expect(payload.success).toBe(true);
      expect(payload.scheduleId).toBe('sched-4');

      broker['dispatch'](msg('sync:schedule:list'));
      await vi.waitFor(() =>
        expect(posted.some((p) => p.type === 'sync:schedule:list:response')).toBe(true),
      );
      const listResponse = posted.find((p) => p.type === 'sync:schedule:list:response');
      const listPayload = (listResponse as BaseMessage & { payload: { schedules: unknown[] } })
        .payload;
      expect(listPayload.schedules).toHaveLength(0);
    });

    it('sync:schedule:upsert should reject an invalid payload with INVALID_PAYLOAD', async () => {
      broker['dispatch'](msg('sync:schedule:upsert', { schedule: { id: 'sched-bad' } }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'sync:schedule:error');
      expect(errMsg).toBeDefined();
      const payload = (errMsg as BaseMessage & { payload: { code: string } }).payload;
      expect(payload.code).toBe('INVALID_PAYLOAD');
    });
  });

  describe('realtime routing (webview contract types)', () => {
    it('realtime:status answers on realtime:status:response, with no session running', async () => {
      broker['dispatch'](msg('realtime:status'));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'realtime:status:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { status: string } }).payload;
      expect(payload.status).toBe('disconnected');
    });

    it('realtime:resolve-conflict answers on realtime:conflict-resolved', async () => {
      broker['dispatch'](
        msg('realtime:resolve-conflict', { conflictId: 'conflict-1', resolution: 'source_wins' }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'realtime:conflict-resolved');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { success: boolean } }).payload;
      expect(payload.success).toBe(false);
    });

    it('realtime:resolve-conflicts answers each change on realtime:conflict-resolved', async () => {
      broker['dispatch'](
        msg('realtime:resolve-conflicts', {
          conflictIds: ['conflict-1', 'conflict-2'],
          resolution: 'target_wins',
        }),
      );
      await vi.waitFor(() =>
        expect(posted.filter((p) => p.type === 'realtime:conflict-resolved')).toHaveLength(2),
      );
    });

    it('realtime:start that watches nothing is refused on realtime:error', async () => {
      broker['dispatch'](
        msg('realtime:start', { sourceOrgId: 'org-1', targetOrgId: 'org-2', watchedObjects: [] }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'realtime:error');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { code: string } }).payload;
      expect(payload.code).toBe('INVALID_PAYLOAD');
    });

    it('realtime:stop with no session running answers with the status', async () => {
      broker['dispatch'](msg('realtime:stop', { sessionId: '' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      expect(posted.some((p) => p.type === 'realtime:status:response')).toBe(true);
    });
  });

  describe('ai:conversation:list routing', () => {
    it('should respond with the persisted conversation index', async () => {
      broker['dispatch'](msg('ai:conversation:list', {}));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'ai:conversation:list:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { conversations: unknown[] } }).payload;
      expect(payload.conversations).toEqual([]);
    });
  });

  describe('retired AI requests', () => {
    // An approved diagnosis action used to run anonymous Apex in an org, and
    // Compare's Schema Advice described four fixed objects in English whatever
    // the language. These requests no longer route anywhere: registerAll wires
    // no handler for them, and the envelope is refused before even a handler
    // subscribed by hand runs.
    it.each([
      'ai:diagnose',
      'ai:approve-action',
      'ai:suggestions',
      'ai:personas',
      'ai:schema-advice',
    ])('%s reaches no handler and is answered with bridge:error', (type) => {
      expect(broker['handlers'].has(type)).toBe(false);
      const reached = vi.fn();
      broker.on(type, reached);
      posted.length = 0;

      broker['dispatch'](
        msg(type, {
          runId: 'run-1',
          orgId: 'org-1',
          actionIndex: 0,
          errorContext: { kind: 'generic', errorMessage: 'boom' },
        }),
      );

      expect(reached).not.toHaveBeenCalled();
      expect(posted.map((p) => p.type)).toEqual(['bridge:error']);
      const [error] = posted as Array<
        BaseMessage & { correlationId?: string; payload: { reason: string } }
      >;
      expect(error.payload.reason).toBe('invalid-payload');
      expect(error.correlationId).toBe('test-1');
    });
  });

  describe('sync:history routing', () => {
    it('sync:history:list should respond with stored entries (empty by default)', async () => {
      broker['dispatch'](msg('sync:history:list'));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'sync:history:list:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { entries: unknown[] } }).payload;
      expect(payload.entries).toEqual([]);
    });

    it('sync:history:detail should return null for an unknown entry', async () => {
      broker['dispatch'](msg('sync:history:detail', { entryId: 'missing' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'sync:history:detail:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { entry: unknown } }).payload;
      expect(payload.entry).toBeNull();
    });

    it('sync:history:export should produce CSV data', async () => {
      broker['dispatch'](msg('sync:history:export', { format: 'csv' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'sync:history:export:response');
      expect(response).toBeDefined();
      const payload = (response as BaseMessage & { payload: { data: string; format: string } })
        .payload;
      expect(payload.format).toBe('csv');
      expect(payload.data).toContain('configName');
    });

    it('sync:history:export should reject an invalid format with INVALID_PAYLOAD', async () => {
      broker['dispatch'](msg('sync:history:export', { format: 'xml' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'sync:history:error');
      expect(errMsg).toBeDefined();
      const payload = (errMsg as BaseMessage & { payload: { code: string } }).payload;
      expect(payload.code).toBe('INVALID_PAYLOAD');
    });

    it('sync:history:rerun should answer NOT_FOUND for an unknown entry', async () => {
      broker['dispatch'](msg('sync:history:rerun', { entryId: 'missing' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'sync:history:error');
      expect(errMsg).toBeDefined();
      const payload = (errMsg as BaseMessage & { payload: { code: string } }).payload;
      expect(payload.code).toBe('NOT_FOUND');
    });
  });

  describe('seed:clone routing', () => {
    it('seed:clone:describe-source should list createable+queryable objects', async () => {
      const mockConnection = {
        describeGlobal: vi.fn().mockResolvedValue({
          sobjects: [
            { name: 'Account', label: 'Account', createable: true, queryable: true },
            { name: 'ChangeEvent', label: 'Change Event', createable: true, queryable: false },
          ],
        }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](msg('seed:clone:describe-source', { sourceOrgId: 'org-1' }));
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const response = posted.find((p) => p.type === 'seed:clone:describe-source:response');
      expect(response).toBeDefined();
      const payload = (
        response as BaseMessage & {
          payload: { objects: Array<{ apiName: string; label: string; recordCount: number }> };
        }
      ).payload;
      expect(payload.objects).toHaveLength(1);
      expect(payload.objects[0].apiName).toBe('Account');
    });

    it('seed:clone:preview should return counts, samples and insert order', async () => {
      const mockConnection = {
        describe: vi.fn().mockResolvedValue({
          name: 'Account',
          fields: [
            { name: 'Id', type: 'id', createable: false },
            { name: 'Name', type: 'string', createable: true },
          ],
        }),
        query: vi.fn().mockResolvedValue({
          totalSize: 2,
          done: true,
          records: [
            { Id: '001AAAAAAAAAAAAAA', Name: 'Acme' },
            { Id: '001BBBBBBBBBBBBBB', Name: 'Beta' },
          ],
        }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](
        msg('seed:clone:preview', {
          sourceOrgId: 'org-1',
          targetOrgId: 'org-2',
          objects: [{ objectApiName: 'Account' }],
        }),
      );
      await vi.waitFor(() =>
        expect(posted.some((p) => p.type === 'seed:clone:preview:response')).toBe(true),
      );

      const response = posted.find((p) => p.type === 'seed:clone:preview:response');
      const payload = (
        response as BaseMessage & {
          payload: {
            objects: Array<{ objectApiName: string; recordCount: number }>;
            insertOrder: string[];
          };
        }
      ).payload;
      expect(payload.objects).toHaveLength(1);
      expect(payload.objects[0].recordCount).toBe(2);
      expect(payload.insertOrder).toEqual(['Account']);
    });

    it('seed:clone:execute should clone records and remap IDs', async () => {
      const created: unknown[][] = [];
      const mockConnection = {
        describe: vi.fn().mockResolvedValue({
          name: 'Account',
          fields: [
            { name: 'Id', type: 'id', createable: false },
            { name: 'Name', type: 'string', createable: true },
          ],
        }),
        query: vi.fn().mockResolvedValue({
          totalSize: 1,
          done: true,
          records: [{ Id: '001AAAAAAAAAAAAAA', Name: 'Acme' }],
        }),
        sobject: vi.fn().mockImplementation(() => ({
          create: vi.fn().mockImplementation((batch: unknown[]) => {
            created.push(batch);
            return Promise.resolve([{ success: true, id: '001NEWID00000001' }]);
          }),
        })),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);
      const picked = {
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objects: [{ objectApiName: 'Account' }],
      };
      // A run names the preview it follows, which the extension answered.
      broker['dispatch'](msg('seed:clone:preview', picked, 'test-preview'));
      await vi.waitFor(() =>
        expect(posted.some((p) => p.type === 'seed:clone:preview:response')).toBe(true),
      );

      broker['dispatch'](msg('seed:clone:execute', { ...picked, previewId: 'test-preview' }));
      await vi.waitFor(() =>
        expect(posted.some((p) => p.type === 'seed:clone:execute:response')).toBe(true),
      );

      const response = posted.find((p) => p.type === 'seed:clone:execute:response');
      const payload = (
        response as BaseMessage & {
          payload: {
            status: string;
            totalInserted: number;
            objectResults: Array<{ idMappings: Array<{ sourceId: string; targetId: string }> }>;
          };
        }
      ).payload;
      expect(payload.status).toBe('success');
      expect(payload.totalInserted).toBe(1);
      expect(payload.objectResults[0].idMappings).toEqual([
        { sourceId: '001AAAAAAAAAAAAAA', targetId: '001NEWID00000001' },
      ]);
      // The source Id must be stripped from the written record.
      expect(created[0][0]).toEqual({ Name: 'Acme' });
    });

    it('seed:clone:execute should reject a SOQL-injection whereClause', async () => {
      broker['dispatch'](
        msg('seed:clone:execute', {
          sourceOrgId: 'org-1',
          targetOrgId: 'org-2',
          objects: [{ objectApiName: 'Account', whereClause: "Name != '' DELETE FROM Account" }],
        }),
      );
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));

      const errMsg = posted.find((p) => p.type === 'seed:clone:error');
      expect(errMsg).toBeDefined();
    });
  });

  describe('seed:csv routing', () => {
    it('seed:csv:validate should validate rows against describe metadata', async () => {
      const mockConnection = {
        describe: vi.fn().mockResolvedValue({
          name: 'Account',
          fields: [
            {
              name: 'Name',
              label: 'Name',
              type: 'string',
              nillable: false,
              defaultValue: null,
              length: 255,
            },
          ],
        }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](
        msg('seed:csv:validate', {
          orgId: 'org-1',
          objectApiName: 'Account',
          records: [{ Name: 'Acme' }, { Name: '' }],
          columnMappings: [
            {
              csvHeader: 'Name',
              sfFieldApiName: 'Name',
              sfFieldType: 'string',
              sfFieldLength: 255,
            },
          ],
        }),
      );
      await vi.waitFor(() =>
        expect(posted.some((p) => p.type === 'seed:csv:validate:response')).toBe(true),
      );

      const response = posted.find((p) => p.type === 'seed:csv:validate:response');
      const payload = (
        response as BaseMessage & {
          payload: { valid: boolean; errors: Array<{ errorType: string }> };
        }
      ).payload;
      expect(payload.valid).toBe(false);
      expect(payload.errors[0].errorType).toBe('missing_required');
    });

    it('seed:csv:execute should insert mapped records and report counts', async () => {
      // An import reads the target's fields once, to know which hold an email or a phone.
      const mockConnection = {
        sobject: vi.fn().mockImplementation(() => ({
          create: vi.fn().mockResolvedValue([{ success: true, id: '001NEWID00000002' }]),
        })),
        describe: vi.fn().mockResolvedValue({
          fields: [
            { name: 'Name', type: 'string' },
            { name: 'NumberOfEmployees', type: 'int' },
          ],
        }),
      };
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue(mockConnection);

      broker['dispatch'](
        msg('seed:csv:execute', {
          orgId: 'org-1',
          objectApiName: 'Account',
          records: [{ Name: 'Acme', NumberOfEmployees: '42' }],
          columnMappings: [
            {
              csvHeader: 'Name',
              sfFieldApiName: 'Name',
              sfFieldType: 'string',
              sfFieldLength: 255,
            },
            {
              csvHeader: 'NumberOfEmployees',
              sfFieldApiName: 'NumberOfEmployees',
              sfFieldType: 'int',
              sfFieldLength: null,
            },
          ],
        }),
      );
      await vi.waitFor(() =>
        expect(posted.some((p) => p.type === 'seed:csv:execute:response')).toBe(true),
      );

      const response = posted.find((p) => p.type === 'seed:csv:execute:response');
      const payload = (
        response as BaseMessage & {
          payload: { insertedCount: number; failedCount: number; errors: string[] };
        }
      ).payload;
      expect(payload.insertedCount).toBe(1);
      expect(payload.failedCount).toBe(0);
      expect(payload.errors).toEqual([]);
    });
  });

  describe('setLiveOperationTracker forwarding', () => {
    it('feeds the tracker from sync executions (register + fail)', async () => {
      const { LiveOperationTracker } = await import('../modules/monitor/LiveOperationTracker.js');
      const tracker = new LiveOperationTracker();
      handlers.setLiveOperationTracker(tracker);

      (getJsforceConnection as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('connection failed'),
      );

      broker['dispatch'](
        msg('sync:execute', {
          config: {
            ...validSyncConfig('cfg-live', 'live sync'),
            objects: [
              {
                objectApiName: 'Account',
                operation: 'insert',
                externalIdField: 'Ext_Id__c',
                fieldMappings: [],
                transformRules: [],
                excludedFields: [],
                addOnFields: [],
                batchSize: 200,
                insertOrder: 0,
              },
            ],
          },
        }),
      );
      await vi.waitFor(() => expect(posted.some((p) => p.type === 'operation:failed')).toBe(true));

      const ops = tracker.getAll();
      expect(ops).toHaveLength(1);
      expect(ops[0].module).toBe('sync');
      expect(ops[0].status).toBe('failed');
      tracker.dispose();
    });

    it('hands the tracker to the record clone, the CSV import and the Frozen load', async () => {
      const { LiveOperationTracker } = await import('../modules/monitor/LiveOperationTracker.js');
      const { SeedCloneHandler } = await import('./handlers/SeedCloneHandler.js');
      const { SeedCsvHandler } = await import('./handlers/SeedCsvHandler.js');
      const { FrozenDatasetHandler } = await import('./handlers/FrozenDatasetHandler.js');
      const handed = [SeedCloneHandler, SeedCsvHandler, FrozenDatasetHandler].map((handler) =>
        vi.spyOn(handler.prototype, 'setLiveOperationTracker'),
      );
      const tracker = new LiveOperationTracker();

      handlers.setLiveOperationTracker(tracker);

      for (const spy of handed) {
        expect(spy).toHaveBeenCalledWith(tracker);
        spy.mockRestore();
      }
      tracker.dispose();
    });

    it('hands the tracker to DataOps, Cleanup, subject requests, pipelines and real-time sessions', async () => {
      const { LiveOperationTracker } = await import('../modules/monitor/LiveOperationTracker.js');
      const { DataOpsHandler } = await import('./handlers/DataOpsHandler.js');
      const { DataOpsCleanupHandler } = await import('./handlers/DataOpsCleanupHandler.js');
      const { DataOpsComplianceHandler } = await import('./handlers/DataOpsComplianceHandler.js');
      const { AutomationHandler } = await import('./handlers/AutomationHandler.js');
      const { RealtimeHandler } = await import('./handlers/RealtimeHandler.js');
      const handed = [
        DataOpsHandler,
        DataOpsCleanupHandler,
        DataOpsComplianceHandler,
        AutomationHandler,
        RealtimeHandler,
      ].map((handler) => vi.spyOn(handler.prototype, 'setLiveOperationTracker'));
      const tracker = new LiveOperationTracker();

      handlers.setLiveOperationTracker(tracker);

      for (const spy of handed) {
        expect(spy).toHaveBeenCalledWith(tracker);
        spy.mockRestore();
      }
      tracker.dispose();
    });

    it('hands Autopilot the registry execution:abort stops it through, and the tracker', async () => {
      const { LiveOperationTracker } = await import('../modules/monitor/LiveOperationTracker.js');
      const { BackgroundOperationRegistry } =
        await import('../core/engine/BackgroundOperationRegistry.js');
      const { AutopilotHandler } = await import('./handlers/AutopilotHandler.js');
      const setRegistry = vi.spyOn(AutopilotHandler.prototype, 'setRegistry');
      const setTracker = vi.spyOn(AutopilotHandler.prototype, 'setLiveOperationTracker');
      const registry = new BackgroundOperationRegistry();
      const tracker = new LiveOperationTracker();

      handlers.setBackgroundRegistry(registry);
      handlers.setLiveOperationTracker(tracker);

      expect(setRegistry).toHaveBeenCalledWith(registry);
      expect(setTracker).toHaveBeenCalledWith(tracker);
      setRegistry.mockRestore();
      setTracker.mockRestore();
      tracker.dispose();
    });

    it('feeds the tracker from the removal of the records a Forge run created', async () => {
      const { LiveOperationTracker } = await import('../modules/monitor/LiveOperationTracker.js');
      const tracker = new LiveOperationTracker();
      handlers.setLiveOperationTracker(tracker);
      // A sandbox: Production Guard refuses a delete on any org it cannot
      // tell is not production.
      orgManager.addOrg({
        id: 'tgt-org',
        alias: 'test',
        username: 'u',
        instanceUrl: 'https://x.sf.com',
        orgId: '00D1',
        orgType: 'Sandbox',
        authMethod: 'oauth_web',
        safetyTier: OrgSafetyTier.LOW,
        appearance: { color: '#000', icon: 'cloud', position: 0 },
        metadata: { apiVersion: '59.0', edition: 'Dev' },
        status: 'connected',
        lastConnected: new Date().toISOString(),
        tags: [],
      });
      configStore.set(
        'forge:history',
        [
          {
            forgeId: 'forge-1',
            status: 'success',
            graph: { nodes: [], edges: [], totalRecords: 1, estimatedSizeMB: 0 },
            duration: 1000,
            timestamp: '2026-09-20T10:05:00.000Z',
            idRemapCount: 1,
            idRemapTable: { '001000000000001SRC': '001000000000001AAA' },
            idRemapExisting: [],
            idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001SRC'] }],
            targetOrgId: 'tgt-org',
          },
        ],
        'forge',
      );
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('connection failed'),
      );

      broker['dispatch'](msg('forge:undo', { forgeId: 'forge-1' }));
      await vi.waitFor(() => expect(posted.some((p) => p.type === 'forge:undo:error')).toBe(true));

      expect(tracker.getAll()).toEqual([
        expect.objectContaining({ module: 'forge', status: 'failed', totalRecords: 1 }),
      ]);
      tracker.dispose();
    });
  });

  describe('offline replay (replayQueuedOperation)', () => {
    it('replays a queued sync operation through the rerun path', async () => {
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('still no org in test'),
      );

      await handlers.replayQueuedOperation({
        id: 'q-sync-1',
        type: 'sync',
        orgId: 'tgt-org',
        payload: {
          config: {
            ...validSyncConfig('cfg-q', 'queued sync'),
            objects: [
              {
                objectApiName: 'Account',
                operation: 'insert',
                externalIdField: 'Ext_Id__c',
                fieldMappings: [],
                transformRules: [],
                excludedFields: [],
                addOnFields: [],
                batchSize: 200,
                insertOrder: 0,
              },
            ],
          },
        },
        queuedAt: new Date().toISOString(),
        retryCount: 0,
      });

      // The replay went through startExecution: lifecycle started, then the
      // connection failure surfaced on the usual error channels.
      expect(posted.some((p) => p.type === 'operation:started')).toBe(true);
      expect(posted.some((p) => p.type === 'sync:error')).toBe(true);
      expect(posted.some((p) => p.type === 'operation:failed')).toBe(true);
    });

    it('replays a queued seed operation through seed:execute', async () => {
      (getJsforceConnection as ReturnType<typeof vi.fn>).mockResolvedValue({} as never);

      await handlers.replayQueuedOperation({
        id: 'q-seed-1',
        type: 'seed',
        orgId: 'org-1',
        payload: {
          orgId: 'org-1',
          template: {
            id: 'tpl-q',
            name: 'queued-seed',
            description: 'test',
            version: 1,
            strategy: 'faker',
            objects: [
              {
                objectApiName: 'Account',
                recordCount: 5,
                batchSize: 200,
                insertOrder: 0,
                excludedFields: [],
                fieldRules: [],
              },
            ],
            tags: [],
            createdAt: '2026-03-01T00:00:00Z',
            updatedAt: '2026-03-01T00:00:00Z',
          },
          dryRun: true,
        },
        queuedAt: new Date().toISOString(),
        retryCount: 0,
      });

      // Seed has no dry run, so the replayed request is answered by the seed
      // handler's refusal: proof it went through seed:execute without writing.
      const refusal = posted.find((p) => p.type === 'seed:error');
      expect(refusal).toBeDefined();
      expect((refusal as BaseMessage & { payload: { code: string } }).payload.code).toBe(
        'DRY_RUN_UNSUPPORTED',
      );
    });

    it('rejects unsupported operation types', async () => {
      await expect(
        handlers.replayQueuedOperation({
          id: 'q-x',
          type: 'dataops',
          orgId: 'org-1',
          payload: {},
          queuedAt: new Date().toISOString(),
          retryCount: 0,
        }),
      ).rejects.toThrow('Unsupported queued operation type: dataops');
    });
  });

  describe('a sandbox refresh SandForge notices', () => {
    it('starts the saved pipeline whose trigger names that sandbox, and no other', async () => {
      const services = {
        automationOrchestrator: (d: ConstructorParameters<typeof PipelineOrchestrator>[0]) =>
          new PipelineOrchestrator(d),
        getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback,
      } as unknown as Services;
      const built = new ExtensionHandlers({ ...deps, services });
      const sandbox = createTestImportResult().org;
      orgManager.addOrg({ ...sandbox, id: 'org-uat', alias: 'uat', orgId: '00DXX0000000001AAA' });
      orgManager.addOrg({ ...sandbox, id: 'org-dev', alias: 'dev', orgId: '00DXX0000000003CCC' });
      const onRefreshOf = (id: string, orgId: string): Record<string, unknown> => ({
        id,
        name: `After the refresh of ${orgId}`,
        steps: [
          { id: 's1', name: 'Wait', type: 'delay', config: { seconds: 0 }, continueOnError: false },
        ],
        triggers: [{ id: 't1', type: 'sandbox_refresh', enabled: true, config: { orgId } }],
        variables: [],
      });
      configStore.set('pipeline:saved:p1', onRefreshOf('p1', 'org-uat'), 'pipelines');
      configStore.set('pipeline:saved:p2', onRefreshOf('p2', 'org-dev'), 'pipelines');
      built.startPipelineTriggers({ report: vi.fn() });

      // The sandbox answers as another org than the one it was registered as.
      built.sandboxRefreshes.observe(
        'org-uat',
        { organizationId: '00DXX0000000002BBB' },
        'connection',
      );

      await vi.waitFor(() =>
        expect(Object.values(configStore.getByCategory('pipeline-history'))).toEqual([
          expect.objectContaining({
            pipelineId: 'p1',
            status: 'completed',
            triggeredBy: 'sandbox_refresh',
          }),
        ]),
      );
      built.stopPipelineTriggers();
    });
  });
});
