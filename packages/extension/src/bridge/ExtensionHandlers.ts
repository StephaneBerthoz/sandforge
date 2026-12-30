import * as z from 'zod';
import type { MessageBroker } from './MessageBroker.js';
import type { MessageRouter } from './MessageRouter.js';
import type { WebviewStateSync } from './WebviewStateSync.js';
import type { BaseMessage, ErrorBoundaryReport } from '@sandforge/shared';
import type { QueuedOperation } from '../core/connection/OfflineManager.js';
import type { OrgManager } from '../core/connection/OrgManager.js';
import type { OrgRegistry } from '../core/connection/OrgRegistry.js';
import type { ConfigStore } from '../core/storage/ConfigStore.js';
import type { SecretVault } from '../core/storage/SecretVault.js';
import type { AuthProvider } from '../core/connection/AuthProvider.js';
import type { SfdxBridge } from '../core/connection/SfdxBridge.js';
import type { AIAssistant } from '../modules/ai/AIAssistant.js';
import type { PipelineMarketplace } from '../modules/automation/PipelineMarketplace.js';
import { applyDryRun } from '../modules/automation/pipelineDryRun.js';
import type { AutopilotOrchestrator } from '../modules/autopilot/AutopilotOrchestrator.js';
import type { ForgeOrchestrator } from '../modules/forge/ForgeOrchestrator.js';
import type { Services } from '../services.js';

import type { LiveOperationTracker } from '../modules/monitor/LiveOperationTracker.js';
import type { BackupRecordStore } from '../modules/dataops/BackupRecordStore.js';
import { secretRunKeys } from '../modules/dataops/slices/runKeyStore.js';
import type {
  HandlerDeps,
  DomainHandler,
  InboundRequest,
  InfraServices,
} from './handlers/HandlerTypes.js';
import { syntheticRequest } from './handlers/HandlerTypes.js';
import type { Say } from '../core/common/say.js';
import type { UUID } from '@sandforge/shared';
import {
  AUDIT_TRAIL_LIMIT,
  DEFAULT_ROBUSTNESS_CONFIG,
  guardTierOf,
  orgDisplayName,
} from '@sandforge/shared';
import { BulkApiManager } from '../core/engine/BulkApiManager.js';
import { getConnectionPool } from '../core/connection/ConnectionHelper.js';
import { forgetOrgDescribes } from '../core/connection/describeCache.js';
import { SandboxRefreshDetector } from '../modules/monitor/SandboxRefreshDetector.js';
import { deducedProgressSource } from '../modules/recovery/recoveryProgress.js';
import type {
  DeducedProgressSource,
  RecoveryProgressSource,
} from '../modules/recovery/recoveryProgress.js';
import { RecoveryHandler } from './handlers/RecoveryHandler.js';
import { OrgHandler, type CliOrgImport } from './handlers/OrgHandler.js';
import { SettingsHandler } from './handlers/SettingsHandler.js';
import { MonitorOpsHandler } from './handlers/MonitorOpsHandler.js';
import { SeedOpsHandler } from './handlers/SeedOpsHandler.js';
import { SeedCloneHandler } from './handlers/SeedCloneHandler.js';
import { SeedCsvHandler } from './handlers/SeedCsvHandler.js';
import { SyncOpsHandler, syncGuardRequest } from './handlers/SyncOpsHandler.js';
import { SyncHistoryHandler } from './handlers/SyncHistoryHandler.js';
import { SyncRemovalHandler } from './handlers/SyncRemovalHandler.js';
import { SyncVerifyHandler } from './handlers/SyncVerifyHandler.js';
import { SeedRemovalHandler } from './handlers/SeedRemovalHandler.js';
import { SeedVerifyHandler } from './handlers/SeedVerifyHandler.js';
import { RunReactionHandler } from './handlers/RunReactionHandler.js';
import { LOADS_OF_A_SAS } from '../modules/frozendataset/otherSasLoads.js';
import type { SeedRunCreations } from '../modules/seed/SeedRunCreations.js';
import type { SyncRunCreations } from '../modules/sync/SyncRunCreations.js';
import { SyncHistoryStore } from '../modules/sync/SyncHistoryStore.js';
import { SyncExecutionLogger } from '../modules/sync/SyncExecutionLogger.js';
import { CompareHandler } from './handlers/CompareHandler.js';
import { DataOpsHandler } from './handlers/DataOpsHandler.js';
import { DataOpsComplianceHandler } from './handlers/DataOpsComplianceHandler.js';
import { DataOpsTemplateHandler } from './handlers/DataOpsTemplateHandler.js';
import { DataOpsCleanupHandler } from './handlers/DataOpsCleanupHandler.js';
import { DataOpsEmptyHandler, type EmptyStores } from './handlers/DataOpsEmptyHandler.js';
import { DataOpsVerifyHandler } from './handlers/DataOpsVerifyHandler.js';
import { DataOpsWaitingHandler } from './handlers/DataOpsWaitingHandler.js';
import { AutomationHandler } from './handlers/AutomationHandler.js';
import type { PipelineTriggerWiring } from './handlers/AutomationHandler.js';
import type { TriggerClaims } from '../modules/automation/TriggerClaims.js';
import { AIHandler } from './handlers/AIHandler.js';
import type { AIModules, RuleModules } from './handlers/AIHandler.js';
import { AutopilotHandler } from './handlers/AutopilotHandler.js';
import { ForgeHandler } from './handlers/ForgeHandler.js';
import type { ForgeServices } from './handlers/ForgeHandler.js';
import { ForgeAsApexHandler, type RecordAsApexReads } from './handlers/ForgeAsApexHandler.js';
import { FrozenDatasetHandler } from './handlers/FrozenDatasetHandler.js';
import {
  CheckpointHandler,
  type CheckpointExportAnswer,
  type CheckpointExportRequest,
  type CheckpointImportAnswer,
  type CheckpointImportCheck,
  type CheckpointImportFile,
  type LatestUsableCheckpoint,
} from './handlers/CheckpointHandler.js';
import type { DetectedSandboxRefresh } from '../modules/monitor/SandboxRefreshDetector.js';
import type { OrgCheckpointStore } from '../modules/checkpoint/OrgCheckpointStore.js';
import type { BeforeRunCheckpoints } from '../modules/checkpoint/beforeRunCheckpoint.js';
import { secretStorageSaltKeeper } from '../modules/frozendataset/FrozenSalt.js';
import { MigrationHandler } from './handlers/MigrationHandler.js';
import type { MigrationFileReader } from './handlers/MigrationHandler.js';
import { ConfigHandler } from './handlers/ConfigHandler.js';
import { QuickSyncHandler } from './handlers/QuickSyncHandler.js';
import { SyncScheduleHandler } from './handlers/SyncScheduleHandler.js';
import { RealtimeHandler } from './handlers/RealtimeHandler.js';
import { FileHandler } from './handlers/FileHandler.js';
import { ReportsHandler } from './handlers/ReportsHandler.js';
import {
  lastRunOf,
  machineTrail,
  type LastRun,
  type MachineTrail,
} from '../modules/audit/machineTrail.js';
import { auditOrgKeysOf } from '../modules/audit/auditOrgKeys.js';
import { filesNotRead } from '../modules/forge/runsNotRead.js';
import { notesFileOf, runsNotedIn } from '../modules/forge/storageWritten.js';
import { watchDiskTrail, wireHasFilledContext } from '../modules/audit/hasFilledContext.js';
import { auditTrailFolderOf } from '../modules/audit/diskAuditTrail.js';
import { wireHasCheckpointContext } from '../modules/checkpoint/hasCheckpointContext.js';
import { SmartActionHandler } from './handlers/SmartActionHandler.js';
import { ExecutionHandler } from './handlers/ExecutionHandler.js';
import { I18nHandler } from './handlers/I18nHandler.js';
import { ReportHandler } from './handlers/ReportHandler.js';
import type { BackgroundOperationRegistry } from '../core/engine/BackgroundOperationRegistry.js';
import { SyncConfigStore } from '../modules/sync/SyncConfigStore.js';
import { organizationIdNowOf } from './handlers/organizationIdNow.js';
import { runPipelineSync, syncGuardVerdict } from './handlers/pipelineSync.js';
import type { RewindCheckpoint } from './handlers/pipelineSteps.js';
import { AuditTrailStore } from '../modules/audit/auditTrail.js';
import {
  auditedRunsOf,
  notedRunsOn,
  type LocalRun,
  type OtherModuleRuns,
} from './handlers/removalSweep.js';
import { SeedTemplateStore } from '../modules/seed/SeedTemplateStore.js';
import { AnonymizationTemplateStore } from '../modules/dataops/AnonymizationTemplateStore.js';
import { everyMaskingTold, type MaskingsTold } from '../modules/dataops/maskingsTold.js';
import { ANONYMIZATION_TEMPLATES } from './templates/anonymizationTemplates.js';
import { inItsOwnRun } from '../core/engine/runStop.js';

/**
 * Thenable-returning command executor — mirrors `vscode.commands.executeCommand`
 * without importing vscode directly (keeps this module testable in mocked envs).
 */
export type CommandExecutor = (command: string, ...args: unknown[]) => PromiseLike<unknown>;

/**
 * A handler whose runs name no org in a file, as the checkpoints ask it
 * whether one of its runs writes to an org: all but the run of `except`, the
 * operation a checkpoint is taken before.
 */
interface OrgWriter {
  isWritingTo(orgId: string, except?: string): boolean;
}

/** The payload of `workbench:open-setting`: one SandForge setting id, as the manifest names it. */
const OPENABLE_SETTING = z.object({
  setting: z.string().regex(/^sandforge(?:\.[A-Za-z][A-Za-z0-9]*)+$/),
});

// Re-export interfaces for backward compatibility
export type { InfraServices } from './handlers/HandlerTypes.js';
export type { AIModules, RuleModules } from './handlers/AIHandler.js';
export type { MigrationFileReader } from './handlers/MigrationHandler.js';

/** Dependencies injected into ExtensionHandlers. */
export interface ExtensionHandlersDeps {
  log: (msg: string) => void;
  broker: MessageBroker;
  stateSync: WebviewStateSync;
  orgManager: OrgManager;
  orgRegistry: OrgRegistry;
  configStore: ConfigStore;
  secretVault: SecretVault;
  authProvider: AuthProvider;
  sfdxBridge: SfdxBridge;
  /**
   * Composition-root Services bundle (the core adapters + orchestrator factories).
   * Optional so tests that construct ExtensionHandlers with the legacy shape
   * continue to compile; production extension.ts wires it eagerly.
   */
  services?: Services;
  /**
   * Injected executor for VSCode commands. Used by the `workbench:reload`
   * handler to trigger `workbench.action.reloadWindow` when
   * the protocol-mismatch banner's Reload button is clicked. Defaults to a
   * no-op in tests that don't provide one.
   */
  executeCommand?: CommandExecutor;
  /**
   * Shows the SandForge output channel, which Settings' Diagnostics opens:
   * the errors it records are written there. Absent in tests that do not
   * give one; the request then does nothing.
   */
  showLog?: () => void;
  /**
   * Directory holding the packaged webview locale JSONs
   * (`<extension>/webview-dist/locales`), served by the I18nHandler for lazy
   * i18n loading. Optional so tests that construct ExtensionHandlers with the
   * legacy shape continue to compile; requests then answer with an error
   * payload.
   */
  localesDir?: string;
  /** VS Code's `l10n.t`: see {@link HandlerDeps.say}. Without it, English. */
  say?: Say;
}

/**
 * Central message handler registry for all WebView-to-Extension messages.
 *
 * Delegates message handling to domain-specific handlers, each responsible
 * for a cohesive set of message types. This class manages handler lifecycle
 * (registration, DI injection) and routes messages to the correct domain.
 */
export class ExtensionHandlers {
  private readonly handlerDeps: HandlerDeps;
  private readonly executeCommand: CommandExecutor;
  /** Shows the SandForge log: see {@link ExtensionHandlersDeps.showLog}. */
  private readonly showLog: () => void;
  /** Told of each `panel:route`: see {@link setPanelRouteListener}. */
  private panelRouteListener: ((msg: BaseMessage) => void) | undefined;
  /** Told of each `panel:reload`: see {@link setPanelReloadListener}. */
  private panelReloadListener: ((msg: BaseMessage) => void) | undefined;
  private idCounter = 0;
  /** This window's own part of the ids it gives. */
  private readonly idPrefix = `ext-${crypto.randomUUID()}`;

  // Domain handlers
  private readonly orgHandler: OrgHandler;
  private readonly settingsHandler: SettingsHandler;
  private readonly monitorHandler: MonitorOpsHandler;
  private readonly seedHandler: SeedOpsHandler;
  private readonly seedCloneHandler: SeedCloneHandler;
  private readonly seedCsvHandler: SeedCsvHandler;
  private readonly syncHandler: SyncOpsHandler;
  private readonly syncHistoryHandler: SyncHistoryHandler;
  private readonly syncRemovalHandler: SyncRemovalHandler;
  private readonly syncVerifyHandler: SyncVerifyHandler;
  private readonly seedRemovalHandler: SeedRemovalHandler;
  private readonly seedVerifyHandler: SeedVerifyHandler;
  /** What a target's automation did because of a run, read from its results once asked. */
  private readonly runReactionHandler: RunReactionHandler;
  private readonly compareHandler: CompareHandler;
  private readonly dataOpsHandler: DataOpsHandler;
  private readonly complianceHandler: DataOpsComplianceHandler;
  /** What a masking template leaves in an org, and a template file imported. */
  private readonly templateHandler: DataOpsTemplateHandler;
  private readonly cleanupHandler: DataOpsCleanupHandler;
  /** Emptying objects, or the whole org, from DataOps Cleanup. */
  private readonly emptyHandler: DataOpsEmptyHandler;
  /** Verifying a masking against the values kept before it, and its attestation. */
  private readonly verifyHandler: DataOpsVerifyHandler;
  private readonly automationHandler: AutomationHandler;
  private readonly aiHandler: AIHandler;
  private readonly autopilotHandler: AutopilotHandler;
  private readonly forgeHandler: ForgeHandler;
  /** The Apex test class of one record, from the org that holds it and to none. */
  private readonly forgeAsApexHandler: ForgeAsApexHandler;
  private readonly frozenHandler: FrozenDatasetHandler;
  private readonly checkpointHandler: CheckpointHandler;
  private readonly migrationHandler: MigrationHandler;
  private readonly configHandler: ConfigHandler;
  private readonly quickSyncHandler: QuickSyncHandler;
  private readonly syncScheduleHandler: SyncScheduleHandler;
  private readonly realtimeHandler: RealtimeHandler;
  private readonly fileHandler: FileHandler;
  private readonly reportsHandler: ReportsHandler;
  private readonly smartActionHandler: SmartActionHandler;
  private readonly i18nHandler: I18nHandler;
  private readonly reportHandler: ReportHandler;
  private readonly syncHistoryStore: SyncHistoryStore;
  private executionHandler?: ExecutionHandler;
  /** Where background runs register; a pipeline's Sync step cancels its run through it. */
  private backgroundRegistry?: BackgroundOperationRegistry;
  private readonly refreshDetector: SandboxRefreshDetector;
  /** How far each refreshed sandbox is back into service, its steps deduced from what SandForge keeps. */
  private readonly recoveryProgressSource: DeducedProgressSource;
  /** The Back into service page: its steps, its users, its audits and its note. */
  private readonly recoveryHandler: RecoveryHandler;
  /** The store a command line told the checkpoints to be kept in; the default one otherwise. */
  private checkpointStore?: OrgCheckpointStore;
  /**
   * What the handlers of the runs that write — Forge, Sync, Seed, Autopilot,
   * Frozen — take a checkpoint of what a run writes before its first write
   * through (`Checkpoint first`): its scope at the run's gate, its take once
   * the question is answered, and what becomes of it once the run has ended.
   */
  readonly beforeRunCheckpoints: BeforeRunCheckpoints;
  /** The maskings left stopped on an org in another store than this window's: see {@link setMaskingsElsewhere}. */
  private maskingsElsewhere?: (orgId: string) => MaskingsTold | undefined;

  constructor(deps: ExtensionHandlersDeps) {
    // Default to a no-op executor so tests that don't care about the reload
    // command can still construct ExtensionHandlers without wiring vscode.
    this.executeCommand = deps.executeCommand ?? (() => Promise.resolve());
    this.showLog = deps.showLog ?? (() => {});
    this.refreshDetector = new SandboxRefreshDetector({
      configStore: deps.configStore,
      orgManager: deps.orgManager,
      log: deps.log,
    });
    this.recoveryProgressSource = deducedProgressSource({
      refreshesOf: (entryId) => this.refreshDetector.refreshesOf(entryId),
      organizationIdOf: (entryId) => this.refreshDetector.organizationIdOf(entryId),
      orgOf: (entryId) => deps.orgManager.getOrg(entryId),
      configStore: deps.configStore,
      statusOf: (entryId) => this.recoveryHandler.progressCountOf(entryId),
      log: deps.log,
    });
    // Shared mutable deps object — infraServices is set later via setInfraServices
    this.handlerDeps = {
      log: deps.log,
      broker: deps.broker,
      stateSync: deps.stateSync,
      orgManager: deps.orgManager,
      orgRegistry: deps.orgRegistry,
      configStore: deps.configStore,
      secretVault: deps.secretVault,
      authProvider: deps.authProvider,
      sfdxBridge: deps.sfdxBridge,
      services: deps.services,
      // Retry, timeout and Bulk API settings, and the one job limiter they
      // size: every handler shares them, so the concurrency cap counts the
      // jobs of every run together.
      robustness: DEFAULT_ROBUSTNESS_CONFIG,
      bulkManager: new BulkApiManager(DEFAULT_ROBUSTNESS_CONFIG.bulk.maxConcurrentJobs),
      nextId: () => this.nextId(),
      sandboxRefreshes: this.refreshDetector,
      recoveryProgress: this.recoveryProgressSource,
      ...(deps.say ? { say: deps.say } : {}),
    };

    this.orgHandler = new OrgHandler(this.handlerDeps);
    this.recoveryHandler = new RecoveryHandler(this.handlerDeps);
    this.settingsHandler = new SettingsHandler(this.handlerDeps);
    this.monitorHandler = new MonitorOpsHandler(this.handlerDeps);
    this.seedHandler = new SeedOpsHandler(this.handlerDeps);
    this.seedCloneHandler = new SeedCloneHandler(this.handlerDeps);
    this.seedCsvHandler = new SeedCsvHandler(this.handlerDeps);
    // A run still writing in this window is listed as running, and not
    // removed: a seed's, a CSV import's or a clone's, kept the same way.
    this.seedRemovalHandler = new SeedRemovalHandler(
      this.handlerDeps,
      undefined,
      (runId) =>
        this.seedHandler.isRunning(runId) ||
        this.seedCsvHandler.isRunning(runId) ||
        this.seedCloneHandler.isRunning(runId),
    );
    // What a seed wrote, read back from its target once it has settled.
    this.seedVerifyHandler = new SeedVerifyHandler(
      this.handlerDeps,
      (runId) =>
        this.seedHandler.isRunning(runId) ||
        this.seedCsvHandler.isRunning(runId) ||
        this.seedCloneHandler.isRunning(runId),
    );
    this.syncHandler = new SyncOpsHandler(this.handlerDeps);
    // Sync execution history: one shared store — SyncOpsHandler writes via
    // SyncExecutionLogger, SyncHistoryHandler serves the read surface and
    // replays a failed run from it (sync:history:rerun).
    this.syncHistoryStore = new SyncHistoryStore(deps.configStore);
    this.syncHandler.setHistoryLogger(new SyncExecutionLogger(this.syncHistoryStore));
    this.syncHistoryHandler = new SyncHistoryHandler(
      this.handlerDeps,
      this.syncHistoryStore,
      this.syncHandler,
    );
    // What a run created, read from what it kept, and its removal; a
    // Real-Time session's too, kept as a run is, while it writes.
    this.syncRemovalHandler = new SyncRemovalHandler(
      this.handlerDeps,
      this.syncHistoryStore,
      (runId) => this.syncHandler.isRunning(runId) || this.realtimeHandler.isRunning(runId),
    );
    // What a run wrote, read back from its target once it has settled.
    this.syncVerifyHandler = new SyncVerifyHandler(
      this.handlerDeps,
      this.syncHistoryStore,
      (runId) => this.syncHandler.isRunning(runId) || this.realtimeHandler.isRunning(runId),
    );
    this.compareHandler = new CompareHandler(this.handlerDeps);
    this.dataOpsHandler = new DataOpsHandler(this.handlerDeps);
    this.complianceHandler = new DataOpsComplianceHandler(this.handlerDeps);
    this.templateHandler = new DataOpsTemplateHandler(this.handlerDeps);
    this.cleanupHandler = new DataOpsCleanupHandler(this.handlerDeps);
    this.emptyHandler = new DataOpsEmptyHandler(this.handlerDeps);
    this.verifyHandler = new DataOpsVerifyHandler(this.handlerDeps);
    this.automationHandler = new AutomationHandler(this.handlerDeps);
    this.aiHandler = new AIHandler(this.handlerDeps);
    this.autopilotHandler = new AutopilotHandler(this.handlerDeps);
    this.forgeHandler = new ForgeHandler(this.handlerDeps);
    this.forgeAsApexHandler = new ForgeAsApexHandler(this.handlerDeps, {
      forgeIsRunning: () => this.forgeHandler.isRunning(),
    });
    // A clone's values, once verified, are held where a masking's are: its
    // attestation is saved and its copies opened by the same requests.
    this.forgeHandler.setMaskingsHeld(this.verifyHandler);
    this.frozenHandler = new FrozenDatasetHandler(this.handlerDeps);
    // The salt kept in VS Code's secret storage, made on the first extraction;
    // SANDFORGE_FROZEN_SALT wins where it is set.
    this.frozenHandler.setSaltKeeper(secretStorageSaltKeeper(deps.secretVault));
    // A checkpoint of an org a run of this window writes to is refused: it
    // would hold the run's records half written. A Sync or Seed run is told
    // by its file and the handler writing it; a run whose file names no org,
    // or that keeps none, by its handler: a Forge clone, a Frozen load or its
    // removal, a DataOps restore, masking run or erasure, an emptying or its
    // undo, an Autopilot run, a Real-Time session that applies what it
    // receives. A run that takes a checkpoint before its first write names
    // its own operation, `except`, which each handler compares with the one
    // it runs: a handler that does not compare refuses the take on the run's
    // own mark too, as before, so it errs only on the side of refusing.
    const orgWriters = (): OrgWriter[] => [
      this.forgeHandler,
      this.frozenHandler,
      this.dataOpsHandler,
      this.complianceHandler,
      this.emptyHandler,
      this.autopilotHandler,
      this.realtimeHandler,
    ];
    this.checkpointHandler = new CheckpointHandler(this.handlerDeps, {
      isRunning: (runId) =>
        this.syncHandler.isRunning(runId) ||
        this.seedHandler.isRunning(runId) ||
        this.seedCsvHandler.isRunning(runId) ||
        this.seedCloneHandler.isRunning(runId),
      writingTo: (orgId, except) =>
        orgWriters().some((writer) => writer.isWritingTo(orgId, except)),
      maskingRuns: (orgId) => this.maskingsTold(orgId),
    });
    this.syncRemovalHandler.setMaskingRuns((orgId) => this.maskingsTold(orgId));
    this.emptyHandler.setMaskingRuns((orgId) => this.maskingsTold(orgId));
    this.beforeRunCheckpoints = {
      scope: (ask, own) => this.checkpointHandler.scopeBeforeRun(ask, own),
      take: (ask, own, options) => this.checkpointHandler.takeBeforeRun(ask, own, options),
      settle: (taken, wrote) => this.checkpointHandler.settleBeforeRun(taken, wrote),
    };
    // The runs of Forge, Autopilot and Frozen Dataset take theirs through it,
    // each naming its own mark, which its handler compares above; Sync's and
    // Seed's are told by their run files.
    this.forgeHandler.setBeforeRunCheckpoints(this.beforeRunCheckpoints);
    this.forgeHandler.setRewindsKept((orgIds) => this.checkpointHandler.rewindsOf(orgIds));
    this.autopilotHandler.setBeforeRunCheckpoints(this.beforeRunCheckpoints);
    this.frozenHandler.setBeforeRunCheckpoints(this.beforeRunCheckpoints);
    this.syncHandler.setBeforeRunCheckpoints(this.beforeRunCheckpoints);
    this.seedHandler.setBeforeRunCheckpoints(this.beforeRunCheckpoints);
    this.seedCsvHandler.setBeforeRunCheckpoints(this.beforeRunCheckpoints);
    this.seedCloneHandler.setBeforeRunCheckpoints(this.beforeRunCheckpoints);
    // An emptying takes its checkpoint the same way, and is refused while
    // another run of this machine writes to the org, as a rewind is: its own
    // act, named, alone left out.
    this.emptyHandler.setBeforeRunCheckpoints(this.beforeRunCheckpoints);
    this.emptyHandler.setRunWriting((orgId, orgName, operationId) =>
      this.checkpointHandler.writingTo(orgId, orgName, 'empty it', 'Nothing was deleted.', {
        operationId,
      }),
    );
    // The sweep of a run's removal is told of the runs of every module on the
    // org, not of its own module's alone: what is tied to nothing of the run
    // may be theirs.
    this.forgeHandler.setOtherModuleRuns(this.otherModuleRuns('forge', orgWriters));
    this.syncRemovalHandler.setOtherModuleRuns(this.otherModuleRuns('sync', orgWriters));
    this.seedRemovalHandler.setOtherModuleRuns(this.otherModuleRuns('seed', orgWriters));
    this.frozenHandler.setOtherModuleRuns(this.otherModuleRuns('frozen', orgWriters));
    this.runReactionHandler = new RunReactionHandler(this.handlerDeps, {
      sync: (runId) => this.syncRemovalHandler.reactionRunOf(runId),
      seed: (runId) => this.seedRemovalHandler.reactionRunOf(runId),
      forge: (runId) => this.forgeHandler.reactionRunOf(runId),
    });
    this.migrationHandler = new MigrationHandler(this.handlerDeps);
    this.configHandler = new ConfigHandler(this.handlerDeps);
    this.quickSyncHandler = new QuickSyncHandler(this.handlerDeps);
    this.syncScheduleHandler = new SyncScheduleHandler(this.handlerDeps);
    this.realtimeHandler = new RealtimeHandler(this.handlerDeps);
    this.fileHandler = new FileHandler(this.handlerDeps);
    this.reportsHandler = new ReportsHandler(this.handlerDeps);
    this.smartActionHandler = new SmartActionHandler(this.handlerDeps);
    this.i18nHandler = new I18nHandler(this.handlerDeps, deps.localesDir);
    this.reportHandler = new ReportHandler(this.handlerDeps);
    // A pipeline's Backup, Compare and Pre-check steps run the flows these
    // handlers run for their own panels — the same instances, so a snapshot a
    // pipeline takes waits on the org lock a snapshot from the DataOps page
    // holds, and the other way round.
    this.automationHandler.setStepRunners({
      orgName: (orgId) => {
        const org = deps.orgManager.getOrg(orgId);
        return org ? orgDisplayName(org, org.id) : undefined;
      },
      newId: () => crypto.randomUUID(),
      backup: (request, signal) => this.dataOpsHandler.backupForPipeline(request, signal),
      compare: (request, signal) => this.compareHandler.compareOrgs(request, signal),
      readOrgHealth: (orgId, signals) => this.monitorHandler.readOrgHealth(orgId, signals),
      notify: deps.services?.showNotification,
      // A Sync step runs a configuration saved on the Sync page, through the
      // run Sync's schedule makes — the same handler, guard and history — and
      // asks the guard beforehand only what it will decide.
      savedSyncConfig: (configId) => new SyncConfigStore(deps.configStore).load(configId),
      listSyncConfigs: () => new SyncConfigStore(deps.configStore).list(),
      syncGuard: (config) =>
        syncGuardVerdict(
          this.handlerDeps.infraServices?.productionGuard,
          syncGuardRequest(config, deps.orgManager.getOrg(config.targetOrgId)),
        ),
      syncMode: () => this.syncHandler.anonymizationMode(),
      runSync: (config, answer, signal) =>
        runPipelineSync(
          {
            execute: (run) => this.syncHandler.executeScheduled(run, 'pipeline'),
            registry: this.backgroundRegistry,
          },
          config,
          answer,
          signal,
        ),
      // The steps that seed, mask, take a checkpoint and rewind read the org
      // as the registry holds it, and run the flows the Seed, DataOps and
      // Checkpoints pages run, on the same instances: a pipeline's rewind and
      // one from the Checkpoints page wait on the same per-org lock.
      orgTier: (orgId) => {
        const org = deps.orgManager.getOrg(orgId);
        return org ? guardTierOf(org) : undefined;
      },
      organizationIdsOf: (orgId) =>
        [deps.orgManager.getOrg(orgId)?.orgId, this.refreshDetector.organizationIdOf(orgId)].filter(
          (id): id is string => typeof id === 'string' && id !== '',
        ),
      savedSeedTemplate: (templateId) => new SeedTemplateStore(deps.configStore).load(templateId),
      listSeedTemplates: () => new SeedTemplateStore(deps.configStore).list(),
      seed: (request, signal) => this.seedHandler.seedForPipeline(request, signal),
      maskingTemplates: () => [
        ...ANONYMIZATION_TEMPLATES.map((template) => ({ ...template, builtIn: true })),
        ...new AnonymizationTemplateStore(deps.configStore)
          .list()
          .map((template) => ({ ...template, builtIn: false })),
      ],
      anonymize: (request, signal) => this.dataOpsHandler.anonymizeForPipeline(request, signal),
      verifyMasking: (request, signal) => this.verifyHandler.verify(request, signal),
      takeCheckpoint: (request, signal) => this.checkpointHandler.takeForPipeline(request, signal),
      rewind: (request, signal) => this.checkpointHandler.rewindForPipeline(request, signal),
      readCheckpoint: (checkpointId) => this.readCheckpointForRewind(checkpointId),
      // Where its Notification and Approval steps say they showed and asked.
      ...(deps.services?.runsFrom ? { ranFrom: deps.services.runsFrom } : {}),
      // A dry run's steps that write read the org through the same handlers,
      // each as its own preview reads it, and write nothing.
      simulateSync: (config, signal, answer) =>
        this.syncHandler.simulateForPipeline(config, signal, answer),
      previewSeed: (request, signal) => this.seedHandler.previewForPipeline(request, signal),
      previewMasking: (request, signal) =>
        this.dataOpsHandler.previewMaskingForPipeline(request, signal),
      estimateTake: (request, signal) =>
        this.checkpointHandler.estimateTakeForPipeline(request, signal),
      previewRewind: (request, signal) =>
        this.checkpointHandler.previewRewindForPipeline(request, signal),
    });
    // A pipeline's dry run follows the run's own route, step by step, without
    // writing: without it the page's Dry run is refused, never run for real.
    this.automationHandler.setDryRunApplier(applyDryRun);
    // A checkpoint deleted, or swept past its day, leaves the confirmations
    // of the Rewind steps that name it void: they are taken back.
    this.checkpointHandler.onCheckpointsChanged(() => {
      void this.automationHandler.revokeVoidGrants();
    });
    // How far a sandbox is back into service is deduced again, and the
    // launcher told, when the page changes a step, a refresh is noticed, or
    // a checkpoint is taken or deleted; else within its short cache.
    this.recoveryHandler.onStatusChanged((entryId) =>
      this.recoveryProgressSource.invalidate(entryId),
    );
    this.checkpointHandler.onCheckpointsChanged(() => this.recoveryProgressSource.invalidate());
    this.refreshDetector.onRefreshDetected((refresh) => this.forgetOrg(refresh.orgId));
    // After the org is forgotten, so a pipeline a refresh starts reaches the
    // new org; and outside the identity check that noticed the refresh. The
    // key is the org the sandbox was before: every window that notices this
    // refresh, however it notices it, names the same one, and one of them
    // starts the pipeline.
    this.refreshDetector.onRefreshDetected((refresh) => {
      const key =
        refresh.previousOrganizationId ??
        this.refreshDetector.organizationIdOf(refresh.orgId) ??
        refresh.detectedAt;
      void Promise.resolve().then(() =>
        this.automationHandler.noticeSandboxRefresh({ orgId: refresh.orgId, key }),
      );
    });
    this.refreshDetector.onRefreshDetected((refresh) =>
      this.recoveryProgressSource.invalidate(refresh.orgId),
    );
  }

  /**
   * Which org each registered sandbox answered as last, and the refreshes
   * noticed on it. The composition root feeds it every connection's identity
   * check and tells the user of each refresh (see
   * `composition/sandboxRefreshComposition.ts`).
   */
  get sandboxRefreshes(): SandboxRefreshDetector {
    return this.refreshDetector;
  }

  /**
   * How far each refreshed sandbox is back into service: what the launcher's
   * hero reads, until the sandbox's recovery is finished.
   */
  get recoveryProgress(): RecoveryProgressSource {
    return this.recoveryProgressSource;
  }

  /**
   * Tell every panel the settings again, as a setting the panels read changed
   * in the editor (see `composition/forgeComposition.ts`).
   */
  postSettings(): void {
    this.settingsHandler.postSettings();
  }

  /**
   * Drop everything held about an org that is no longer the org it was.
   *
   * A refreshed sandbox answers from a new org behind the same registered id,
   * so whatever is keyed by that id describes the org the refresh replaced:
   * the pooled connection, the describes of every module, Forge's discovered
   * graphs, the Monitor's readings, the Smart Action recommendation, the
   * files Sync's configurations copied there and when they wrote. Their delta
   * runs, to it or from it, read each object whole the next time.
   *
   * @param orgId - The registered org.
   */
  private forgetOrg(orgId: string): void {
    getConnectionPool().remove(orgId as UUID);
    forgetOrgDescribes(orgId);
    this.monitorHandler.forgetOrg(orgId);
    this.forgeHandler.forgetOrg(orgId);
    this.frozenHandler.forgetOrg(orgId);
    this.aiHandler.forgetOrg(orgId);
    this.smartActionHandler.forgetOrg(orgId);
    this.realtimeHandler.forgetOrg(orgId);
    new SyncConfigStore(this.handlerDeps.configStore).forgetOrg(orgId);
    this.handlerDeps.log(`[sandbox-refresh] dropped what was cached about ${orgId}`);
  }

  /** Inject live operation tracker for monitor:live-operations messages. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.monitorHandler.setLiveOperationTracker(tracker);
    // Producers: every run that writes to an org registers its progress and
    // its end, so the Monitor "live operations" panel lists it while it runs,
    // with a Cancel that reaches it through the registry.
    this.seedHandler.setLiveOperationTracker(tracker);
    this.syncHandler.setLiveOperationTracker(tracker);
    this.syncRemovalHandler.setLiveOperationTracker(tracker);
    this.seedRemovalHandler.setLiveOperationTracker(tracker);
    this.forgeHandler.setLiveOperationTracker(tracker);
    this.seedCloneHandler.setLiveOperationTracker(tracker);
    this.seedCsvHandler.setLiveOperationTracker(tracker);
    this.frozenHandler.setLiveOperationTracker(tracker);
    this.autopilotHandler.setLiveOperationTracker(tracker);
    // A checkpoint's take writes nothing to the org, and is listed all the
    // same: it reads every record of it, and its Cancel keeps nothing.
    this.checkpointHandler.setLiveOperationTracker(tracker);
    // A backup, a restore and a masking run; a Cleanup delete and a subject
    // request's erasure; a pipeline run; a real-time session. They were in the
    // registry alone, which Live Operations does not list: their Cancel was
    // promised by the docs and offered nowhere.
    this.dataOpsHandler.setLiveOperationTracker(tracker);
    this.cleanupHandler.setLiveOperationTracker(tracker);
    this.emptyHandler.setLiveOperationTracker(tracker);
    this.complianceHandler.setLiveOperationTracker(tracker);
    this.automationHandler.setLiveOperationTracker(tracker);
    this.realtimeHandler.setLiveOperationTracker(tracker);
  }

  /** Inject the file-backed store that holds backup record payloads. */
  setBackupRecordStore(store: BackupRecordStore): void {
    this.dataOpsHandler.setBackupRecordStore(store);
    // A masking run in slices keeps its key in the editor's secret storage
    // until its set ends, beside the backups it writes: a resume in another
    // window masks as the run did.
    this.dataOpsHandler.setRunKeyStore(secretRunKeys(this.handlerDeps.secretVault));
    // A Sync run keeps there what it writes over, and its removal gives it
    // back; so does a Real-Time session that writes.
    this.syncHandler.setBackupRecordStore(store);
    this.syncRemovalHandler.setBackupRecordStore(store);
    this.realtimeHandler.setBackupRecordStore(store);
    // A masking is verified against the values its backup kept there.
    this.verifyHandler.setBackupRecordStore(store);
  }

  /**
   * Have what puts records back tell the maskings left stopped in another
   * store too: the command lines rewind, undo and remove through a host whose
   * own store holds none of those `sandforge dataops` left (`maskingsOfStore`).
   */
  setMaskingsElsewhere(maskingsElsewhere: (orgId: string) => MaskingsTold | undefined): void {
    this.maskingsElsewhere = maskingsElsewhere;
    this.dataOpsHandler.maskingsBeside = maskingsElsewhere;
  }

  /** The maskings left stopped on an org, told of each record an act is about to put back. */
  private maskingsTold(orgId: string): MaskingsTold | undefined {
    return everyMaskingTold([
      this.dataOpsHandler.runsPutBack(orgId),
      this.maskingsElsewhere?.(orgId),
    ]);
  }

  /**
   * The runs of this machine on an org, for the sweep of a run of `module`,
   * beside those it keeps itself: what Forge, Sync and Seed keep of theirs,
   * the writes the audit trail alone names, a Frozen load and a replay of a
   * checkpoint among them, for the sweep of one of which its sas tells, each
   * from its start to its end (`auditedRunsOf`), the runs no history of the
   * extension names, still writing, killed, or of a command line
   * (`notedRunsOn`), those of a command line that noted none, up to 1.95, as
   * the trail on disk names them, and a run of a handler that writes to the org now, which
   * no history holds yet. What cannot be read of these counts as a run too
   * (`runsNotRead.ts`).
   */
  private otherModuleRuns(
    module: 'forge' | 'sync' | 'seed' | 'frozen',
    writers: () => OrgWriter[],
  ): OtherModuleRuns {
    return async (orgId, written, itself) => {
      const own =
        module === 'forge'
          ? this.forgeHandler
          : module === 'frozen'
            ? this.frozenHandler
            : undefined;
      const entries = new AuditTrailStore(this.handlerDeps.configStore).list({
        orgId,
        limit: AUDIT_TRAIL_LIMIT,
      }).entries;
      const itsLoads = module === 'frozen' ? LOADS_OF_A_SAS : [];
      const noted = new Set(runsNotedIn(orgId).map(({ id }) => id));
      const trail = this.runsOfThisMachine();
      const unnoted = trail
        .fromTerminals(this.auditKeysOf(orgId), this.handlerDeps.orgManager.getOrg(orgId)?.alias)
        .filter(({ operationId }) => operationId === undefined || !noted.has(operationId));
      const runs: LocalRun[] = [
        ...(module === 'forge' ? [] : await this.forgeHandler.localRunsOn(orgId, written)),
        ...(module === 'sync' ? [] : await this.syncRemovalHandler.localRunsOn(orgId)),
        ...(module === 'seed' ? [] : await this.seedRemovalHandler.localRunsOn(orgId)),
        ...auditedRunsOf([...entries, ...unnoted], itsLoads),
        ...notedRunsOn(orgId, { own: itsLoads, ...(itself !== undefined ? { itself } : {}) }),
        ...filesNotRead([notesFileOf(orgId), trail.unread()?.file]),
      ];
      if (writers().some((writer) => writer !== own && writer.isWritingTo(orgId))) {
        const now = Date.now();
        runs.push({ ids: [], idsUntold: true, from: now, to: now });
      }
      return runs;
    };
  }

  /**
   * Inject the file-backed store of what each Sync run creates: every run
   * keeps its creations there as it writes them, and their removal reads them.
   */
  setSyncRunCreations(store: SyncRunCreations): void {
    this.syncHandler.setRunCreations(store);
    this.syncRemovalHandler.setRunCreations(store);
    this.syncVerifyHandler.setRunCreations(store);
    // A Real-Time session that writes keeps what it writes there, as a run.
    this.realtimeHandler.setRunCreations(store);
    // A restore of a Sync run's backup reads when the run last wrote.
    this.dataOpsHandler.setSyncRuns(store);
    // A take refuses an org a run whose file has no end still writes to.
    this.checkpointHandler.setRunFiles('sync', store);
    // "In this org" reads the run files and Forge's plans under the same storage.
    this.reportsHandler.setPanelStorage(store.storagePath);
    // An Autopilot run keeps what it creates there, in a folder of its own.
    this.autopilotHandler.setStorage(store.storagePath);
  }

  /** Who is told of an Autopilot run whose file was dropped, its records still in its org. */
  setAutopilotRunDropped(onDropped: Parameters<AutopilotHandler['setRunDropped']>[0]): void {
    this.autopilotHandler.setRunDropped(onDropped);
  }

  /**
   * Inject the file-backed store of what each Seed run created, kept whole
   * for its removal from the run's results or the list of earlier seeds — the
   * results carry a thousand ids an object — in this window and after a reload.
   * The CSV imports and the clones of the Seed page keep theirs there too.
   */
  setSeedRunCreations(store: SeedRunCreations): void {
    this.seedHandler.setRunCreations(store);
    this.seedCsvHandler.setRunCreations(store);
    this.seedCloneHandler.setRunCreations(store);
    this.seedRemovalHandler.setRunCreations(store);
    this.seedVerifyHandler.setRunCreations(store);
    // A Sync's removal notes there what it gives back of a seed's records.
    this.syncRemovalHandler.setSeedRuns(store);
    this.checkpointHandler.setRunFiles('seed', store);
  }

  /**
   * Delete the checkpoints whose day has passed, and the journals of rewinds
   * that can no longer be undone, each named in the log. Call as the first
   * SandForge view opens, off the activation path.
   */
  sweepCheckpoints(): Promise<void> {
    return this.checkpointHandler.sweep();
  }

  /**
   * Keep the checkpoints in `store`, in place of the one `SANDFORGE_JOURNAL_DIR`
   * or the home directory names: the store a command line is told to use.
   */
  setCheckpointStore(store: OrgCheckpointStore): void {
    this.checkpointStore = store;
    this.checkpointHandler.setStore(store);
    this.recoveryHandler.setCheckpointStore(store);
  }

  /**
   * A checkpoint a pipeline's Rewind step names, as read from this machine
   * without contacting its org, as the Checkpoints list reads it: not kept
   * here, damaged, or kept, of an Organization Id, and whether it can be
   * rewound to — its take ended, of no org a sandbox was before a refresh
   * noticed here, of no scratch org that has expired.
   */
  private async readCheckpointForRewind(checkpointId: string): Promise<RewindCheckpoint> {
    const { openCheckpointStore, defaultCheckpointStoreRoot } =
      await import('../modules/checkpoint/OrgCheckpointStore.js');
    let store = this.checkpointStore;
    if (!store) {
      const opened = openCheckpointStore({ root: defaultCheckpointStoreRoot() });
      if (!('store' in opened)) {
        throw new Error(`The checkpoints of this machine cannot be read: ${opened.refusal.reason}`);
      }
      store = opened.store;
    }
    const read = await store.read(checkpointId);
    if (read === undefined) return { kept: false };
    if (read.checkpoint === undefined) return { kept: true, valid: false, why: 'damaged' };
    const { organizationId } = read.checkpoint.org;
    const entry = (
      await store.list({
        organizationId,
        refreshedAt: (id) => this.refreshedAtOf(id),
      })
    ).find((listed) => listed.checkpointId === checkpointId);
    return {
      kept: true,
      organizationId,
      name: read.checkpoint.name,
      valid: entry?.valid ?? false,
      ...(entry?.why !== undefined ? { why: entry.why } : {}),
    };
  }

  /**
   * When a sandbox that was the org of Organization Id `organizationId` was
   * noticed refreshed, as the Checkpoints list reads it: its checkpoints are
   * of the org before the refresh.
   */
  private refreshedAtOf(organizationId: string): string | undefined {
    const sameOrganization = (a: string | undefined): boolean =>
      a !== undefined && a.length >= 15 && a.slice(0, 15) === organizationId.slice(0, 15);
    for (const org of this.handlerDeps.orgManager.getAllOrgs()) {
      for (const refresh of this.refreshDetector.refreshesOf(org.id)) {
        const before =
          refresh.previousOrganizationId ??
          (refresh.organizationId === undefined
            ? this.refreshDetector.organizationIdOf(org.id)
            : undefined);
        if (sameOrganization(before)) return refresh.detectedAt;
      }
    }
    return undefined;
  }

  /**
   * Where emptyings keep their journals and take an org's lock: a command
   * line's own stores, so that its runs and the panel's share them.
   */
  setEmptyStores(stores: EmptyStores): void {
    this.emptyHandler.setStores(stores);
  }

  /**
   * Rewind from the preview the Checkpoints handler answered, as it read the
   * org, rather than from a fresh read: a command line shows the preview and
   * rewinds in the same command.
   */
  rewindCheckpointsFromPreviewsAnswered(): void {
    this.checkpointHandler.rewindFromPreviewsAnswered();
  }

  /**
   * Export a kept checkpoint, encrypted, to the file the host names: its save
   * dialog, or a command line. No page message reaches it.
   */
  exportCheckpoint(request: CheckpointExportRequest): Promise<CheckpointExportAnswer> {
    return this.checkpointHandler.exportCheckpoint(request);
  }

  /** What a checkpoint file the host names holds, and whether the org lets it be imported, before any key. */
  readCheckpointImport(request: CheckpointImportFile): Promise<CheckpointImportCheck> {
    return this.checkpointHandler.readImport(request);
  }

  /** Import a checkpoint file the host names, with its key, once the org has answered for it. */
  importCheckpoint(
    request: CheckpointImportFile & { key: Buffer; keepDays?: number },
  ): Promise<CheckpointImportAnswer> {
    return this.checkpointHandler.importCheckpoint(request);
  }

  /**
   * How many checkpoints this machine keeps of the org a refreshed sandbox
   * was before the refresh: the notice of the refresh names them.
   */
  checkpointsKeptBefore(refresh: DetectedSandboxRefresh): Promise<number> {
    return this.checkpointHandler.keptBefore(refresh);
  }

  /**
   * The registered org's latest checkpoint that can be rewound to, read from
   * this machine: the side bar's line under Checkpoints names it.
   */
  latestCheckpointOf(orgId: string): Promise<LatestUsableCheckpoint | undefined> {
    return this.checkpointHandler.latestUsableOf(orgId);
  }

  /** The runs this machine recorded, the panel's and the command line's, read once asked. */
  private machineRuns?: MachineTrail;

  private runsOfThisMachine(): MachineTrail {
    this.machineRuns ??= machineTrail(this.handlerDeps.configStore, {
      log: this.handlerDeps.log,
      orgs: () => this.handlerDeps.orgManager.getAllOrgs(),
    });
    return this.machineRuns;
  }

  /**
   * The last run that wrote to an org, from this machine's audit trail,
   * whichever surface started it, under every id its runs are filed under
   * (a refreshed sandbox's new Organization Id among them): the side bar's
   * Activity line names it.
   */
  lastRunOf(orgId: string): LastRun | undefined {
    return lastRunOf(this.runsOfThisMachine(), this.auditKeysOf(orgId));
  }

  /**
   * The Organization Id a registered org answers with now, its registry id
   * being the one it had when it was registered: what its runs are noted
   * under, for a removal from a terminal to read them (`noteOrgsUnder`).
   */
  organizationIdNowOf(orgId: string): string | undefined {
    return organizationIdNowOf(
      { orgManager: this.handlerDeps.orgManager, sandboxRefreshes: this.refreshDetector },
      orgId,
    );
  }

  /** Every id a registered org's runs are filed under. */
  private auditKeysOf(orgId: string): string[] {
    return auditOrgKeysOf(orgId, {
      orgManager: this.handlerDeps.orgManager,
      sandboxRefreshes: this.refreshDetector,
    });
  }

  /**
   * Import the org of one user of the Salesforce CLI, and no other: the side
   * bar's "New in your CLI" line, on its click.
   */
  importCliOrg(username: string): Promise<CliOrgImport> {
    return this.orgHandler.importCliOrg(username);
  }

  /**
   * Tick the walkthrough's steps a run or a checkpoint completes. Fill, Forge
   * and the command line, from this machine's audit trail: read after
   * activation, as this window records a run, and as the trail on disk
   * changes once a SandForge view has opened (`hasFilledContext.ts`).
   * Checkpoint, from the checkpoints this machine keeps: read as the first
   * view opens and as this window keeps one (`hasCheckpointContext.ts`).
   * Call once from extension.ts; dispose with the extension.
   */
  wireFillStep(): { dispose(): void } {
    const onFirstView = (callback: () => void): void =>
      this.handlerDeps.broker.onFirstWebview(callback);
    const runs = wireHasFilledContext(this.runsOfThisMachine(), this.executeCommand, {
      watch: watchDiskTrail(auditTrailFolderOf()),
      onFirstView,
    });
    const checkpoints = wireHasCheckpointContext(
      {
        orgIds: () => this.handlerDeps.orgManager.getAllOrgs().map((org) => org.id),
        latestOf: (orgId) => this.latestCheckpointOf(orgId),
        onChanged: (listener) => this.onCheckpointsChanged(listener),
        onFirstView,
      },
      this.executeCommand,
    );
    return {
      dispose: () => {
        runs.dispose();
        checkpoints.dispose();
      },
    };
  }

  /**
   * Call `listener` each time this window keeps, changes or deletes a
   * checkpoint: the side bar reads its line again.
   *
   * @returns What stops the calls.
   */
  onCheckpointsChanged(listener: () => void): () => void {
    return this.checkpointHandler.onCheckpointsChanged(listener);
  }

  /**
   * Hand each `panel:route` to `listener`: the panel manager, built after the
   * routes are registered. Before one is set, the message is dropped.
   */
  setPanelRouteListener(listener: (msg: BaseMessage) => void): void {
    this.panelRouteListener = listener;
  }

  /**
   * Hand each `panel:reload` to `listener`: the panel manager, which sets the
   * shell of the page that could not load a part of itself again. Before one
   * is set, the message is dropped.
   */
  setPanelReloadListener(listener: (msg: BaseMessage) => void): void {
    this.panelReloadListener = listener;
  }

  /** Inject the AI assistant service, or `undefined` to take it away. */
  setAIAssistant(ai: AIAssistant | undefined): void {
    this.aiHandler.setAIAssistant(ai);
  }

  /** Inject infrastructure services. */
  setInfraServices(services: InfraServices): void {
    // Mutate the shared deps object so all handlers see the update
    this.handlerDeps.infraServices = services;
  }

  /**
   * Late-inject the org-selection callback (status bar + broadcast). The
   * selection closure is defined in extension.ts AFTER the handlers are
   * constructed — same mutation pattern as setInfraServices.
   */
  setOrgSelectionCallback(callback: (orgId: string) => void): void {
    this.handlerDeps.onOrgSelected = callback;
  }

  /**
   * Inject BackgroundOperationRegistry into handlers that support background execution.
   *
   * @param registry - The shared BackgroundOperationRegistry instance.
   */
  setBackgroundRegistry(registry: BackgroundOperationRegistry): void {
    this.backgroundRegistry = registry;
    this.syncHandler.setRegistry(registry);
    this.syncRemovalHandler.setRegistry(registry);
    this.seedRemovalHandler.setRegistry(registry);
    this.seedHandler.setRegistry(registry);
    // Clone, CSV import and frozen-dataset loads run through BulkDataWriter
    // too. Without the registry they passed a throwaway AbortController, so
    // execution:abort answered "Operation not found" and the run continued.
    this.seedCloneHandler.setRegistry(registry);
    this.seedCsvHandler.setRegistry(registry);
    this.frozenHandler.setRegistry(registry);
    // A real-time session writes until it is stopped: Live Operations lists it
    // and its Cancel stops it.
    this.realtimeHandler.setRegistry(registry);
    // An Autopilot run writes wave after wave: without the registry no
    // execution:abort could reach it, and the run had pause and nothing else.
    this.autopilotHandler.setRegistry(registry);
    this.executionHandler = new ExecutionHandler(this.handlerDeps, registry);
  }

  /**
   * Replay an operation queued while offline (OfflineManager drain callback,
   * wired from composition via `wireOfflineReplay`).
   *
   * Replays go through the same entry points as user-triggered reruns, so
   * payload re-validation, production guard and history logging all re-apply:
   * - `sync` → SyncOpsHandler.rerunFromSnapshot (config snapshot re-validated);
   * - `seed` → SeedOpsHandler seed:execute (payload re-validated).
   *
   * Note: nothing enqueues `seed` operations anymore (inserts are not
   * idempotent — auto-replay could duplicate records; the failure payload
   * carries `offlineReplayAvailable: false` instead). The `seed` case stays so
   * queue entries persisted by earlier versions still drain instead of being
   * rejected as unsupported.
   *
   * Execution failures are reported on the usual `<domain>:error` /
   * `operation:failed` channels rather than thrown, so a failed replay is
   * consumed from the queue (OfflineManager counts it executed) and surfaced
   * to the user through the normal error surface.
   *
   * @param operation - The queued operation to replay.
   */
  async replayQueuedOperation(operation: QueuedOperation): Promise<void> {
    // The request that queued this operation is long gone: the replay's
    // origin is a listed synthetic request, never a hand-built message.
    const msg = syntheticRequest('offline-replay', operation.id, `${operation.type}:execute`);
    switch (operation.type) {
      case 'sync':
        await this.syncHandler.rerunFromSnapshot(msg, operation.payload.config);
        return;
      case 'seed': {
        // Bridge messages carry their payload structurally (BaseMessage has no
        // payload field) — same shape the webview sends for seed:execute.
        const seedMsg: InboundRequest & { payload: Record<string, unknown> } = {
          ...msg,
          payload: operation.payload,
        };
        await this.seedHandler.handle(seedMsg);
        return;
      }
      default:
        throw new Error(`Unsupported queued operation type: ${operation.type}`);
    }
  }

  /**
   * Stop the sign-ins still waiting for a browser, and the `sf` each started.
   * Call from extension deactivate(), before anything it waits for: the host
   * is given a few seconds to end.
   */
  stopSignIns(): void {
    this.orgHandler.stopSignIns();
  }

  /**
   * Start the sync schedule executor tick loop with a real execution bridge.
   *
   * Wires `SyncScheduleExecutor.onExecute` to `SyncOpsHandler.executeScheduled`
   * so due `sync:schedule:*` entries actually run (60 s tick). Call once from
   * extension.ts after service injection (setBackgroundRegistry & co.).
   * Pair with {@link stopSyncScheduler} on extension deactivate.
   *
   * @param claims - The claims the windows of the machine share, so a due
   *   schedule runs in one window however many are open.
   */
  startSyncScheduler(claims?: Pick<TriggerClaims, 'claim' | 'prune'>): void {
    this.syncScheduleHandler.startScheduler(
      (config) => inItsOwnRun(() => this.syncHandler.executeScheduled(config)),
      claims,
    );
  }

  /** Stop the sync schedule executor tick loop. Call from extension deactivate(). */
  stopSyncScheduler(): void {
    this.syncScheduleHandler.stopScheduler();
  }

  /** Stop pushing the live operations to the Monitor. Call from extension deactivate(). */
  stopLiveOperationsPush(): void {
    this.monitorHandler.dispose();
  }

  /**
   * Close a running real-time session and its CometD connection. Call from
   * extension deactivate(): the long poll would otherwise stay open.
   */
  async stopRealtime(): Promise<void> {
    await this.realtimeHandler.dispose();
  }

  /**
   * Start the schedule and sandbox refresh triggers of the saved pipelines.
   * Call once from extension.ts, once the orgs are loaded and before their
   * startup check, which is where a refresh made while VS Code was closed is
   * noticed. Pair with {@link stopPipelineTriggers}.
   */
  startPipelineTriggers(wiring: PipelineTriggerWiring): void {
    this.automationHandler.startTriggers(wiring);
  }

  /** Stop the pipeline triggers. Call from extension deactivate(). */
  stopPipelineTriggers(): void {
    this.automationHandler.stopTriggers();
  }

  /** Inject the model-backed modules, or `undefined` to take them away. */
  setAIModules(modules: AIModules | undefined): void {
    this.aiHandler.setAIModules(modules);
    // Mutate the shared deps object so `sendOperationFailed` can ask the model
    // about a failure the error catalogue cannot answer — once, where it
    // is raised.
    // Taking the modules away takes the resolver with them: turning AI off
    // must stop the model being asked about a failure.
    this.handlerDeps.errorResolver = modules?.errorResolver;
  }

  /** Inject the rule-based analysis modules. Independent of the AI switch. */
  setRuleModules(modules: RuleModules): void {
    this.aiHandler.setRuleModules(modules);
  }

  /** Inject the migration file reader. */
  setMigrationServices(fileReader: MigrationFileReader): void {
    this.migrationHandler.setFileReader(fileReader);
  }

  /** Inject the pipeline marketplace. */
  setPipelineMarketplace(marketplace: PipelineMarketplace): void {
    this.automationHandler.setPipelineMarketplace(marketplace);
  }

  /** Inject the autopilot orchestrator. */
  setAutopilotOrchestrator(orchestrator: AutopilotOrchestrator): void {
    this.autopilotHandler.setOrchestrator(orchestrator);
  }

  /**
   * Remove the plans of samples and the roots Forge's simulations kept a day
   * or more ago, as the panels open: they hold a production's ids.
   */
  sweepForgePlans(): Promise<void> {
    return this.forgeHandler.sweepSimulationPlans();
  }

  /**
   * Inject the forge orchestrator and optional v2 services.
   *
   * @param orchestrator - The ForgeOrchestrator instance.
   * @param services - Optional additional Forge v2 services.
   */
  setForgeOrchestrator(
    orchestrator: ForgeOrchestrator,
    services?: ForgeServices & { recordAsApex?: RecordAsApexReads },
  ): void {
    this.forgeHandler.setForgeOrchestrator(orchestrator, services);
    if (services?.recordAsApex) this.forgeAsApexHandler.setReads(services.recordAsApex);
    // The sweep of a Frozen load's removal, an Autopilot run's gate and a Seed
    // run's sweep read the target's automation through readers of their own,
    // there from the start: handed Forge's once its composition loaded, a
    // sweep or a gate before that read none.
  }

  /**
   * Register all message handlers on the router.
   *
   * Each message type is mapped directly to its domain handler,
   * preserving synchronous execution where possible.
   */
  registerAll(router: MessageRouter): void {
    // The wrapper MUST return/await the handler promise: MessageBroker's
    // rejection safety-net (continueDispatch) only catches promises it can
    // see — a fire-and-forget wrapper would bypass it and drop rejections.
    const route = (types: string[], handler: DomainHandler) => {
      for (const type of types) {
        router.route(type, async (msg) => {
          await handler.handle(msg);
        });
      }
    };

    // Org
    route(
      [
        'org:list',
        'org:connect',
        'org:connect:cancel',
        'org:disconnect',
        'org:select',
        'org:update',
        'org:open-in-browser',
        'org:cli-status',
        'org:assign-right',
      ],
      this.orgHandler,
    );

    // Settings & infrastructure
    route(
      [
        'settings:get',
        'settings:update',
        'telemetry:status',
        'telemetry:toggle',
        'anonymization:mode:ask',
      ],
      this.settingsHandler,
    );

    // i18n (lazy locale loading — packaged locale JSONs served over the bridge)
    route(['i18n:locale'], this.i18nHandler);

    // "Report this run": what the bug form asks of the host; the review asked once.
    route(['report:context', 'report:review:claim'], this.reportHandler);

    // Seed
    route(
      [
        'seed:execute',
        'seed:automation',
        'seed:describe-global',
        'seed:own-objects',
        'seed:describe-object',
        'seed:template:save',
        'seed:template:load',
        'seed:template:list',
        'seed:template:delete',
        'seed:template:import',
        'seed:list-personas',
        'seed:create-persona',
        // Agentforce test data: a scenario pack's seed and its agent's test file.
        'seed:scenario:packs',
        'seed:scenario:prepare',
        'seed:scenario:execute',
        'seed:scenario:agents',
        'seed:scenario:save',
        'seed:scenario:test-file',
      ],
      this.seedHandler,
    );

    // Seed — record clone wizard (useClone)
    route(
      ['seed:clone:describe-source', 'seed:clone:preview', 'seed:clone:execute'],
      this.seedCloneHandler,
    );

    // Seed — CSV import wizard (useCsvImport)
    route(['seed:csv:validate', 'seed:csv:execute'], this.seedCsvHandler);

    // Sync
    route(
      [
        'sync:execute',
        'sync:simulate',
        'sync:write-order',
        'sync:pause',
        'sync:resume',
        'sync:describe-global',
        'sync:describe-fields',
        'sync:config:save',
        'sync:config:load',
        'sync:config:list',
        'sync:config:delete',
        'sync:config:reset-delta',
      ],
      this.syncHandler,
    );

    // Sync execution history (useSyncHistoryStore)
    route(
      ['sync:history:list', 'sync:history:detail', 'sync:history:rerun', 'sync:history:export'],
      this.syncHistoryHandler,
    );

    // What a Sync run created, and its removal
    route(
      [
        'sync:removal:info',
        'sync:removal:list',
        'sync:remove',
        'sync:remove:sweep',
        'sync:remove:automation',
        'sync:remove:maskings',
        'sync:earlier-copies',
      ],
      this.syncRemovalHandler,
    );
    route(['sync:verify'], this.syncVerifyHandler);
    route(
      [
        'seed:removal:info',
        'seed:removal:list',
        'seed:remove',
        'seed:remove:sweep',
        'seed:remove:automation',
        'seed:open-record',
      ],
      this.seedRemovalHandler,
    );
    route(['seed:verify'], this.seedVerifyHandler);
    route(['run:reaction'], this.runReactionHandler);

    // Sync schedules (CRUD backed by SyncScheduleExecutor + SyncScheduleStore)
    route(
      [
        'sync:schedule:list',
        'sync:schedule:upsert',
        'sync:schedule:toggle',
        'sync:schedule:delete',
      ],
      this.syncScheduleHandler,
    );

    // Quick Sync
    route(
      [
        'quicksync:suggest-objects',
        'quicksync:detect-relationships',
        'quicksync:preview',
        'quicksync:execute',
      ],
      this.quickSyncHandler,
    );

    // Monitor
    route(
      [
        'monitor:refresh',
        'monitor:open-apex-jobs',
        'monitor:live-operations',
        'monitor:storage',
        'monitor:deployments',
        'monitor:api-usage',
        'monitor:error-logs',
        'monitor:sandbox-refresh',
        'monitor:alerts',
        'monitor:alert:acknowledge',
        'monitor:alert:dismiss',
      ],
      this.monitorHandler,
    );

    // Compare
    route(
      [
        'compare:execute',
        'compare:permissions',
        'compare:snapshots',
        'compare:drift',
        'compare:data',
        'compare:validate-deployment',
        'compare:deploy',
      ],
      this.compareHandler,
    );

    // DataOps
    route(
      [
        'backup:execute',
        'backup:list',
        'backup:objects',
        'backup:export',
        'backup:delete',
        'dataops:copies',
        'dataops:rollback',
        'dataops:anonymize',
        'dataops:anonymization-templates',
        'dataops:anonymization-template:save',
        'dataops:anonymization-template:delete',
        'dataops:anonymize:coverage',
        'dataops:anonymize:preview',
        'dataops:automation',
        'precheck:pii-scan',
      ],
      this.dataOpsHandler,
    );

    // DataOps — masking templates: what one leaves, and a file imported
    route(
      ['dataops:anonymize:gaps', 'dataops:anonymization-template:import'],
      this.templateHandler,
    );

    // DataOps — the maskings that stopped before their end, each with its ways out
    route(
      ['dataops:maskings-waiting'],
      new DataOpsWaitingHandler(this.handlerDeps, this.dataOpsHandler.waiting),
    );

    // DataOps — Compliance
    route(
      [
        'dataops:pii-inventory',
        'dataops:dsr:search',
        'dataops:dsr:export',
        'dataops:dsr:erase',
        'dataops:dsr:log',
      ],
      this.complianceHandler,
    );

    // DataOps — Cleanup
    route(
      ['dataops:cleanup:scan', 'dataops:cleanup:export', 'dataops:cleanup:delete'],
      this.cleanupHandler,
    );

    // DataOps — Cleanup: emptying objects, or the whole org
    route(
      [
        'dataops:empty:scope',
        'dataops:empty:preview',
        'dataops:empty:run',
        'dataops:empty:cancel',
        'dataops:empty:undo',
        'dataops:empty:undo:preview',
      ],
      this.emptyHandler,
    );

    // DataOps — verifying a masking, its attestation, and opening the records it found
    route(
      [
        'dataops:anonymize:verify',
        'dataops:anonymize:verify:export',
        'dataops:anonymize:verify:open',
      ],
      this.verifyHandler,
    );

    // Automation
    route(
      [
        'pipeline:execute',
        'pipeline:templates',
        'pipeline:list',
        'pipeline:history',
        'pipeline:save',
        'pipeline:delete',
        'pipeline:approval',
        'pipeline:sync-configs',
        'pipeline:seed-templates',
        'pipeline:masking-templates',
        'pipeline:rewind-steps',
        'pipeline:rewind-grant',
        'pipeline:rewind-revoke',
        'pipeline:export',
        'marketplace:list',
        'marketplace:install',
      ],
      this.automationHandler,
    );

    // AI
    route(
      [
        'ai:chat',
        'ai:chat:cancel',
        'ai:conversation:create',
        'ai:conversation:load',
        'ai:conversation:list',
        'ai:conversation:delete',
        'ai:conversation:delete-all',
        'ai:status',
        'ai:save-key',
        'ai:settings',
        'ai:remove-key',
        'ai:tool:cancel',
        'ai:forge-plan',
        'ai:anomaly-scan',
        'ai:generate-pipeline',
        'ai:scenario-draft',
      ],
      this.aiHandler,
    );

    // Autopilot
    route(
      [
        'autopilot:list-objects',
        'autopilot:count-objects',
        'autopilot:scan-schema',
        'autopilot:generate-plan',
        'autopilot:fit-plan',
        'autopilot:fit-undo',
        'autopilot:execute',
        'autopilot:pause',
        'autopilot:resume',
        'autopilot:skip-node',
        'autopilot:compliance-report',
      ],
      this.autopilotHandler,
    );

    // Forge
    route(
      [
        'forge:preview',
        'forge:discover',
        'forge:execute',
        'forge:pause',
        'forge:resume',
        'forge:abort',
        'forge:templates:list',
        'forge:templates:save',
        'forge:templates:delete',
        'forge:history:list',
        'forge:undo',
        'forge:resume-run',
        'forge:open-record',
        'forge:verify:request',
        'forge:verify-masking:request',
        'forge:export-ids:request',
        'forge:plan:request',
        'forge:classification:request',
        'forge:texts-like-names:request',
        'forge:compliance:request',
        'forge:metadata-diff:request',
        'forge:rehearse:request',
        'forge:automation:request',
        'forge:undo-automation:request',
        'forge:undo-beside:request',
        'forge:undo-sweep:request',
        'forge:gaps:request',
        'forge:users:request',
        'forge:target-records:request',
        'forge:sample-budget:request',
        'forge:previewRoots',
      ],
      this.forgeHandler,
    );
    route(['forge:record-as-apex:request'], this.forgeAsApexHandler);

    // Frozen Reference Dataset
    route(
      [
        'frozen:config:get',
        'frozen:config:save',
        'frozen:config:export',
        'frozen:config:import',
        'frozen:asCode',
        'frozen:select',
        'frozen:extract',
        'frozen:load',
        'frozen:load:preview',
        'frozen:verify',
        'frozen:remove',
        'frozen:remove:sweep',
        'frozen:remove:accept-call',
        'frozen:remove:automation',
        'frozen:remove:preview',
        'frozen:status',
        'frozen:rules:clear',
        'frozen:rules:create',
        'frozen:rules:draft',
        'frozen:rules:approve',
      ],
      this.frozenHandler,
    );

    // Checkpoint & Rewind
    route(
      [
        'checkpoint:list',
        'checkpoint:scope',
        'checkpoint:take',
        'checkpoint:preview',
        'checkpoint:plan-selection',
        'checkpoint:rewind',
        'checkpoint:undo',
        'checkpoint:delete',
        'checkpoint:keep',
        'checkpoint:rename',
        'checkpoint:ignore-fields',
        'checkpoint:rewinds',
        'checkpoint:export',
        'checkpoint:import-read',
        'checkpoint:import',
      ],
      this.checkpointHandler,
    );

    // Back into service
    route(
      [
        'recovery:status',
        'recovery:users:list',
        'recovery:users:plan',
        'recovery:users:apply',
        'recovery:users:cancel',
        'recovery:users:config:save',
        'recovery:users:config:export',
        'recovery:users:config:import',
        'recovery:audit',
        'recovery:handoff',
        'recovery:handoff:open',
        'recovery:ack',
      ],
      this.recoveryHandler,
    );

    // Migration
    route(
      ['migration:pick-file', 'migration:import-sfdmu', 'migration:save-sync-config'],
      this.migrationHandler,
    );

    // Config profiles
    route(
      [
        'config:export',
        'config:import',
        'config:categories',
        'config:validate',
        'config:env-files',
      ],
      this.configHandler,
    );

    // Smart Action
    route(['smart-action:analyze'], this.smartActionHandler);
    route(['file:save'], this.fileHandler);
    route(
      [
        'reports:list',
        'reports:audit',
        'reports:lineage',
        'reports:inventory',
        'reports:inventory:recount',
      ],
      this.reportsHandler,
    );

    // Execution lifecycle: abort a running background operation
    if (this.executionHandler) {
      route(['execution:abort'], this.executionHandler);
    }

    // Real-time replication (Change Data Capture)
    route(
      [
        'realtime:objects',
        'realtime:start',
        'realtime:stop',
        'realtime:status',
        'realtime:metrics',
        'realtime:resolve-conflict',
        'realtime:resolve-conflicts',
      ],
      this.realtimeHandler,
    );

    // What a panel's page shows, for the panel manager: it releases the Help
    // and Reports pages while hidden only when they show nothing else.
    router.route('panel:route', (msg: BaseMessage) => {
      this.panelRouteListener?.(msg);
    });

    // A page part of which could not be loaded (a chunk fetched while a remote
    // window reconnected, or replaced by a reinstall), for the panel manager:
    // only a new document fetches it again.
    router.route('panel:reload', (msg: BaseMessage) => {
      this.panelReloadListener?.(msg);
    });

    // Bridge protocol-mismatch reload. Triggered by the
    // ProtocolMismatchBanner in the webview when the user clicks "Reload".
    router.route('workbench:reload', () => {
      void this.executeCommand('workbench.action.reloadWindow');
    });

    // A page that needs a SandForge setting changed opens it in the Settings
    // editor: a Forge notice names `sandforge.forge.maxRoots`, which no page
    // can change itself. Only a `sandforge.*` id is opened — the editor reads
    // anything else as a search of its own.
    router.route('workbench:open-setting', (msg: BaseMessage) => {
      const parsed = OPENABLE_SETTING.safeParse((msg as { payload?: unknown }).payload);
      if (!parsed.success) {
        this.handlerDeps.log('[WARN] workbench:open-setting: not a SandForge setting id');
        return;
      }
      void this.executeCommand('workbench.action.openSettings', parsed.data.setting);
    });

    // Diagnostics counted events in a log nothing on the page opened.
    router.route('workbench:open-log', () => {
      this.showLog();
    });

    // Webview crash reports (React ErrorBoundary). Fire-and-forget: logged
    // to the output channel so render crashes are diagnosable in the wild.
    router.route('error:boundary', (msg: BaseMessage) => {
      const { payload } = msg as ErrorBoundaryReport;
      this.handlerDeps.log(
        `[ERR] Webview crash (error:boundary): ${payload?.message ?? 'unknown error'}` +
          (payload?.stack ? `\n${payload.stack}` : ''),
      );
    });
  }

  /**
   * The next id of a message, or of a run named by one, given by no other
   * window: the runs of every window are noted by it in one file per org
   * (`storageWritten`), where two of one id read as one run.
   */
  private nextId(): string {
    return `${this.idPrefix}-${++this.idCounter}`;
  }
}
