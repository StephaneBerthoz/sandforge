import * as z from 'zod';
import { articleReads } from '../../core/common/articleReads.js';
import { assertSoqlOrderBy } from '../../core/common/soqlValidator.js';
import type {
  CheckpointRefusal,
  GuardDecision,
  MappingType,
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunCheckpointRequest,
  RunAnonymizationMode,
  RunCheckpointTaken,
  SyncConfig,
  SyncConfigSummary,
  SyncEncryptedFieldsMasked,
  SyncFilterNotFollowed,
  SyncExecutionResult,
  SyncHistoryEntry,
  SyncObjectConfig,
  SyncRunControlAnswer,
  SyncSimulationResult,
} from '@sandforge/shared';
import {
  TRANSFORM_RULE_NO_FIELD,
  auditMutedOf,
  fieldlessTransformRefusal,
  fieldlessTransformRules,
  sanitizeSoqlObjectName,
  guardTierOf,
  recordWriteHeaders,
  syncConfigKeyIssues,
  syncConfigNameRefused,
  orgDisplayName,
  anonymizationModeSettingOf,
  runModeOf,
} from '@sandforge/shared';
import { secretStorageSaltKeeper } from '../../modules/frozendataset/FrozenSalt.js';
import { toolingReadOf } from '../../core/precheck/readOrgClassification.js';
import type { SyncAnonymizationDeps } from '../../modules/sync/syncAnonymization.js';
import type { OrgTypeAndEdition } from '@sandforge/shared';
import type {
  HandlerDeps,
  DomainHandler,
  GrappeEventEnvelope,
  InboundRequest,
  OperationFailureContext,
} from './HandlerTypes.js';
import {
  buildResponse,
  sendHandlerError,
  sendNotification,
  sendOperationStarted,
  sendOperationProgress,
  sendOperationCompleted,
  sendOperationFailed,
  objectsFailureContext,
  postGrappeEvent,
  readGrappeConfig,
  robustnessConfigOf,
  bulkManagerOf,
  syntheticRequest,
  ABORTED_BEFORE_START,
  PRODUCTION_GUARD_MISSING,
  productionGuardMissingError,
  GUARD_REFUSAL,
  guardBlockedError,
  guardRefusalCode,
} from './HandlerTypes.js';
import { organizationIdNowOf, organizationIdsNowOf } from './organizationIdNow.js';
import { SENT_TWICE_MESSAGE, SentTwiceError } from './sentTwice.js';
import { endedByItsFile, endStoppedRun, withTheWayOut } from './stoppedRunEnd.js';
import { RUN_FILE_UNWRITTEN, runFileStoppedWords } from '../../core/engine/callLines.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import { articleSource } from '../../modules/sync/articleSource.js';
import { guardedOperationOf } from '../../modules/sync/guardedOperation.js';
import { refusalReadsOf } from '../../modules/forge/stages/refusalReads.js';
import { sourceRowsOver, type SourceRowsFn } from '../../modules/sync/sourceLookups.js';
import { textsOwedOf } from '../../modules/sync/textsOwed.js';
import { sourceFieldsToRead } from '../../modules/sync/sourceFieldsToRead.js';
import { clockOf, keepOrgClock } from '../../modules/sync/clockReadings.js';
import { keepRunUser } from '../../modules/sync/runUser.js';
import { keepingRelations } from '../../modules/sync/relationsTaken.js';
import { lookOver } from '../../core/removal/unlessChanged.js';
import { RUN_CANCELLED, contactPointsAudit } from '../../modules/forge/forgeAudit.js';
import { toSaveOutcomes } from '../../core/common/existingRecordMatch.js';
import type { SyncExecutionLogger } from '../../modules/sync/SyncExecutionLogger.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { workedObjects } from '../../modules/dataops/RecordRemoval.js';
import { keyPrefixesOnce } from '../../core/common/keyPrefixes.js';
import { readColumnsApart } from '../../core/common/wideRead.js';
import { queryAllPages, FORGE_QUERY_MAX_PAGES } from '../../modules/forge/queryAllPages.js';
import { DmlOperationTracker } from '../../core/common/DmlOperationTracker.js';
import {
  validatePayload,
  syncExecutePayloadSchema,
  syncConfigSavePayloadSchema,
  syncConfigIdPayloadSchema,
  syncDescribeGlobalPayloadSchema,
  syncDescribeFieldsPayloadSchema,
  syncSimulatePayloadSchema,
  syncRunControlPayloadSchema,
  syncCannotCopy,
} from '../validatePayload.js';
import {
  SYNC_CONFIG_UNDONE,
  syncConfigRefusedAs,
  syncConfigSentFor,
  syncFileKeysRefused,
} from '../syncConfigRefused.js';
import { FieldTypeValidator } from '../../modules/sync/FieldTypeValidator.js';
import { notSentAsRead } from '../../modules/sync/FieldMapping.js';
import { SyncRunFailure, SyncRunRefused } from '../../modules/sync/SyncRunFailure.js';
import { describeCached } from '../../core/connection/describeCache.js';
import type { FieldDescriptor } from '../../modules/sync/FieldTypeValidator.js';
import { checkApiLimits } from '../../core/common/sforceLimitParser.js';
import {
  PANEL_READ_CUT_WORDS,
  SYNC_READ_CAP_MAX,
  higherBoundReadsMore,
  readCutRemedy,
  syncReadCapOf,
} from '../../modules/sync/syncReadCap.js';
import { isNetworkError } from '../../core/common/isNetworkError.js';
import { RetryableOperation } from '../../core/engine/RetryableOperation.js';
import { TimeoutManager } from '../../core/engine/TimeoutManager.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import type { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import type { OperationRequest } from '../../core/precheck/ProductionGuard.js';
import { consultProductionGuard } from '../../core/precheck/consultProductionGuard.js';
import { noteRunBegun, recordWriteRun } from '../../modules/audit/auditTrail.js';
import { syncAuditObjects, syncAuditOutcome } from '../../modules/sync/syncAudit.js';
import {
  simulatingWords,
  syncRunWords,
  syncSimulationWords,
} from '../../modules/sync/syncRunWords.js';
import { syncRunWrote } from '../../modules/sync/syncRunWrote.js';
import {
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
} from '../../modules/forge/targetDeliverability.js';
import { runEmailsDetailsOf, type RunEmailsSaid } from '../../modules/forge/runEmailsSaid.js';
import { BulkDataWriter, syncWriterCalls } from '../../modules/sync/BulkDataWriter.js';
import { syncLeftReads, syncWrittenOver } from '../../modules/sync/syncWrittenOver.js';
import { SyncRunProgress, type SyncObjectBegun } from '../../modules/sync/syncRunProgress.js';
import {
  targetWriteFieldsOf,
  withFieldsOfItsQuery,
  type TargetWriteFields,
} from '../../modules/sync/targetWriteFields.js';
import type { EndCount, LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { PauseGate } from '../../modules/sync/PauseGate.js';
import { targetLookup } from '../../modules/sync/SyncSimulation.js';
import {
  comparedFieldsOf,
  targetByKey,
  type TargetByKeyFn,
} from '../../modules/sync/targetByKey.js';
import {
  orgDeltaReads,
  sourceReadWhere,
  type SyncDeltaReads,
  type SyncDeltaStore,
} from '../../modules/sync/SyncDelta.js';
import type {
  OrchestratorCountFn,
  OrchestratorFindFn,
  OrchestratorQueryFn,
  SourceRead,
  SyncOrchestratorDeps,
} from '../../modules/sync/SyncOrchestrator.js';
import {
  filesSummaryLine,
  orgFileCopyDeps,
  targetAllowsDeletes,
  type FileCopyOrg,
  type SyncFileDeps,
  type SyncFileStore,
} from '../../modules/sync/SyncFiles.js';
import {
  syncMatchFieldsOf,
  type SyncCreationRecorder,
  type SyncRunCreations,
} from '../../modules/sync/SyncRunCreations.js';
import {
  BEFORE_RUN_DELETED_WORDS,
  beforeRunProgressWords,
  type BeforeRunAsk,
  type BeforeRunCheckpoints,
} from '../../modules/checkpoint/beforeRunCheckpoint.js';
import {
  storeOverwriteBackup,
  madeForTheRunBy,
  syncOverwriteKeeper,
  type BackupRecordFiles,
} from '../../modules/sync/syncOverwrites.js';
import {
  encryptedUnreadOf,
  maskedEncryptedFields,
  viewsEncryptedDataOnce,
  type MaskedFieldsOf,
} from '../../modules/sync/encryptedFields.js';
import { filterNotFollowed } from '../../modules/sync/filterNotFollowed.js';
import { savedConfigIdMap, type SyncIdMapStore } from '../../modules/sync/SyncIdMap.js';
import { panelWayOut, type EarlierRuns } from '../../modules/sync/earlierRunOpen.js';
import { syncRunLockIn, type SyncRunLock } from '../../modules/sync/syncRunLock.js';
import type { SyncRecordTypes } from '../../modules/sync/syncRecordTypes.js';
import type { RunCurrencies } from '../../core/common/recordCurrencies.js';
import type { StandardPricebooks } from '../../modules/sync/syncPrices.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import {
  liveAnswer,
  withGivenAnswer,
  type GivenAnswer,
  type WriteConfirmation,
} from '../../core/precheck/ProductionGuard.js';
import {
  DEFAULT_CONFIRM_ABOVE_RECORDS,
  limitsOfOrg,
  readApiBudget,
  readDataStorage,
  readEmailLimits,
} from '../../modules/forge/ForgeRunGate.js';
import {
  mutingSyncWriteGate,
  simulatedMute,
  syncRunWrites,
  syncWriteGate,
  type PipelineSyncSimulation,
  type SyncCheckpointFirst,
  type SyncGatePolicy,
  type SyncGateStop,
  type SyncWriteGate,
  type SyncWriteMeasures,
} from '../../modules/sync/SyncRunGate.js';
import { readAsOnce } from '../../core/metadata/readAs.js';
import {
  muteForRun,
  muteOrgOf,
  type MuteLeaseOptions,
} from '../../modules/forge/AutomationMuteLease.js';
import { removalOrg } from '../../modules/forge/ForgeRunRemoval.js';
import { datedWrites } from '../../modules/forge/cloneDates.js';
import { datesIn } from '../../modules/forge/movedDates.js';
import {
  lookupsOf,
  orderSyncObjects,
  type WriteLookup,
} from '../../modules/sync/syncWriteOrder.js';

/** How long the read of the target's data storage and email limits may take. */
const LIMITS_TIMEOUT_MS = 30_000;

/** How long the read of the target's automation may take, as Forge's may. */
const AUTOMATION_TIMEOUT_MS = 60_000;

/** What a run refused at its start left undone, as its refusal ends. */
const NOTHING_DONE = 'Nothing was read or written.';

/** What a simulation refused at its start left undone: it never writes. */
const NOTHING_READ = 'Nothing was read.';

/**
 * Said of a run the network cut once it had sent records: not queued, its
 * replay would write again what it wrote, an insert's records twice. Of the
 * call cut, nobody knows whether the org wrote it: none may be there.
 */
export const NOT_REPLAYED_WROTE_WORDS =
  'It is not run again by itself once the org answers: some of its records may already be in ' +
  'the target. Look at what it wrote before you run it again.';

/**
 * Why a run asked to take a checkpoint first takes none, in a window whose
 * checkpoints the Sync handler was never given: the run is refused, nothing
 * written, rather than run without the rewind the option promised.
 */
const NO_CHECKPOINTS_HERE = 'the checkpoints of this window are not open to the Sync page';

/**
 * The checkpoint a run asked to take first, bound to the run: what its gate
 * scopes and takes it through, and what each of them said, for the run to
 * point at once it has written or to delete when it wrote nothing.
 */
interface SyncRunCheckpoint {
  gate: SyncCheckpointFirst;
  /** What the gate's scope said it would hold and cost; undefined until it was asked. */
  planned(): RunCheckpointEstimate | undefined;
  /** The checkpoint taken; undefined until the take kept one. */
  taken(): RunCheckpointTaken | undefined;
  /** The refusal its scope or its take met, by its code; undefined when none did. */
  refusal(): CheckpointRefusal | undefined;
}

/** What starts a run nobody watches from the Sync page: a schedule, or a pipeline's Sync step. */
export type UnattendedSyncOrigin = Extract<
  SyncHistoryEntry['triggeredBy'],
  'schedule' | 'pipeline'
>;

/** Message types handled by SyncOpsHandler. */
const SYNC_TYPES = new Set([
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
]);

/**
 * Build the Production Guard request describing a sync run on its target org.
 *
 * The guard judges one operation on one object, while a sync config carries
 * one operation per object — both are collapsed conservatively:
 * - `operation`: the most destructive operation configured (see
 *   {@link guardedOperationOf}). This used to be hard-coded to
 *   `'upsert'`, which presented a delete-mode sync as a write and let it
 *   straight past the rule that blocks destructive operations on production.
 *   A delta run that carries the source's deletions is judged as the delete
 *   it is.
 * - `objectName`: every object in the config, not just the first — the audit
 *   entry and the confirmation prompt must name what is actually touched.
 * - `recordCount`: `'unknown'`. The source rows are only queried later,
 *   inside the orchestrator, so no count is known at gate time — the
 *   previous hard-coded 1 claimed a volume nobody had measured.
 *
 * A pipeline's Sync step asks the guard with this same request before its
 * pipeline starts. It kept a copy of its own, which judged a delta run that
 * deletes as the upsert it also is: the step was let through beforehand, then
 * refused by the run as a delete once the steps before it had run.
 *
 * @param config - The sync config about to be executed.
 * @param targetOrg - The target org as the registry holds it, its type and
 *   edition (`guardTierOf`: a Developer Edition org is a development one);
 *   absent for one the registry does not know, which the guard reads as
 *   production.
 * @returns The guard request for its target org.
 */
export function syncGuardRequest(
  config: SyncConfig,
  targetOrg: OrgTypeAndEdition | undefined,
): OperationRequest {
  const objects = config.objects ?? [];
  const objectNames = objects.map((o) => o.objectApiName);
  return {
    orgId: config.targetOrgId,
    orgTier: guardTierOf(targetOrg),
    operation: guardedOperationOf(config),
    objectName: objectNames.length > 0 ? objectNames.join(', ') : 'SyncData',
    recordCount: 'unknown',
    module: 'sync',
  };
}

/**
 * Mapping types that write the source value as it was read. A transform,
 * constant, formula or add-on rewrites the value before it is written, so its
 * source type says nothing about what reaches the target field.
 */
const VERBATIM_MAPPING_TYPES: ReadonlySet<MappingType> = new Set<MappingType>(['direct', 'rename']);

/** Most field mismatches named in one refusal; the rest are counted. */
const MAX_REPORTED_FIELD_MISMATCHES = 20;

/**
 * The part of a describe response the field-type comparison reads. The refusal
 * rests on it, so an org answering without a field's type must end the run
 * with a message rather than a TypeError inside the comparison.
 */
const describedFieldsSchema = z.object({
  fields: z.array(
    z
      .object({
        name: z.string(),
        type: z.string(),
        createable: z.boolean(),
        updateable: z.boolean(),
      })
      .loose(),
  ),
});
type DescribedField = z.infer<typeof describedFieldsSchema>['fields'][number];

/** Read the describe fields of `objectApiName`, refusing a response of any other shape. */
function parseDescribedFields(
  describe: unknown,
  objectApiName: string,
  org: 'source' | 'target',
): DescribedField[] {
  const parsed = describedFieldsSchema.safeParse(describe);
  if (parsed.success) return parsed.data.fields;
  const issue = parsed.error.issues[0];
  throw new Error(
    `The ${org} org described ${objectApiName} in a shape field types cannot be compared on ` +
      `(${issue.path.join('.')}: ${issue.message}), so the sync was not started and nothing ` +
      `was written.`,
  );
}

/** What a run and a simulation of it read both orgs with: see `SyncOpsHandler.readersFor`. */
interface SyncReaders {
  sourceConn: Awaited<ReturnType<typeof getJsforceConnection>>;
  targetConn: Awaited<ReturnType<typeof getJsforceConnection>>;
  querySource: OrchestratorQueryFn;
  /** The target's records a bidirectional run compares its rows with: see `targetByKey`. */
  queryTarget: TargetByKeyFn;
  /** The encrypted fields the source's user reads masked: see `SyncOrchestratorDeps.maskedSourceFields`. */
  maskedSourceFields: MaskedFieldsOf;
  /** The source's describe of an object, the cached one: see `SyncOrchestratorDeps.sourceFields`. */
  sourceFields: NonNullable<SyncOrchestratorDeps['sourceFields']>;
  countSource: OrchestratorCountFn;
  describeTargetFields: (objectApiName: string) => Promise<TargetWriteFields>;
  /**
   * The same describe asked of the target again, past the one the run holds:
   * see `SyncOrchestratorDeps.describeTargetFieldsAgain`.
   */
  describeTargetFieldsAgain: (objectApiName: string) => Promise<TargetWriteFields>;
  /**
   * The rows a statement over the target returns, every page of them: what
   * reads back the record types the target gave (`SyncOrchestratorDeps.queryTargetRows`).
   */
  queryTargetRows: (
    soql: string,
    options?: { scanAll?: boolean },
  ) => Promise<Array<Record<string, unknown>>>;
  /** The same over the source: see `SyncOrchestratorDeps.querySourceRows`. */
  querySourceRows: (soql: string) => Promise<Array<Record<string, unknown>>>;
  /** Both orgs' record types, what `RecordTypeId` is mapped with: see `readSyncRecordTypes`. */
  recordTypes: () => Promise<SyncRecordTypes>;
  /** Both orgs' currencies, what a row in one the target lacks is written in: see `readRunCurrencies`. */
  currencies: () => Promise<RunCurrencies | undefined>;
  /** Both orgs' standard price books, matched by the run: see `readStandardPricebooks`. */
  standardPricebooks: () => Promise<StandardPricebooks | undefined>;
  findInTarget: OrchestratorFindFn;
  /** The ids an object's read returns, asked for alone: see `SyncOrchestratorDeps.readSourceIds`. */
  readSourceIds: (objectConfig: SyncObjectConfig) => Promise<string[]>;
  /** The rows of a statement over the source: see `SyncOrchestratorDeps.readSourceRows`. */
  readSourceRows: SourceRowsFn;
  /** The bound of a read, and what is told of related records past it. */
  sourceBound: NonNullable<SyncOrchestratorDeps['sourceBound']>;
  /** Of an account's or a contact's records, those of person accounts: see `SyncOrchestratorDeps.countPersonAccounts`. */
  countPersonAccounts: (objectConfig: SyncObjectConfig, read?: SourceRead) => Promise<number>;
  /** What a delta configuration asks both orgs: see `SyncDelta`. */
  deltaReads: SyncDeltaReads;
  /** The target's objects a person works with: see `SyncOrchestratorDeps.targetObjects`. */
  targetObjects: NonNullable<SyncOrchestratorDeps['targetObjects']>;
  /** What a configuration that copies files reads and writes: see `SyncFiles`. */
  files: SyncFileDeps;
  /** What deletes in the target, but for the records someone changed since the run began to read them. */
  look: ReturnType<typeof lookOver>;
  /** The most records of one object either read holds (`sandforge.sync.maxRecordsPerObject`). */
  readCap: number;
  /** The objects whose read of the source the bound cut, as the reads went. */
  cutAtReadCap: ReadonlySet<string>;
}

/**
 * Who answers for the emails of a run nobody is asked about, and what lifts
 * its refusal. A pipeline's step is answered by the Approval before it — the
 * answer the step's run carries (`withGivenAnswer`) — and nothing else; a
 * schedule by no one. A run from the page is asked: only a lease that does not
 * hold what it was to keep quiet refuses it.
 */
export function syncEmailsAnswerOf(policy: SyncGatePolicy): {
  emailsAccepted?: boolean;
  emailsLiftedBy: string;
} {
  if (policy === 'ask') {
    return {
      emailsLiftedBy: 'Untick Mute automation to be asked about them and sync all the same',
    };
  }
  const given = liveAnswer();
  return given
    ? {
        emailsAccepted: given.approved,
        emailsLiftedBy: 'Approve an Approval step put before this Sync step to sync all the same',
      }
    : {
        emailsLiftedBy:
          'Run it from the Sync page, which asks before it writes, to sync all the same',
      };
}

/**
 * Domain handler for sync-related webview-to-extension messages.
 *
 * Routes sync:* message types to schema description and data synchronization
 * operations between Salesforce orgs, with production guard checks,
 * performance tracking, retry, timeout, bulk API, and field type validation.
 * Record writes are delegated to {@link BulkDataWriter}; this handler only
 * orchestrates message handling, guards, and progress channels.
 */
export class SyncOpsHandler implements DomainHandler {
  /**
   * Set of active operation IDs being tracked.
   * Used to ensure cleanup happens exactly once in all code paths.
   */
  private readonly activeOperationIds = new Set<string>();

  /** Tracks DML operations to prevent duplicate submissions. */
  private readonly dmlTracker = new DmlOperationTracker();

  /** Persistence facade for sync configurations. */
  private readonly syncConfigStore: SyncConfigStore;

  /** Background operation registry for detached execution. */
  private registry?: BackgroundOperationRegistry;

  /**
   * Execution-history logger. Injected by ExtensionHandlers so every completed
   * sync lands in SyncHistoryStore (powers the sync:history:* read surface).
   */
  private historyLogger?: SyncExecutionLogger;

  /** Live operation tracker feeding the Monitor "live operations" panel. */
  private liveTracker?: LiveOperationTracker;

  /** The pause of each run under way, by its operation id: what `sync:pause` sets. */
  private readonly pauseGates = new Map<string, PauseGate>();

  /** Where every run keeps what it creates, for its removal. */
  private runCreations?: SyncRunCreations;

  /**
   * The DataOps backup store, where a run keeps the values of what it writes
   * over before it writes (`syncOverwrites`). Without it, or without
   * {@link runCreations}, nothing is kept and an update cannot be taken back.
   */
  private backupRecords?: BackupRecordFiles;

  /**
   * What reads the target's automation for a run's write gate: the handler's
   * own reader, as Forge reads it, loaded the first time a run needs it,
   * unless another is set.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames) => (await this.ownReader()).read(orgId, objectApiNames),
  };
  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;

  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {
    this.syncConfigStore = new SyncConfigStore(deps.configStore);
  }

  /**
   * Another reader of the target's automation than the handler's own: a run's
   * write gate counts the emails the target's flows send as its records go in.
   */
  setTargetAutomation(reader: Pick<TargetAutomationReader, 'read'>): void {
    this.targetAutomation = reader;
  }

  /** The handler's own reader of the target's automation, as Forge reads it, off the activation path. */
  private ownReader(): Promise<TargetAutomationReader> {
    this.reader ??= import('../../modules/forge/TargetAutomationReader.js').then(
      ({ TargetAutomationReader, targetAutomationQueries }) =>
        new TargetAutomationReader(
          targetAutomationQueries((orgId) =>
            getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager),
          ),
        ),
    );
    return this.reader;
  }

  /**
   * The mode of the editor's `sandforge.anonymization.mode`, for every run
   * started here: the page's, a schedule's, a pipeline's. The command line
   * hands its host no such setting: a run there goes as its line says.
   */
  anonymizationMode(): RunAnonymizationMode {
    return runModeOf(
      anonymizationModeSettingOf(
        this.deps.services?.getSandforgeSetting?.<unknown>('anonymization.mode', 'ask'),
      ),
    );
  }

  /**
   * What a run started here anonymizes with: the mode of the editor's setting
   * ({@link anonymizationMode}), the salt kept in VS Code's secret storage,
   * made by the first run that asks for one, as a Frozen extraction makes it,
   * the source's classification, and the names of its people and companies.
   */
  private async anonymizationFor(
    sourceConn: SyncReaders['sourceConn'],
  ): Promise<SyncAnonymizationDeps> {
    const { syncAnonymizationOf } = await import('../../modules/sync/syncAnonymization.js');
    const { syncNamesOf } = await import('../../modules/sync/syncNames.js');
    return syncAnonymizationOf(
      this.anonymizationMode(),
      secretStorageSaltKeeper(this.deps.secretVault),
      toolingReadOf(sourceConn),
      syncNamesOf(sourceConn),
    );
  }

  /** `sandforge.safety.confirmAboveRecords`: the volume past which a run asks before it writes; 0 never asks. */
  private confirmAboveRecords(): number {
    const value = this.deps.services?.getSandforgeSetting?.<unknown>(
      'safety.confirmAboveRecords',
      DEFAULT_CONFIRM_ABOVE_RECORDS,
    );
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : DEFAULT_CONFIRM_ABOVE_RECORDS;
  }

  /**
   * `sandforge.sync.maxRecordsPerObject`: the most records of one object a
   * run reads, of either org, within the bounds a run holds (`syncReadCapOf`).
   */
  private readCap(): number {
    return syncReadCapOf(
      this.deps.services?.getSandforgeSetting?.<unknown>('sync.maxRecordsPerObject', undefined),
    );
  }

  /**
   * What a run of `config` is held to before its first write, and a
   * simulation of it measured by (`SyncRunGate`): its records against the
   * target's data storage, its daily emails, whether the target delivers them
   * and the setting's volume, asked of the user through Production Guard's
   * confirmation when someone started it, and refused past the emails when
   * nobody watches it — and, where the target delivers them, unless the
   * Approval before a pipeline's step answered for them.
   *
   * @param policy - Who answers for the run (`SyncGatePolicy`).
   * @param checkpointFirst - The checkpoint the run takes of what it writes
   *   before its first write, when asked: counted in its requests and asked
   *   about at its gate, taken once the question is answered.
   * @param mutePlan - The mute the run holds the lease of while it writes,
   *   once planned: the lease's requests counted with the run's.
   * @param wouldStop - Told what a run a simulation measures would be stopped for.
   */
  private writeGateFor(
    config: SyncConfig,
    readers: Pick<SyncReaders, 'sourceConn' | 'targetConn' | 'describeTargetFields'>,
    policy: SyncGatePolicy,
    readAutomation?: SyncWriteMeasures['readAutomation'],
    checkpointFirst?: SyncCheckpointFirst,
    mutePlan?: SyncWriteMeasures['mutePlan'],
    wouldStop?: (stops: readonly SyncGateStop[]) => void,
  ): SyncWriteGate {
    const { targetConn } = readers;
    const target = this.deps.orgManager.getOrg(config.targetOrgId);
    const guard = this.deps.infraServices?.productionGuard;
    const emailsAnswer = syncEmailsAnswerOf(policy);
    return syncWriteGate(
      {
        // Read for the target by its id, as Forge's, Seed's and Autopilot's
        // gates read it: less what runs from this machine wrote to it that it
        // has not counted yet, what it says noted for the gates after it.
        readStorage: () =>
          new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('sync:limits', () =>
            readDataStorage(limitsOfOrg(targetConn, config.targetOrgId)),
          ),
        readApiBudget: () =>
          new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('sync:limits', () =>
            readApiBudget(targetConn),
          ),
        readAutomation: readAutomation ?? this.targetAutomationOf(config),
        readLimits: () =>
          new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('sync:limits', () =>
            readEmailLimits(targetConn),
          ),
        // As the user the run writes as, once something that still runs may
        // send an email: one line of anonymous Apex that sends nothing, never
        // in a production org, where a person may still run a sync.
        readDeliverability: () =>
          guardTierOf(target) === 'production'
            ? Promise.resolve(NO_APEX_IN_PRODUCTION)
            : readEmailDeliverability(targetConn),
        emails: {
          target: orgDisplayName(target, config.targetOrgId),
          accepted: emailsAnswer.emailsAccepted === true,
          keepsAddresses: config.keepContactPoints === true,
        },
        confirmAboveRecords: this.confirmAboveRecords(),
        // The threshold the run's writer sends a job past, its requests priced by it.
        bulkThreshold: robustnessConfigOf(this.deps).bulk.threshold,
        datesRead: (objects) =>
          datesIn(config.targetOrgId).readsAtMost(objects) +
          syncLeftReads(config, this.anonymizationMode(), objects),
        ...(checkpointFirst ? { checkpointFirst } : {}),
        ...(mutePlan ? { mutePlan } : {}),
        // The target's records a bidirectional run compares its rows with go
        // through the read's retry (`readersFor`): sent again past a passing
        // failure, said, not counted.
        ...(config.direction === 'bidirectional'
          ? {
              comparesTarget: true,
              readRetries: robustnessConfigOf(this.deps).retry.maxRetries,
            }
          : {}),
        // The fields that read names, from the describe the run holds: an
        // object too wide for one statement is read in column groups.
        targetFields: async (objectApiName) =>
          comparedFieldsOf(await readers.describeTargetFields(objectApiName)),
        // Who the source is read as, once for the run: said on Review, never asked.
        readAs: readAsOnce(readers.sourceConn),
      },
      {
        policy,
        org: orgDisplayName(target, config.targetOrgId),
        orgTier: guardTierOf(target),
        ...(guard ? { confirm: (question: WriteConfirmation) => guard.confirmRun(question) } : {}),
        emailsLiftedBy: emailsAnswer.emailsLiftedBy,
      },
      wouldStop,
    );
  }

  /**
   * Set the background operation registry for detached execution.
   * Called from ExtensionHandlers after construction.
   *
   * @param registry - The shared BackgroundOperationRegistry instance.
   */
  setRegistry(registry: BackgroundOperationRegistry): void {
    this.registry = registry;
  }

  /** What the target of `config` runs on the objects asked about. */
  private targetAutomationOf(config: SyncConfig): SyncWriteMeasures['readAutomation'] {
    const reader = this.targetAutomation;
    return (objects) =>
      new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout('sync:automation', () =>
        reader.read(config.targetOrgId, objects),
      );
  }

  /** The mute of a run into `targetConn`, planned from what was read of it, nothing assigned. */
  private mutePlanOf(
    targetConn: Parameters<typeof muteOrgOf>[0],
  ): Parameters<typeof mutingSyncWriteGate>[2] {
    return (read) =>
      muteForRun(async () => muteOrgOf(targetConn), read, {
        ...this.muteLeases,
        writes: syncRunWrites,
      });
  }

  /** Where and how a run that mutes keeps its lease, in place of the home directory's. */
  setMuteLeases(options: MuteLeaseOptions): void {
    this.muteLeases = options;
  }

  /** Where and how the mute leases are kept, when not the home directory's. */
  private muteLeases: MuteLeaseOptions = {};

  /**
   * Inject the sync execution-history logger.
   *
   * @param logger - The shared SyncExecutionLogger instance.
   */
  setHistoryLogger(logger: SyncExecutionLogger): void {
    this.historyLogger = logger;
  }

  /**
   * Inject the live operation tracker so sync executions show up in the
   * Monitor "live operations" panel. Called from ExtensionHandlers.
   *
   * @param tracker - The shared LiveOperationTracker instance.
   */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /**
   * Inject where every run keeps what it creates in its target, as it writes
   * it: a run from the page, a re-run, a schedule's and a pipeline's alike.
   * Without it a run keeps nothing, and cannot be taken back.
   *
   * @param store - The file-backed store of each run's creations.
   */
  setRunCreations(store: SyncRunCreations): void {
    this.runCreations = store;
  }

  /**
   * Inject the DataOps backup store: a run keeps there, before it writes, the
   * values the records it writes over hold, listed on the Restore tab as a
   * backup of the target, and its removal gives them back.
   */
  setBackupRecordStore(store: BackupRecordFiles): void {
    this.backupRecords = store;
  }

  /**
   * The checkpoints of this window, which a run asked to take one of what it
   * writes before its first write (Checkpoint first) takes it through, as
   * every module's run does. Unset, such a run is refused, nothing written.
   */
  setBeforeRunCheckpoints(checkpoints: BeforeRunCheckpoints): void {
    this.beforeRunCheckpoints = checkpoints;
  }

  /** See {@link setBeforeRunCheckpoints}. */
  private beforeRunCheckpoints?: BeforeRunCheckpoints;

  /**
   * The checkpoint a run of `config` asked to take first, bound to the run:
   * scoped at its gate from the objects it writes and what still runs as it
   * writes them, taken once its question is answered and before the mute's
   * lease — under the run's Stop, its progress the run's, named on the run's
   * file — and only the run's own file, by its id, left out of what refuses
   * it. A simulation scopes it, and never takes it.
   *
   * @param run - The run's Stop and its file; absent for a simulation.
   */
  private runCheckpointOf(
    config: SyncConfig,
    operationId: string,
    request: RunCheckpointRequest,
    run?: { signal: AbortSignal; recorder?: Pick<SyncCreationRecorder, 'checkpoint'> },
  ): SyncRunCheckpoint {
    const checkpoints = this.beforeRunCheckpoints;
    // The run's file is kept under its operation id, and written by this
    // process: that file alone does not refuse its own checkpoint.
    const own = { runId: operationId };
    let ask: BeforeRunAsk | undefined;
    let planned: RunCheckpointEstimate | undefined;
    let taken: RunCheckpointTaken | undefined;
    let refusal: CheckpointRefusal | undefined;
    return {
      gate: {
        scope: async (written, running) => {
          if (!checkpoints) throw new Error(NO_CHECKPOINTS_HERE);
          ask = {
            module: 'sync',
            orgId: config.targetOrgId,
            operationId,
            written: [...written],
            running,
            request,
          };
          planned = await checkpoints.scope(ask, own);
          refusal = planned.refusal;
          return planned;
        },
        take: async (estimate) => {
          if (!checkpoints || !ask) throw new Error(NO_CHECKPOINTS_HERE);
          const outcome = await checkpoints.take(ask, own, {
            planned: estimate,
            ...(run
              ? {
                  signal: run.signal,
                  onProgress: (progress) => {
                    const label = beforeRunProgressWords(progress.percentage);
                    const percent = Math.round(progress.percentage);
                    const { processedObjects, totalObjects } = progress;
                    sendOperationProgress(
                      this.deps,
                      operationId,
                      percent,
                      processedObjects,
                      totalObjects,
                      label,
                    );
                    this.liveTracker?.updateProgress(
                      operationId,
                      percent,
                      processedObjects,
                      totalObjects,
                      label,
                    );
                  },
                }
              : {}),
          });
          if (outcome.taken) {
            taken = outcome.checkpoint;
            run?.recorder?.checkpoint?.(outcome.checkpoint);
          } else if ('refusal' in outcome) {
            refusal = outcome.refusal;
          }
          return outcome;
        },
      },
      planned: () => planned,
      taken: () => taken,
      refusal: () => refusal,
    };
  }

  /**
   * What becomes of the checkpoint a run took first, once the run has ended:
   * kept when it sent a write, whatever became of the run after; deleted when
   * it sent none — its lease refused after the take, its Stop before its first
   * write. A checkpoint the store would not delete, or could not be told of,
   * stays, and is said in the log.
   */
  private async settleRunCheckpoint(
    checkpoint: SyncRunCheckpoint | undefined,
    wrote: boolean,
    operationId: string,
  ): Promise<RunCheckpointInfo | undefined> {
    const taken = checkpoint?.taken();
    if (!taken || !this.beforeRunCheckpoints) return undefined;
    try {
      return await this.beforeRunCheckpoints.settle(taken, wrote);
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] sync ${operationId}: the checkpoint '${taken.name}' taken before the run is ` +
          `kept: ${extractErrorMessage(err)}`,
      );
      return taken;
    }
  }

  /**
   * Whether a run is still under way in this window: its creations are still
   * being written, and no removal may take them meanwhile.
   *
   * @param operationId - The run's id, which its creations are kept under.
   */
  isRunning(operationId: string): boolean {
    return this.activeOperationIds.has(operationId);
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!SYNC_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'sync:describe-global':
        await this.handleDescribeGlobal(msg);
        return true;
      case 'sync:describe-fields':
        await this.handleDescribeFields(msg);
        return true;
      case 'sync:execute':
        await this.handleExecute(msg);
        return true;
      case 'sync:simulate':
        await this.handleSimulate(msg);
        return true;
      case 'sync:write-order':
        await this.handleWriteOrder(msg);
        return true;
      case 'sync:pause':
        await this.handleRunControl(msg, 'pause');
        return true;
      case 'sync:resume':
        await this.handleRunControl(msg, 'resume');
        return true;
      case 'sync:config:save':
        await this.handleConfigSave(msg);
        return true;
      case 'sync:config:load':
        await this.handleConfigLoad(msg);
        return true;
      case 'sync:config:list':
        await this.handleConfigList(msg);
        return true;
      case 'sync:config:delete':
        await this.handleConfigDelete(msg);
        return true;
      case 'sync:config:reset-delta':
        await this.handleConfigResetDelta(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * Refuse a configuration a transform rule of which names no field, before
   * anything is read, written or saved: run, the rule would change every
   * field of every record (`fieldlessTransformRules`). Said on `channel` by
   * its code, with each such rule and its object for the page to name in its
   * language; the message is English, and ends with `undone`.
   *
   * @returns Whether it was refused.
   */
  private refusedFieldless(
    msg: InboundRequest,
    config: { objects: Parameters<typeof fieldlessTransformRules>[0] },
    context: string,
    channel: string,
    undone: string,
  ): boolean {
    const rules = fieldlessTransformRules(config.objects);
    if (rules.length === 0) return false;
    sendHandlerError(
      this.deps,
      context,
      channel,
      msg,
      new Error(`${fieldlessTransformRefusal(rules)} ${undone}`),
      { code: TRANSFORM_RULE_NO_FIELD, extraPayload: { rules } },
    );
    return true;
  }

  /**
   * Save a sync configuration. One a transform rule of which names no field
   * is refused: a schedule of it could only ever be refused. A new one under
   * a name another saved configuration has, or a saved one renamed to it, is
   * refused by the code the page words, as Migration's save refuses it: the
   * wizard named every configuration after its pair of orgs, and Migration
   * then refused that name as taken. One sent without an id is given a new
   * one, which the answer names, as a Seed template or a pipeline is, and
   * the dates it lacks: saved as sent, it was kept under
   * `sync:config:undefined`, where the next one replaced it.
   */
  private async handleConfigSave(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const asked = syncConfigSentFor(msg);
    const parsed = validatePayload(
      syncConfigSavePayloadSchema,
      msg,
      'sync:error',
      this.deps,
      syncConfigRefusedAs(asked),
    );
    if (!parsed) return;
    // A file imported is held to its keys: the save drops one no run reads.
    const unread = parsed.file === undefined ? [] : syncConfigKeyIssues(parsed.file);
    if (unread.length > 0) {
      const refusal = new Error(syncFileKeysRefused(unread));
      const issues = unread.map(({ path, message }) => ({ path: path.join('.'), message }));
      sendHandlerError(this.deps, 'sync:config:save', 'sync:error', msg, refusal, {
        // The code whose issues a page says in its language, as a schema's.
        code: 'INVALID_PAYLOAD',
        extraPayload: { issues },
      });
      return;
    }
    if (
      this.refusedFieldless(
        msg,
        parsed.config,
        'sync:config:save',
        'sync:error',
        SYNC_CONFIG_UNDONE[asked],
      )
    ) {
      return;
    }
    try {
      const sent = parsed.config as unknown as Partial<SyncConfig>;
      const now = new Date().toISOString();
      const config = {
        ...sent,
        id: sent.id ?? crypto.randomUUID(),
        createdAt: sent.createdAt ?? now,
        updatedAt: sent.updatedAt ?? now,
      } as SyncConfig;
      if (syncConfigNameRefused(this.syncConfigStore.list(), config.id, config.name)) {
        // Refused, it names the id it was sent with, never one it was not saved under.
        const refused = buildResponse(this.deps, msg, 'sync:config:save:response', {
          success: false,
          id: sent.id,
          code: 'DUPLICATE_NAME',
        });
        this.deps.broker.postToWebview(refused);
        this.deps.log(`[TX] ${refused.type} id=${refused.id} DUPLICATE_NAME`);
        return;
      }
      this.syncConfigStore.save(config);
      const response = buildResponse(this.deps, msg, 'sync:config:save:response', {
        success: true,
        id: config.id,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:config:save', 'sync:error', msg, err);
    }
  }

  /** Load a sync configuration by ID. */
  private async handleConfigLoad(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(syncConfigIdPayloadSchema, msg, 'sync:error', this.deps);
    if (!parsed) return;
    try {
      const config = this.syncConfigStore.load(parsed.id);
      const response = buildResponse(this.deps, msg, 'sync:config:load:response', {
        config: (config as unknown as Record<string, unknown>) ?? null,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:config:load', 'sync:error', msg, err);
    }
  }

  /** List all sync configurations (summary view). */
  private async handleConfigList(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const configs = this.syncConfigStore.list();
      const summaries: SyncConfigSummary[] = configs.map((c) => {
        const delta = this.syncConfigStore.loadDelta(c.id);
        const textsOwed = textsOwedOf(delta, c);
        return {
          id: c.id,
          name: c.name,
          description: c.description,
          updatedAt: c.updatedAt,
          mode: c.mode,
          propagateDeletes: c.propagateDeletes === true,
          watermarks: delta.kind === 'stored' ? delta.state.entries.length : 0,
          ...(textsOwed ? { textsOwed } : {}),
          sourceOrgId: c.sourceOrgId,
          targetOrgId: c.targetOrgId,
        };
      });
      const response = buildResponse(this.deps, msg, 'sync:config:list:response', {
        configs: summaries,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:config:list', 'sync:error', msg, err);
    }
  }

  /** Delete a sync configuration by ID. */
  private async handleConfigDelete(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(syncConfigIdPayloadSchema, msg, 'sync:error', this.deps);
    if (!parsed) return;
    try {
      const success = this.syncConfigStore.delete(parsed.id);
      // And which record of the target each record of its runs became: no
      // run of it reads them again.
      await this.runCreations
        ?.idMap()
        .delete(parsed.id)
        .catch((err: unknown) =>
          this.deps.log(`[WARN] sync:config:delete ${parsed.id}: ${extractErrorMessage(err)}`),
        );
      const response = buildResponse(this.deps, msg, 'sync:config:delete:response', { success });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:config:delete', 'sync:error', msg, err);
    }
  }

  /**
   * "Run full next time": clear the watermarks of a saved configuration, so
   * its next run reads every object whole. A configuration that is not saved
   * has none, and is refused rather than answered as cleared.
   */
  private async handleConfigResetDelta(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(syncConfigIdPayloadSchema, msg, 'sync:error', this.deps);
    if (!parsed) return;
    try {
      if (!this.syncConfigStore.load(parsed.id)) {
        throw new Error('This configuration is no longer saved: there is nothing to reset.');
      }
      const cleared = this.syncConfigStore.clearDelta(parsed.id);
      const response = buildResponse(this.deps, msg, 'sync:config:reset-delta:response', {
        success: true,
        id: parsed.id,
        cleared,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} cleared=${cleared}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:config:reset-delta', 'sync:error', msg, err);
    }
  }

  /**
   * Where a delta run keeps its watermarks: beside the saved configuration of
   * the same id, and nowhere for one that is not saved.
   */
  private deltaStoreFor(): SyncDeltaStore {
    return this.syncConfigStore.deltaStore();
  }

  /**
   * Where a run keeps the files it copied: beside the saved configuration of
   * the same id, and nowhere for one that is not saved, which copies none.
   */
  private fileStoreFor(): SyncFileStore {
    return this.syncConfigStore.fileStore();
  }

  /**
   * Where a run of a saved configuration keeps which record of the target
   * each source record it wrote became, and reads what earlier runs wrote:
   * on disk beside what every run created (`SyncIdMap`), for a saved
   * configuration alone. Nowhere in a window that keeps no run's creations.
   */
  private idMapFor(): SyncIdMapStore | undefined {
    const creations = this.runCreations;
    if (!creations) return undefined;
    return savedConfigIdMap(creations.idMap(), (configId) =>
      this.syncConfigStore.isSaved(configId),
    );
  }

  /**
   * The runs this window keeps, as a run of `config` reads them before its
   * first write (`earlierRunOpen`): its target by the names a run's file
   * gives it, a run under way here never read as stopped, and the way out as
   * the panel words it. Nothing in a window that keeps no run's creations.
   */
  private earlierRunsFor(config: SyncConfig): EarlierRuns | undefined {
    const runs = this.runCreations;
    if (!runs) return undefined;
    const { sourceOrganizationId, ...target } = organizationIdsNowOf(this.deps, config);
    return {
      list: () => runs.list(),
      pathOf: (runId) => runs.pathOf(runId),
      target: { targetOrgId: config.targetOrgId, ...target },
      ...(sourceOrganizationId !== undefined ? { sourceOrganizationId } : {}),
      running: (runId) => this.isRunning(runId),
      wayOut: panelWayOut,
    };
  }

  /**
   * What keeps a run of `config` apart from another run of it going on, from
   * the page, a schedule, a pipeline or another window (`syncRunLock`): a
   * lock beside the pairs its runs share. Nothing in a window that keeps none.
   * A pipeline the command line runs hosts this handler: its run is said there.
   */
  private runLockFor(config: SyncConfig): SyncRunLock | undefined {
    const runs = this.runCreations;
    if (!runs) return undefined;
    return syncRunLockIn({
      storagePath: runs.storagePath,
      ranFrom: this.deps.services?.runsFrom === 'commandLine' ? 'commandLine' : 'editor',
      target: organizationIdNowOf(this.deps, config.targetOrgId) ?? config.targetOrgId,
      isSaved: (configId) => this.syncConfigStore.isSaved(configId),
      log: (line) => this.deps.log(`[SYNC] ${line}`),
    });
  }

  /**
   * Record a finished run — succeeded, partial, or failed with whatever it
   * wrote before it failed — in the audit trail and the lineage.
   *
   * A run the user cancelled is recorded as cancelled once it wrote a record,
   * carried a deletion or had one refused, its counts saying which; stopped,
   * under the code of a run cancelled before it wrote, when it had done none.
   * It was recorded as partial, or failed, as a run the org cut short is.
   * One its own file stopped, which nobody cancelled, is recorded as it ended,
   * under the code that names why.
   */
  private recordRun(
    config: SyncConfig,
    operationId: string,
    result: SyncExecutionResult,
    guardDecision: GuardDecision | undefined,
    triggeredBy: SyncHistoryEntry['triggeredBy'],
    emails?: RunEmailsSaid,
  ): void {
    const objects = syncAuditObjects(result.objectResults ?? []);
    const outcome = syncAuditOutcome(result, objects);
    recordWriteRun(this.deps, {
      action: 'sync_execute',
      module: 'sync',
      operationId,
      orgId: config.targetOrgId,
      outcome,
      ...(result.stoppedByFile
        ? { code: RUN_FILE_UNWRITTEN }
        : outcome === 'stopped'
          ? { code: RUN_CANCELLED }
          : {}),
      guard: guardDecision,
      objects,
      source: { origin: 'org', orgId: config.sourceOrgId },
      // What started it: the page, a re-run, a schedule or a pipeline;
      // whether the target delivered the emails of what still ran; and what
      // became of the emails and phone numbers it wrote, counted.
      details: {
        triggeredBy,
        ...runEmailsDetailsOf(emails),
        ...contactPointsAudit(result.contactPoints).details,
      },
      ...(result.mutedAutomation ? { muted: auditMutedOf(result.mutedAutomation) } : {}),
      // The checkpoint it took first and kept: what a rewind to before it goes to.
      ...(result.checkpoint?.state === 'taken'
        ? { checkpointId: result.checkpoint.checkpointId }
        : {}),
    });
  }

  /** Record a run refused before the guard could judge it, by the code of the refusal. */
  private recordRefused(operationId: string, targetOrgId: string, code: string): void {
    recordWriteRun(this.deps, {
      action: 'sync_execute',
      module: 'sync',
      operationId,
      orgId: targetOrgId,
      outcome: 'stopped',
      code,
    });
  }

  /** Record a run Production Guard stopped before it wrote anything. */
  private recordStopped(operationId: string, targetOrgId: string, decision: GuardDecision): void {
    recordWriteRun(this.deps, {
      action: 'sync_execute',
      module: 'sync',
      operationId,
      orgId: targetOrgId,
      outcome: 'stopped',
      guard: decision,
    });
  }

  /** The Production Guard request a run of `config` is judged by: see {@link syncGuardRequest}. */
  private buildGuardRequest(config: SyncConfig): OperationRequest {
    return syncGuardRequest(config, this.deps.orgManager.getOrg(config.targetOrgId));
  }

  /**
   * Refuse the run before anything is written when a field it copies cannot
   * hold the value it is given.
   *
   * Both orgs are described per object and every field the write sends
   * verbatim is compared: the mapped pairs, and the same-named fields of every
   * field that goes as read — all of them when the object has no mapping. A
   * field the object excludes, or a mapping takes elsewhere, is not sent. A
   * mapping whose value a transform rewrites is not judged on its
   * source type, and target fields nobody can write are left to the org.
   * Without this, a text field mapped onto a date field was only discovered
   * record by record by Salesforce, after the run had started writing.
   *
   * @throws {Error} Naming every mismatched pair, when at least one is found.
   */
  private async assertFieldTypesMatch(
    config: SyncConfig,
    sourceConn: Awaited<ReturnType<typeof getJsforceConnection>>,
    targetConn: Awaited<ReturnType<typeof getJsforceConnection>>,
    describeTimeoutMs: number,
  ): Promise<void> {
    const validator = new FieldTypeValidator();
    const mismatches: string[] = [];
    const toDescriptor = (f: DescribedField): FieldDescriptor => ({
      apiName: f.name,
      type: f.type,
    });

    for (const object of config.objects) {
      // A delete writes no field value.
      if (object.operation === 'delete') continue;
      const name = object.objectApiName;
      const timeout = new TimeoutManager(describeTimeoutMs);
      // Cached per org and object: a Quick Sync has just described the same
      // objects on the same orgs to build its mapping, and each describe here
      // carries its own timeout — describing twice doubled the chances of
      // running out of one and ending the run before it wrote anything.
      const [sourceDesc, targetDesc] = await Promise.all([
        timeout.withTimeout(`describe-source-${name}`, () =>
          describeCached(config.sourceOrgId, name, () => sourceConn.describe(name)),
        ),
        timeout.withTimeout(`describe-target-${name}`, () =>
          describeCached(config.targetOrgId, name, () => targetConn.describe(name)),
        ),
      ]);
      const sourceFields = parseDescribedFields(sourceDesc, name, 'source').map(toDescriptor);
      const targetFields = parseDescribedFields(targetDesc, name, 'target')
        .filter((f) => f.createable || f.updateable)
        .map(toDescriptor);

      // A mapping renames its field and every other goes as read, under its
      // own name (`mapFields`): those are compared by name, as they all were
      // when the object had no mapping. Compared as mapped pairs alone, the
      // fields an object with one rename sent as read went unjudged.
      // An SFDMU import's query that names its fields writes those alone
      // (`withFieldsOfItsQuery`), and only they are judged.
      const written = withFieldsOfItsQuery(object, {
        creatable: new Set(targetFields.map((f) => f.apiName)),
      });
      const notAsRead = notSentAsRead(written.fieldMappings, written.excludedFields);
      const pairs: Array<Record<string, string>> = [
        Object.fromEntries(
          sourceFields
            .filter((f) => !notAsRead.has(f.apiName.toLowerCase()))
            .map((f) => [f.apiName, f.apiName]),
        ),
        ...object.fieldMappings
          .filter((m) => VERBATIM_MAPPING_TYPES.has(m.type))
          .map((m) => ({ [m.sourceField]: m.targetField })),
      ];

      for (const mapping of pairs) {
        for (const e of validator.validateMapping(sourceFields, targetFields, mapping).errors) {
          mismatches.push(
            `${name}.${e.sourceField} (${e.sourceType}) -> ${name}.${e.targetField} (${e.targetType})`,
          );
        }
      }
    }

    if (mismatches.length === 0) return;
    const named = mismatches.slice(0, MAX_REPORTED_FIELD_MISMATCHES).join('; ');
    const more =
      mismatches.length > MAX_REPORTED_FIELD_MISMATCHES
        ? ` and ${mismatches.length - MAX_REPORTED_FIELD_MISMATCHES} more`
        : '';
    // Leaving the field out is a way too, the one a run that need not copy
    // the field takes, and the refusal never named it.
    throw new Error(
      `Field types do not match between the orgs, so the sync was not started and nothing ` +
        `was written: ${named}${more}. Map each field onto a field of a compatible type, ` +
        `convert the value with a transform, or leave the field out: Exclude as its mapping ` +
        `on the Field Mapping step, or in the object's excludedFields in a saved configuration.`,
    );
  }

  private async handleDescribeGlobal(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(syncDescribeGlobalPayloadSchema, msg, 'sync:error', this.deps);
    if (!parsed) return;
    const config = robustnessConfigOf(this.deps);

    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );

      const timeout = new TimeoutManager(config.timeouts.describeGlobal);
      const result = await timeout.withTimeout('describe-global', () => conn.describeGlobal());
      checkApiLimits(conn.limitInfo, 'sync:describe-global');

      // The objects no copy writes are left out — files, users, metadata,
      // history, sharing and the platform's own records — and the bridge
      // refuses a config naming one: the list Forge and Autopilot read.
      const copyable = result.sobjects.filter(
        (s: { name: string; queryable: boolean }) => s.queryable && !syncCannotCopy(s.name),
      );
      let objects: string[];
      const unwritable: Array<{ objectApiName: string; why: 'notInTarget' | 'notCreateable' }> = [];
      if (parsed.targetOrgId === undefined) {
        objects = copyable
          .filter((s: { createable: boolean }) => s.createable)
          .map((s: { name: string }) => s.name);
      } else {
        // Asked with the target, what the user may create is read where the
        // run writes. Read from the source alone, the list held only what the
        // source's user may create — reading needs no Create — and a
        // read-only source user got an empty picker, "No objects configured".
        const targetConn = await getJsforceConnection(
          parsed.targetOrgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        );
        const target = await timeout.withTimeout('describe-global', () =>
          targetConn.describeGlobal(),
        );
        checkApiLimits(targetConn.limitInfo, 'sync:describe-global target');
        const inTarget = new Map<string, { createable: boolean; updateable: boolean }>(
          target.sobjects.map((t: { name: string; createable: boolean; updateable: boolean }) => [
            t.name,
            { createable: t.createable, updateable: t.updateable },
          ]),
        );
        objects = [];
        for (const s of copyable as Array<{ name: string; createable: boolean }>) {
          const there = inTarget.get(s.name);
          if (there && (there.createable || there.updateable)) {
            objects.push(s.name);
            continue;
          }
          // An object neither org's user may create is one no copy writes, as
          // the platform's own records are: left out as before. One the
          // source's user may create is shown, with why it cannot be picked.
          if (!s.createable) continue;
          unwritable.push({ objectApiName: s.name, why: there ? 'notCreateable' : 'notInTarget' });
        }
      }

      const response = buildResponse(this.deps, msg, 'sync:describe-global:response', {
        objects,
        ...(unwritable.length > 0 ? { unwritable } : {}),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:describe-global', 'sync:error', msg, err);
    }
  }

  private async handleDescribeFields(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(syncDescribeFieldsPayloadSchema, msg, 'sync:error', this.deps);
    if (!parsed) return;
    const payload = parsed;
    const config = robustnessConfigOf(this.deps);

    try {
      const sourceConn = await getJsforceConnection(
        payload.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const targetConn = await getJsforceConnection(
        payload.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );

      const timeout = new TimeoutManager(config.timeouts.describe);
      const [sourceDesc, targetDesc] = await Promise.all([
        timeout.withTimeout('describe-source', () => sourceConn.describe(payload.objectApiName)),
        timeout.withTimeout('describe-target', () => targetConn.describe(payload.objectApiName)),
      ]);
      checkApiLimits(sourceConn.limitInfo, `sync:describe-fields source ${payload.objectApiName}`);
      checkApiLimits(targetConn.limitInfo, `sync:describe-fields target ${payload.objectApiName}`);

      const mapFields = (
        fields: Array<{ name: string; label: string; type: string; createable: boolean }>,
      ) =>
        fields
          .filter((f) => f.createable)
          .map((f) => ({ apiName: f.name, label: f.label, type: f.type }));

      const response = buildResponse(this.deps, msg, 'sync:describe-fields:response', {
        objectApiName: payload.objectApiName,
        sourceFields: mapFields(
          sourceDesc.fields as Array<{
            name: string;
            label: string;
            type: string;
            createable: boolean;
          }>,
        ),
        targetFields: mapFields(
          targetDesc.fields as Array<{
            name: string;
            label: string;
            type: string;
            createable: boolean;
          }>,
        ),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:describe-fields', 'sync:error', msg, err);
    }
  }

  /**
   * `sync:write-order`: the order a run of this configuration writes its
   * objects in, as the run computes it before its first write
   * (`syncWriteOrder`), from the target's describe of each object — the
   * describes the run reads again, cached. What Review shows before anything
   * runs: a run used to write the objects in the order they were added.
   */
  private async handleWriteOrder(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      syncSimulatePayloadSchema,
      msg,
      'sync:error',
      this.deps,
      syncConfigRefusedAs('simulation'),
    );
    if (!parsed) return;
    const config = parsed.config as unknown as SyncConfig;
    try {
      const targetConn = await getJsforceConnection(
        config.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const timeoutMs = robustnessConfigOf(this.deps).timeouts.describe;
      const lookups = new Map<string, WriteLookup[]>();
      for (const object of config.objects) {
        if (object.operation === 'delete') continue;
        const name = object.objectApiName;
        try {
          const described = await new TimeoutManager(timeoutMs).withTimeout(
            `describe-target-${name}`,
            () => describeCached(config.targetOrgId, name, () => targetConn.describe(name)),
          );
          lookups.set(name, lookupsOf(object, targetWriteFieldsOf(described)));
        } catch {
          // Ordered without its lookups, as the run orders it: its write
          // describes it again, and says why it cannot.
        }
      }
      const { order } = orderSyncObjects(config.objects, lookups);
      // And what Review warns of: the encrypted fields a run leaves out.
      const encrypted = await this.encryptedMaskedOf(config, timeoutMs).catch(() => []);
      // And what of their filters a delta run does not follow.
      const filters = await this.filtersNotFollowedOf(config, timeoutMs);
      // And the bound each object is read to, which Review says before a run.
      const response = buildResponse(this.deps, msg, 'sync:write-order:response', {
        order,
        ...(encrypted.length > 0 ? { encrypted } : {}),
        ...(filters.length > 0 ? { filters } : {}),
        readCap: this.readCap(),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:write-order', 'sync:error', msg, err);
    }
  }

  /**
   * Per object a run of `config` writes, the classic encrypted fields the user
   * the source is read as reads masked, which the run leaves out
   * (`SyncOrchestratorDeps.maskedSourceFields`): its View Encrypted Data asked
   * once, each object's describe the cached one. Review said nothing of
   * them, and the run copied the masks.
   */
  private async encryptedMaskedOf(
    config: SyncConfig,
    timeoutMs: number,
  ): Promise<SyncEncryptedFieldsMasked[]> {
    const objects = config.objects.filter((object) => object.operation !== 'delete');
    if (objects.length === 0) return [];
    const sourceConn = await getJsforceConnection(
      config.sourceOrgId,
      this.deps.orgRegistry,
      this.deps.orgManager,
    );
    const masked = maskedEncryptedFields(
      viewsEncryptedDataOnce(
        async (soql) => (await sourceConn.query<Record<string, unknown>>(soql)).records,
      ),
      (name) =>
        new TimeoutManager(timeoutMs).withTimeout(`describe-source-${name}`, () =>
          describeCached(config.sourceOrgId, name, () => sourceConn.describe(name)),
        ),
    );
    const out: SyncEncryptedFieldsMasked[] = [];
    for (const object of objects) {
      const fields = await masked(object.objectApiName);
      if (fields.length > 0) {
        out.push({ objectApiName: object.objectApiName, fields, ...encryptedUnreadOf(masked) });
      }
    }
    return out;
  }

  /**
   * Per object of a delta configuration, what its filter reads that can change
   * while the record does not (`filterNotFollowed`): a record that comes under
   * it that way is read by no delta run. Told from the filter's words alone
   * where the source does not describe the object.
   */
  private async filtersNotFollowedOf(
    config: SyncConfig,
    timeoutMs: number,
  ): Promise<SyncFilterNotFollowed[]> {
    const filtered = config.objects.filter((object) => object.where?.trim());
    if (config.mode !== 'delta' || filtered.length === 0) return [];
    const out: SyncFilterNotFollowed[] = [];
    for (const { objectApiName, where } of filtered) {
      const fields = await (async () => {
        const sourceConn = await getJsforceConnection(
          config.sourceOrgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        );
        return new TimeoutManager(timeoutMs).withTimeout(`describe-source-${objectApiName}`, () =>
          describeCached(config.sourceOrgId, objectApiName, () =>
            sourceConn.describe(objectApiName),
          ),
        );
      })().then(
        (described) => described.fields,
        () => [],
      );
      const reads = filterNotFollowed(objectApiName, where, fields);
      if (reads.length > 0) out.push({ objectApiName, reads });
    }
    return out;
  }

  private async handleExecute(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      syncExecutePayloadSchema,
      msg,
      'sync:error',
      this.deps,
      syncConfigRefusedAs('run'),
    );
    if (!parsed) return;
    if (this.refusedFieldless(msg, parsed.config, 'sync:execute', 'sync:error', NOTHING_DONE)) {
      return;
    }
    await this.startExecution(
      msg,
      parsed.config,
      'manual',
      parsed.muteAutomation === true,
      parsed.checkpointFirst,
    );
  }

  /**
   * `sync:simulate`: what a run of this configuration would do, object by
   * object, with nothing written.
   *
   * Checked at the boundary exactly as a run is, then read and compared by the
   * same engine — the field types of both orgs, each object's read, its
   * mappings, transforms and add-ons, the rows left to the platform and, on a
   * bidirectional run, its conflicts. No guard is consulted and nothing is
   * written to the audit trail or the history: the writer the engine is given
   * refuses every write. It is listed in Live Operations like a run, so its
   * Cancel — and the Sync page's — stop it before its next object.
   */
  private async handleSimulate(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      syncSimulatePayloadSchema,
      msg,
      'sync:error',
      this.deps,
      syncConfigRefusedAs('simulation'),
    );
    if (!parsed) return;
    if (this.refusedFieldless(msg, parsed.config, 'sync:simulate', 'sync:error', NOTHING_READ)) {
      return;
    }
    const operationId = msg.id;
    const config = parsed.config as unknown as SyncConfig;
    const description = syncSimulationWords(config.objects.length);
    const abortController = new AbortController();
    sendOperationStarted(this.deps, operationId, 'sync', description);
    this.liveTracker?.register(operationId, 'sync', description);

    const simulation = this.simulateSync(
      msg,
      config,
      operationId,
      abortController,
      parsed.checkpointFirst,
      undefined,
      undefined,
      parsed.muteAutomation === true,
    );
    if (this.registry) {
      // The registry reads a `failure` status as a failed operation; a
      // simulation that stopped on an error is one.
      const outcome = simulation.then((result) => ({
        status: result === null || result.error ? 'failure' : 'success',
      }));
      this.registry.register(operationId, 'sync', description, outcome, abortController);
    } else {
      await simulation;
    }
  }

  /**
   * Run a simulation in the background and answer it on
   * `sync:simulate:response`; `null` when it could not start, which is said on
   * `sync:error`.
   *
   * @param checkpointFirst - The checkpoint a run would take first: what it
   *   would hold and cost, and the refusal a real run would meet, said and
   *   counted with the run's requests; nothing is taken.
   * @param failed - Told the error a simulation stopped on, beside the page:
   *   a pipeline's dry run, which no page waits on, says it.
   * @param wouldStop - Told what the run would be stopped for when nobody
   *   watches it, as a pipeline's step: the page's own is asked instead.
   * @param muteAutomation - Whether the run would mute the target's
   *   automation: what the mute would do is said and measured by, and the
   *   rules it lifts are not listed; nothing is assigned.
   */
  private async simulateSync(
    msg: InboundRequest,
    config: SyncConfig,
    operationId: string,
    abortController: AbortController,
    checkpointFirst?: RunCheckpointRequest,
    failed?: (err: unknown) => void,
    wouldStop?: (stops: readonly SyncGateStop[]) => void,
    muteAutomation = false,
  ): Promise<SyncSimulationResult | null> {
    const robustnessConfig = robustnessConfigOf(this.deps);
    const failure: OperationFailureContext = {
      module: 'sync',
      operation: msg.type,
      ...objectsFailureContext(config.objects),
    };
    try {
      const readers = await this.readersFor(config, abortController.signal);
      const { DataSync } = await import('../../modules/sync/DataSync.js');
      const { ConflictResolver } = await import('../../modules/sync/ConflictResolver.js');
      const { FieldMappingService } = await import('../../modules/sync/FieldMapping.js');
      const { TransformPipeline } = await import('../../modules/sync/TransformPipeline.js');
      const { rulesMetOver } = await import('../../modules/autopilot/autopilotValidationRules.js');

      // A simulation writes nothing, and its writer says so to anything that
      // tries: the engine never hands it a record, and if it ever did the
      // simulation would stop on this error rather than write.
      const refuse = async (): Promise<never> => {
        throw new Error('A simulation writes nothing: the write it reached was refused.');
      };
      const dataSync = new DataSync({
        insert: refuse,
        update: refuse,
        upsert: refuse,
        delete: refuse,
        describeTargetFields: readers.describeTargetFields,
      });
      if (!this.deps.services) {
        throw new Error(
          'SyncOpsHandler: composition-root services not injected. Wire ExtensionHandlersDeps.services in extension.ts.',
        );
      }
      // The checkpoint a run would take first, scoped as the run's gate
      // scopes it: never taken, since a simulation's gate only measures.
      const checkpoint = checkpointFirst
        ? this.runCheckpointOf(config, operationId, checkpointFirst)
        : undefined;
      const muting = muteAutomation
        ? simulatedMute(
            this.targetAutomationOf(config),
            config.objects.map((object) => object.objectApiName),
            this.mutePlanOf(readers.targetConn),
          )
        : undefined;
      const orchestrator = this.deps.services.syncOrchestrator({
        dataSync,
        conflictResolver: new ConflictResolver(),
        fieldMapping: new FieldMappingService(),
        transformPipeline: new TransformPipeline(),
        querySource: readers.querySource,
        maskedSourceFields: readers.maskedSourceFields,
        // Its describe, for what a delta read does not follow of a filter.
        sourceFields: readers.sourceFields,
        queryTarget: readers.queryTarget,
        services: this.deps.services,
        signal: abortController.signal,
        findInTarget: readers.findInTarget,
        // What a run would anonymize, as it anonymizes it.
        anonymization: await this.anonymizationFor(readers.sourceConn),
        // Past it, the run's writer sends an object as a Bulk API job: which
        // records of an upsert go in one call, as the run sends them.
        bulkThreshold: robustnessConfig.bulk.threshold,
        describeTargetFields: readers.describeTargetFields,
        // What the run leaves as earlier runs copied it, found as the run
        // finds it; and what it writes, counted and measured as its gate
        // measures it, asking nobody.
        readSourceIds: readers.readSourceIds,
        readSourceRows: readers.readSourceRows,
        sourceBound: readers.sourceBound,
        countSource: readers.countSource,
        countPersonAccounts: readers.countPersonAccounts,
        writeGate: this.writeGateFor(
          config,
          readers,
          wouldStop ? 'unattended' : 'ask',
          muting?.readAutomation,
          checkpoint?.gate,
          muting?.mutePlan,
          wouldStop,
        ),
        // What reads back the record types the target gave, as the run reads
        // them: never called by a simulation, its requests counted as the
        // run's gate counts them.
        queryTargetRows: readers.queryTargetRows,
        refusalReads: refusalReadsOf(readers.targetConn),
        // The platform makes a contact's own relation in this user's currency.
        runningUser: async () => (await readers.targetConn.identity()).user_id,
        querySourceRows: readers.querySourceRows,
        // Mapped as the run maps them.
        recordTypes: readers.recordTypes,
        // A currency the target does not hold active replaced, and the
        // amounts converted, as the run does it.
        currencies: readers.currencies,
        // The standard price book matched, as the run matches it.
        standardPricebooks: readers.standardPricebooks,
        // Read as the run reads them; a simulation records no watermark.
        deltaStore: this.deltaStoreFor(),
        deltaReads: readers.deltaReads,
        targetObjects: readers.targetObjects,
        // When a configuration that settles by date wrote last, kept beside it.
        ownWrites: this.syncConfigStore.ownWritesStore(),
        // What earlier runs of the configuration wrote, read as the run reads
        // it, so a lookup at one of their copies is told as the run sends it;
        // and the runs of it left part way, which refuse the run as they refuse it.
        idMap: this.idMapFor(),
        earlierRuns: this.earlierRunsFor(config),
        // Another run of it going on, said beside the counts: nothing is taken.
        runLock: this.runLockFor(config),
        // The files a run would copy, found and measured as the run finds
        // them; none is read or written, and nothing is recorded.
        files: readers.files,
        // What it cannot evaluate, listed beside what it predicts: the
        // target's validation rules, read as Forge's pre-flight reads them,
        // each with the field it shows its error on by its API name, read
        // back from the label a French org answers, as Frozen's preview does;
        // and each formula, so an insert's caveat leaves out the rules that
        // refuse only a change of a record, and those a custom permission of
        // the user it writes as, or one its mute lends them, lifts are listed
        // nowhere. And the fields each formula reads: a rule that reads an
        // email or a phone the run writes unreachable is named so.
        readValidationRules: rulesMetOver(
          readers.targetConn,
          muting && (async () => (await muting.planned()).mute?.lends),
        ),
        onSimulationProgress: (done, total, objectApiName) => {
          const pct = Math.round((done / total) * 100);
          const label = simulatingWords(objectApiName);
          sendOperationProgress(this.deps, operationId, pct, done, total, label);
          this.liveTracker?.updateProgress(operationId, pct, done, total, label);
        },
      });

      await this.assertFieldTypesMatch(
        config,
        readers.sourceConn,
        readers.targetConn,
        robustnessConfig.timeouts.describe,
      );

      const simulated = await orchestrator.simulate(config);
      const planned = checkpoint?.planned();
      const mute = await muting?.planned();
      // The bound each object was read to, and the objects it cut: said on a
      // toast as the reads went, and nowhere in the results.
      const cut = [...readers.cutAtReadCap];
      const result: SyncSimulationResult = {
        ...simulated,
        ...(planned ? { checkpoint: planned } : {}),
        ...(mute?.mute ? { mutedAutomation: mute.mute.muted } : {}),
        ...(mute?.refused !== undefined ? { muteRefused: mute.refused } : {}),
        readCap: readers.readCap,
        ...(cut.length > 0 ? { cutAtReadCap: cut } : {}),
        operationId,
      };
      if (result.cancelled) {
        this.endCancelled(operationId);
      } else if (result.error) {
        this.liveTracker?.fail(operationId, result.error);
        sendOperationFailed(this.deps, operationId, result.error, true, { context: failure });
      } else {
        sendOperationProgress(this.deps, operationId, 100, 1, 1, 'Simulation complete');
        sendOperationCompleted(this.deps, operationId, { status: 'success', simulated: true });
        this.liveTracker?.complete(operationId);
      }
      this.deps.log(
        `[sync] simulation ${operationId} ${result.cancelled ? 'stopped' : 'finished'}: ` +
          result.objects
            .map(
              (o) =>
                `${o.objectApiName} insert=${o.insert} update=${o.update} delete=${o.delete} ` +
                `skipped=${o.skipped} refused=${o.refused} conflicts=${o.conflicts}`,
            )
            .join('; '),
      );
      const response = buildResponse(this.deps, msg, 'sync:simulate:response', result);
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
      return result;
    } catch (err: unknown) {
      this.liveTracker?.fail(operationId, extractErrorMessage(err));
      sendHandlerError(this.deps, 'sync:simulate', 'sync:error', msg, err);
      sendOperationFailed(this.deps, operationId, extractErrorMessage(err), true, {
        context: failure,
      });
      failed?.(err);
      return null;
    }
  }

  /**
   * What a pipeline's Sync step would do, for its dry run: the simulation the
   * Sync page runs (`sync:simulate`) of the saved configuration the step
   * names, read as Sync's schedule hands it to a run — validated, and given
   * the batch size of `sandforge.sync.defaultBatchSize` — by the same
   * engine: both orgs read and compared, the watermarks of a delta
   * configuration read and none recorded, no guard asked, nothing written to
   * the org, the audit trail or the history. Listed in Live Operations as
   * the page's simulation is, and stopped by its Cancel and by `signal`.
   *
   * @param answer - What the Approval before the step answers, as its run
   *   carries it: the accord its emails are held to.
   * @returns The simulation, a cancelled one included (`cancelled`), and one
   *   whose read of an object failed (`error`): a run would stop there too;
   *   and what the step's run would be stopped for at its gate (`gateStops`).
   * @throws When the configuration does not validate or a transform rule
   *   names no field, as its run is refused; or the error the simulation
   *   could not start on.
   */
  async simulateForPipeline(
    config: SyncConfig,
    signal?: AbortSignal,
    answer: GivenAnswer = { approved: false },
  ): Promise<PipelineSyncSimulation> {
    const parsed = syncExecutePayloadSchema.safeParse({ config });
    if (!parsed.success) {
      throw new Error(
        `Pipeline sync config failed validation: ${parsed.error.issues
          .map((i) => i.message)
          .join('; ')}`,
      );
    }
    const fieldless = fieldlessTransformRules(parsed.data.config.objects);
    if (fieldless.length > 0) {
      throw Object.assign(new Error(`${fieldlessTransformRefusal(fieldless)} ${NOTHING_READ}`), {
        code: TRANSFORM_RULE_NO_FIELD,
      });
    }
    const msg = syntheticRequest('sync:pipeline', crypto.randomUUID(), 'sync:simulate');
    const operationId = msg.id;
    const defaultBatchSize =
      this.deps.services?.getSandforgeSetting?.('sync.defaultBatchSize', 200) ?? 200;
    const filledConfig = {
      ...parsed.data.config,
      objects: parsed.data.config.objects.map((o) => ({
        ...o,
        batchSize: o.batchSize ?? defaultBatchSize,
      })),
    } as unknown as SyncConfig;
    const description = syncSimulationWords(filledConfig.objects.length, 'Pipeline');
    const abortController = new AbortController();
    const onAbort = (): void => abortController.abort();
    if (signal?.aborted) abortController.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    sendOperationStarted(this.deps, operationId, 'sync', description);
    this.liveTracker?.register(operationId, 'sync', description);
    let stoppedOn: unknown;
    let gateStops: readonly SyncGateStop[] | undefined;
    try {
      const simulation = withGivenAnswer(answer, () =>
        this.simulateSync(
          msg,
          filledConfig,
          operationId,
          abortController,
          undefined,
          (err) => {
            stoppedOn = err;
          },
          (stops) => {
            gateStops = stops;
          },
        ),
      );
      this.registry?.register(
        operationId,
        'sync',
        description,
        simulation.then((result) => ({
          status: result === null || result.error ? 'failure' : 'success',
        })),
        abortController,
      );
      const result = await simulation;
      if (result === null) {
        throw stoppedOn instanceof Error ? stoppedOn : new Error(extractErrorMessage(stoppedOn));
      }
      return gateStops ? { ...result, gateStops } : result;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * `sync:pause` / `sync:resume`: hold a running sync before its next object
   * or batch, or let it go on. Answered with whether the run is now paused,
   * or why nothing was done: a run that has finished, or one this window
   * never started, has no pause to set.
   */
  private async handleRunControl(msg: InboundRequest, action: 'pause' | 'resume'): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(syncRunControlPayloadSchema, msg, 'sync:error', this.deps);
    if (!parsed) return;
    const { operationId } = parsed;
    const responseType = action === 'pause' ? 'sync:pause:response' : 'sync:resume:response';
    const gate = this.pauseGates.get(operationId);
    let answer: SyncRunControlAnswer;
    if (!gate) {
      answer = {
        success: false,
        operationId,
        paused: false,
        error: 'No sync with this id is running: it has finished, or it was not started here.',
      };
    } else {
      if (action === 'pause') {
        gate.pause();
        this.liveTracker?.pause(operationId);
      } else {
        gate.resume();
        this.liveTracker?.resume(operationId);
      }
      answer = { success: true, operationId, paused: gate.isPaused };
    }
    const response = buildResponse(this.deps, msg, responseType, answer);
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} paused=${answer.paused}`);
  }

  /**
   * What a run and a simulation of it read both orgs with: the two
   * connections, the source and target reads, the source count Grappe's
   * threshold is measured on, the target's describe of what a write may
   * carry, and the target lookup a simulation asks in place of a write.
   *
   * @param signal - The run's cancel, which stops a simulation's lookups.
   */
  private async readersFor(config: SyncConfig, signal: AbortSignal): Promise<SyncReaders> {
    const robustnessConfig = robustnessConfigOf(this.deps);
    const sourceConn = await getJsforceConnection(
      config.sourceOrgId,
      this.deps.orgRegistry,
      this.deps.orgManager,
    );
    const targetConn = await getJsforceConnection(
      config.targetOrgId,
      this.deps.orgRegistry,
      this.deps.orgManager,
    );

    /**
     * The most records of one object the read of the source holds, whatever
     * the org: the setting, read once for the run. A production source, a
     * Developer Edition among them, was read under `LIMIT 500`; a sandbox to
     * 50 000 with no setting. The target's records are read by the keys of
     * the rows this read returned (`queryTarget`), and what a run spends of
     * its daily requests is held by its gate (`SyncRunGate`, API_BUDGET_EXCEEDED).
     */
    const readCap = this.readCap();
    /** The objects whose read of the source the bound cut: a simulation's results name them. */
    const cutAtReadCap = new Set<string>();

    // Build query functions with retry wrapping and dynamic limits
    const queryRetryOp = new RetryableOperation({ retryConfig: robustnessConfig.retry });
    const buildQueryFn =
      (conn: typeof sourceConn) =>
      async (
        _orgId: string,
        objectConfig: import('@sandforge/shared').SyncObjectConfig,
        read?: SourceRead,
      ): Promise<Record<string, unknown>[]> => {
        const safeObj = sanitizeSoqlObjectName(objectConfig.objectApiName);
        // What follows the field list: the filter and the order.
        let tail = '';
        // The boundary refuses a WHERE that does more than filter; checked
        // again here because this is where it becomes query text, and a
        // `LIMIT 1` riding on the filter would cut the read short while the
        // run still reported itself complete. A delta read adds its bound
        // before it, and keeps the filter whole in parentheses.
        const where = sourceReadWhere(objectConfig.where, read?.changedSince, read?.among);
        if (where) {
          tail += ` WHERE ${where}`;
        }
        // An SFDMU export carries its read order, and the importer keeps it.
        // The boundary refuses anything but field names, ASC/DESC and NULLS
        // FIRST/LAST; checked again here because this is where it becomes
        // query text — an ORDER BY ends the statement, so whatever followed
        // it would run.
        if (objectConfig.orderBy) {
          tail += ` ORDER BY ${assertSoqlOrderBy(objectConfig.orderBy)}`;
        }
        // This query used to end in a bare `LIMIT` and read the first page
        // only — 2 000 rows from a sandbox source, 500 from a production one.
        // On the 100 000-record orgs this product targets that copied 2 % of
        // the object and reported a completed sync. The read follows the
        // cursor (`queryAllPages`, the bounded helper Forge uses) to the
        // setting's bound, whatever the org; when the bound cuts it short the
        // user is told, on the notification channel and in the log. A bounded
        // sync is a legitimate outcome; a silently partial one is the defect.
        let boundCutTheRead = false;
        const retryResult = await queryRetryOp.execute(async () => {
          boundCutTheRead = false;
          // The fields are named from the describe. Asked `FIELDS(ALL)`,
          // which Salesforce answers only under a LIMIT of 200 at most, the
          // org refused this read every time — a request per object — and
          // the fallback named the fields all the same: in one statement,
          // which an object of hundreds of fields made too long for its URL
          // (414 or 431), and which on a production-tier source it cut to 200 rows
          // under `FIELDS(ALL)` again, with no word of it. Too long for one
          // query, the fields are read in column groups (`readColumnsApart`),
          // the first with the filter and the order, to the bound; the others by
          // the ids it returned.
          // Asked once: an object read by its related records' ids is read
          // 200 of them at a time.
          const describe = () => conn.describe(safeObj);
          const described = (
            await describeCached(config.sourceOrgId, safeObj, describe)
          ).fields.map((field) => field.name);
          const fields = sourceFieldsToRead(objectConfig, described);
          const pages = {
            // jsforce hands back a thenable `Query`, not a Promise.
            query: articleSource(async (q: string) => conn.query<Record<string, unknown>>(q)),
            queryMore: async (url: string) => conn.queryMore<Record<string, unknown>>(url),
          };
          return readColumnsApart(
            `SELECT ${fields.join(', ')} FROM ${safeObj}${tail}`,
            async (statement) => {
              const paged = await queryAllPages<Record<string, unknown>>(pages, statement, readCap);
              boundCutTheRead ||= paged.truncated;
              return paged.records;
            },
          );
        });
        if (!retryResult.success) {
          throw retryResult.error ?? new Error('Query failed after retries');
        }
        checkApiLimits(conn.limitInfo, `sync:execute query ${safeObj}`);
        const records = retryResult.result ?? [];
        if (boundCutTheRead) {
          // A delta configuration keeps the object's watermark where it was:
          // what the bound left unread is read by the next run.
          read?.onBoundReached?.(higherBoundReadsMore(readCap, records.length));
          // The bound that stopped it: the setting's records, or, short of
          // them, the pages a cursor of small pages ran into. Both were said,
          // "1000 records … / 500 pages", of a read the pages never reached.
          const bound =
            records.length >= readCap
              ? `${readCap} records (sandforge.sync.maxRecordsPerObject)`
              : `${Math.max(FORGE_QUERY_MAX_PAGES, Math.ceil(readCap / 200))} pages`;
          cutAtReadCap.add(objectConfig.objectApiName);
          const consequence = 'this sync copies a subset, not the whole object';
          this.deps.log(
            `[WARN] sync:execute ${safeObj} (source): read stopped at ${records.length} ` +
              `record(s) — bound: ${bound}. ${consequence}.`,
          );
          // What lifts the bound, and what copies part of the source that
          // fits: a filter or a split run was offered against a cap neither
          // lifted.
          sendNotification(
            this.deps,
            'warning',
            'Sync',
            `${safeObj}: only ${records.length} record(s) were read from the source ` +
              `(bound: ${bound}) — ${consequence}. ` +
              readCutRemedy(readCap, PANEL_READ_CUT_WORDS),
            {
              code: readCap < SYNC_READ_CAP_MAX ? 'SYNC_READ_CUT' : 'SYNC_READ_CUT_AT_MOST',
              params: { object: safeObj, count: records.length },
            },
          );
        }
        return records;
      };

    // What the Grappe threshold is measured against: the rows the read above
    // would return, counted with the same filter before the run writes. The
    // read stops at the setting's bound, so the count stops there too, and a
    // run is never reported past the rows it will actually read.
    const countSource = async (
      _orgId: string,
      objectConfig: import('@sandforge/shared').SyncObjectConfig,
      read?: SourceRead,
    ): Promise<number> => {
      const safeObj = sanitizeSoqlObjectName(objectConfig.objectApiName);
      let soql = `SELECT COUNT() FROM ${safeObj}`;
      const where = sourceReadWhere(objectConfig.where, read?.changedSince, read?.among);
      if (where) {
        soql += ` WHERE ${where}`;
      }
      const { totalSize } = await articleSource(async (q: string) => sourceConn.query(q))(soql);
      return Math.min(totalSize, readCap);
    };
    // Of an account's or a contact's records under the filter, the person
    // accounts': an org without them has no such field, and holds none.
    const countPersonAccounts = async (
      objectConfig: import('@sandforge/shared').SyncObjectConfig,
      read?: SourceRead,
    ): Promise<number> => {
      const safeObj = sanitizeSoqlObjectName(objectConfig.objectApiName);
      const where = sourceReadWhere(objectConfig.where, read?.changedSince, read?.among);
      const soql =
        `SELECT COUNT() FROM ${safeObj} WHERE IsPersonAccount = true` +
        (where ? ` AND (${where})` : '');
      try {
        return (await sourceConn.query(soql)).totalSize;
      } catch {
        return 0;
      }
    };

    // One describe of the target per object, kept for the run. Without it a
    // sync with no field mappings sends every field it read — see
    // `DataSyncDeps.describeCreateableFields`. The record types the running
    // user may use are read from the same describe.
    const targetFieldsByObject = new Map<string, TargetWriteFields>();
    const keyPrefixes = keyPrefixesOnce(() => targetConn.describeGlobal());
    const describeTargetFields = async (objectApiName: string): Promise<TargetWriteFields> => {
      const cached = targetFieldsByObject.get(objectApiName);
      if (cached) return cached;
      const described = await targetConn.describe(objectApiName);
      const answer = targetWriteFieldsOf(described, keyPrefixes);
      targetFieldsByObject.set(objectApiName, answer);
      return answer;
    };
    // Asked of the target again, kept nowhere: once the mute's lease assigned
    // a permission set, which may open record types to the user the run
    // writes as, the describe the run holds no longer says which the target
    // gives a record sent without one. A fresh describe is up to date at once.
    const describeTargetFieldsAgain = async (objectApiName: string): Promise<TargetWriteFields> =>
      targetWriteFieldsOf(await targetConn.describe(objectApiName), keyPrefixes);
    const targetPages = articleReads({
      query: async (q: string) => targetConn.query<Record<string, unknown>>(q),
      queryMore: async (url: string) => targetConn.queryMore<Record<string, unknown>>(url),
    });
    // With `scanAll`, through `queryAll`, for the tasks the org archived.
    const everyRow = {
      query: async (q: string) => targetConn.query<Record<string, unknown>>(q, { scanAll: true }),
      queryMore: async (url: string) => targetConn.queryMore<Record<string, unknown>>(url),
    };
    const queryTargetRows: SyncReaders['queryTargetRows'] = async (soql, options) => {
      const pages = options?.scanAll ? everyRow : targetPages;
      return (await queryAllPages<Record<string, unknown>>(pages, soql)).records;
    };

    // What a simulation asks the target in place of the write: see
    // `targetLookup`.
    const lookup = targetLookup(
      {
        query: async (q) => targetConn.query<Record<string, unknown>>(q),
        queryMore: async (url) => targetConn.queryMore<Record<string, unknown>>(url),
      },
      signal,
    );
    // The records a bidirectional run compares its rows with, each request
    // retried as the source's read is.
    const retried = async <T>(request: () => Promise<T>): Promise<T> => {
      const answer = await queryRetryOp.execute(request);
      if (!answer.success) throw answer.error ?? new Error('Query failed after retries');
      return answer.result as T;
    };
    const queryTarget = targetByKey({
      pages: {
        query: (q) => retried(async () => targetConn.query<Record<string, unknown>>(q)),
        queryMore: (url) => retried(async () => targetConn.queryMore<Record<string, unknown>>(url)),
      },
      describe: describeTargetFields,
      onRead: (object) => checkApiLimits(targetConn.limitInfo, `sync:execute query ${object}`),
      signal,
    });
    const findInTarget: OrchestratorFindFn = async (orgId, objectConfig, keyField, keys) => {
      const held = await lookup(orgId, objectConfig, keyField, keys);
      checkApiLimits(targetConn.limitInfo, `sync:simulate lookup ${objectConfig.objectApiName}`);
      return held;
    };

    // The source's latest stamp, its recycle bin and the keys both orgs hold:
    // what a delta configuration reads beside the run's own reads.
    const deltaReads = orgDeltaReads(
      {
        query: async (q, options) => sourceConn.query<Record<string, unknown>>(q, options),
        queryMore: async (url) => sourceConn.queryMore<Record<string, unknown>>(url),
        serverTime: async () => (await sourceConn.soap.getServerTimestamp()).timestamp,
      },
      {
        query: async (q) => targetConn.query<Record<string, unknown>>(q),
        queryMore: async (url) => targetConn.queryMore<Record<string, unknown>>(url),
      },
      signal,
    );

    // What a configuration that copies files reads and writes beside its
    // records: the requests Forge's file copy sends, over both connections.
    const fileOrg = (conn: typeof sourceConn): FileCopyOrg => ({
      pages: {
        query: async (q) => conn.query<Record<string, unknown>>(q),
        queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
      },
      transport: conn,
      // The links of a copied file, written as every record write is: no
      // duplicate rule or assignment rule decides them.
      create: async (objectApiName, records) =>
        conn.sobject(objectApiName).create(records, { headers: recordWriteHeaders() }),
      update: async (objectApiName, records) =>
        conn
          .sobject(objectApiName)
          .update(records as Array<Record<string, unknown> & { Id: string }>, {
            headers: recordWriteHeaders(),
          }),
    });
    // The ids the object's read returns, asked for alone: the same filter,
    // order and bounds as `buildQueryFn`, and on a delta read the same bound.
    const sourceIds = async (
      objectConfig: import('@sandforge/shared').SyncObjectConfig,
      changedSince?: string,
    ): Promise<string[]> => {
      const safeObj = sanitizeSoqlObjectName(objectConfig.objectApiName);
      let soql = `SELECT Id FROM ${safeObj}`;
      const where = sourceReadWhere(objectConfig.where, changedSince);
      if (where) soql += ` WHERE ${where}`;
      if (objectConfig.orderBy) soql += ` ORDER BY ${assertSoqlOrderBy(objectConfig.orderBy)}`;
      const { records } = await queryAllPages(fileOrg(sourceConn).pages, soql, readCap);
      return records.flatMap((row) => (typeof row.Id === 'string' ? [row.Id] : []));
    };
    const look = lookOver(targetConn);
    const files: SyncFileDeps = {
      copy: orgFileCopyDeps({
        [config.sourceOrgId]: fileOrg(sourceConn),
        [config.targetOrgId]: fileOrg(targetConn),
      }),
      sourceIds,
      store: this.fileStoreFor(),
      // The earlier copy of an attachment the source changed, deleted once
      // the new copy is written: in one call, as a record delete is. Only
      // where Production Guard would allow a delete in the target.
      ...(config.files !== undefined &&
      targetAllowsDeletes(
        this.deps.infraServices?.productionGuard,
        config.targetOrgId,
        this.deps.orgManager.getOrg(config.targetOrgId),
      )
        ? {
            deleteFromTarget: async (objectApiName: string, ids: string[]) =>
              toSaveOutcomes(await look.destroy(objectApiName, ids), objectApiName).map(
                (outcome) => ({
                  id: outcome.id,
                  success: outcome.success,
                  errors: outcome.errors,
                }),
              ),
          }
        : {}),
    };

    // Both orgs' record types, read by the run before its first object: a
    // record's type is mapped to the target's of the same object and API name.
    const recordTypes = async (): Promise<SyncRecordTypes> => {
      const { readSyncRecordTypes } = await import('../../modules/sync/syncRecordTypes.js');
      return readSyncRecordTypes(fileOrg(sourceConn).pages, fileOrg(targetConn).pages);
    };
    // Both orgs' currencies, read by the run before the first object whose
    // rows carry one.
    const currencies = async (): Promise<RunCurrencies | undefined> => {
      const { readRunCurrencies } = await import('../../core/common/recordCurrencies.js');
      return readRunCurrencies(
        async (soql) => (await sourceConn.query<Record<string, unknown>>(soql)).records,
        async (soql) => (await targetConn.query<Record<string, unknown>>(soql)).records,
        {
          source: async (soql) =>
            (await sourceConn.tooling.query<Record<string, unknown>>(soql)).records,
          target: async (soql) =>
            (await targetConn.tooling.query<Record<string, unknown>>(soql)).records,
        },
      );
    };
    // Both orgs' standard price books, read by the run before the first
    // object whose rows name a price book.
    const standardPricebooks = async (): Promise<StandardPricebooks | undefined> => {
      const { readStandardPricebooks } = await import('../../modules/sync/syncPrices.js');
      return readStandardPricebooks(
        async (soql) => (await sourceConn.query<Record<string, unknown>>(soql)).records,
        async (soql) => (await targetConn.query<Record<string, unknown>>(soql)).records,
      );
    };

    // The encrypted fields the source's user reads masked: its permission
    // asked once for the run, each object's describe the cached one.
    const sourceFields = (name: string) =>
      describeCached(config.sourceOrgId, name, () => sourceConn.describe(name));
    const maskedSourceFields = maskedEncryptedFields(
      viewsEncryptedDataOnce(
        async (soql) => (await sourceConn.query<Record<string, unknown>>(soql)).records,
      ),
      sourceFields,
    );

    return {
      sourceConn,
      targetConn,
      querySource: buildQueryFn(sourceConn),
      queryTarget,
      maskedSourceFields,
      sourceFields,
      countSource,
      describeTargetFields,
      describeTargetFieldsAgain,
      queryTargetRows,
      querySourceRows: async (soql) =>
        (await queryAllPages<Record<string, unknown>>(fileOrg(sourceConn).pages, soql)).records,
      recordTypes,
      currencies,
      standardPricebooks,
      findInTarget,
      readSourceIds: (objectConfig) => sourceIds(objectConfig),
      readSourceRows: sourceRowsOver(fileOrg(sourceConn).pages, readCap),
      sourceBound: {
        records: readCap,
        onCut: (objectApiName) => cutAtReadCap.add(objectApiName),
      },
      countPersonAccounts,
      deltaReads,
      targetObjects: () =>
        workedObjects({ describeGlobal: async () => targetConn.describeGlobal() }),
      files,
      look,
      readCap,
      cutAtReadCap,
    };
  }

  /**
   * Re-run a sync from a persisted history config snapshot (`sync:history:rerun`).
   *
   * The snapshot was produced by a previously validated config, but it
   * round-trips through ConfigStore and the webview, so it is re-validated
   * here before execution (defense-in-depth). Validation failures are
   * reported on the `sync:history:error` channel the history store consumes.
   *
   * @param msg - The triggering `sync:history:rerun` message (correlation id source).
   * @param snapshot - The raw config snapshot loaded from SyncHistoryStore.
   */
  async rerunFromSnapshot(msg: InboundRequest, snapshot: unknown): Promise<void> {
    this.deps.log(`[RX] sync:history:rerun id=${msg.id}`);
    const parsed = validatePayload(
      syncExecutePayloadSchema,
      { ...msg, payload: { config: snapshot } },
      'sync:history:error',
      this.deps,
      syncConfigRefusedAs('run'),
    );
    if (!parsed) return;
    if (
      this.refusedFieldless(
        msg,
        parsed.config,
        'sync:history:rerun',
        'sync:history:error',
        NOTHING_DONE,
      )
    ) {
      return;
    }
    await this.startExecution(msg, parsed.config, 'rerun');
  }

  /**
   * Execute a sync config on behalf of the sync schedule executor
   * (`sync:schedule:*` tick loop, wired via ExtensionHandlers.startSyncScheduler).
   *
   * Unlike the fire-and-forget message path (`sync:execute`), this awaits the
   * full execution and resolves with the orchestrator result so
   * SyncScheduleExecutor can persist `lastRunAt`/`lastResult`. Lifecycle
   * events still flow on the usual `operation:*` channels and the run lands
   * in sync history with its origin as `triggeredBy`.
   *
   * A pipeline's Sync step runs its configuration through here too. Its run
   * was recorded as a schedule's and listed in Live Operations as "Scheduled
   * sync", whoever had started the pipeline: `origin` says which it is, in the
   * history, in Live Operations and in the audit trail.
   *
   * The config round-trips through ConfigStore, so it is re-validated here
   * before execution (same defense-in-depth rule as rerunFromSnapshot) — an
   * invalid config rejects the returned promise instead of posting to an
   * error channel nobody is listening on at tick time.
   *
   * @param config - The schedule's persisted sync config.
   * @param origin - What started the run: a schedule, or a pipeline's Sync step.
   * @returns The orchestrator result (status 'failure' on execution error).
   */
  async executeScheduled(
    config: SyncConfig,
    origin: UnattendedSyncOrigin = 'schedule',
  ): Promise<SyncExecutionResult> {
    const parsed = syncExecutePayloadSchema.safeParse({ config });
    if (!parsed.success) {
      throw new Error(
        `Scheduled sync config failed validation: ${parsed.error.issues
          .map((i) => i.message)
          .join('; ')}`,
      );
    }
    // Before the guard is asked: a run refused anyway needs no one's consent.
    const fieldless = fieldlessTransformRules(parsed.data.config.objects);
    if (fieldless.length > 0) {
      throw Object.assign(new Error(`${fieldlessTransformRefusal(fieldless)} ${NOTHING_DONE}`), {
        code: TRANSFORM_RULE_NO_FIELD,
      });
    }
    // No webview request waits on a scheduled run: its origin is a listed
    // synthetic request, whose id doubles as the operationId on operation:*.
    const msg =
      origin === 'pipeline'
        ? syntheticRequest('sync:pipeline', crypto.randomUUID(), 'sync:execute')
        : syntheticRequest('sync:schedule', crypto.randomUUID(), 'sync:execute');
    const operationId = msg.id;

    // Fill per-object batch sizes from the `sandforge.sync.defaultBatchSize`
    // setting when the stored config omitted them (same rule as startExecution).
    const defaultBatchSize =
      this.deps.services?.getSandforgeSetting?.('sync.defaultBatchSize', 200) ?? 200;
    const filledConfig = {
      ...parsed.data.config,
      objects: parsed.data.config.objects.map((o) => ({
        ...o,
        batchSize: o.batchSize ?? defaultBatchSize,
      })),
    } as unknown as SyncConfig;

    // Production guard on target org — same policy as manual runs. A blocked
    // or declined run rejects so the scheduler marks the schedule as failed,
    // and so does a run with no guard to pass: with the code a manual run's
    // refusal carries, and recorded as a manual run's refusal is.
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) {
      this.recordRefused(operationId, filledConfig.targetOrgId, PRODUCTION_GUARD_MISSING.code);
      throw productionGuardMissingError();
    }
    const { check, decision } = await consultProductionGuard(
      guard,
      this.buildGuardRequest(filledConfig),
    );
    // What the run carries to the audit trail when it ends.
    const guardDecision = decision;
    if (decision === 'refused' || decision === 'declined') {
      this.recordStopped(operationId, filledConfig.targetOrgId, decision);
    }
    if (decision === 'refused') {
      throw new Error(
        `Operation blocked by Production Guard: ${check.blockedReason ?? check.impactSummary}`,
      );
    }
    if (decision === 'declined') {
      throw new Error(
        `${origin === 'pipeline' ? 'Pipeline' : 'Scheduled'} sync cancelled (confirmation declined).`,
      );
    }

    this.dmlTracker.register(operationId, 'sync', 'upsert', filledConfig.objects?.length ?? 0);
    this.activeOperationIds.add(operationId);
    this.deps.infraServices?.performanceTracker?.start(operationId, 'sync');
    const scheduledDescription = syncRunWords(
      filledConfig.objects?.length ?? 0,
      origin === 'pipeline' ? 'Pipeline' : 'Scheduled',
    );
    sendOperationStarted(this.deps, operationId, 'sync', scheduledDescription);
    // Feed the Monitor "live operations" panel (total unknown until queries
    // run), where its Pause reaches the run's gate as the Sync page's does.
    this.liveTracker?.register(operationId, 'sync', scheduledDescription, 0, { pausable: true });

    const abortController = new AbortController();
    // executeSync never rejects (it reports on operation:failed and converts
    // the outcome to a failure-status result), so no try/catch is needed here.
    const execution = this.executeSync(
      msg,
      filledConfig,
      operationId,
      abortController,
      origin,
      guardDecision,
    );
    // Registered like a manual run: Live Operations lists this run, and its
    // Cancel (`execution:abort`) finds a run through the registry only.
    this.registry?.register(operationId, 'sync', scheduledDescription, execution, abortController);
    return execution;
  }

  /**
   * Shared execution entry point for `sync:execute` and `sync:history:rerun`:
   * fills per-object batch sizes, runs the production guard, registers the
   * operation, and dispatches the detached execution.
   *
   * @param msg - Triggering bridge message (correlation + operation id source).
   * @param rawConfig - Payload-validated sync config (webview or history snapshot).
   * @param triggeredBy - Origin marker persisted in the execution history entry.
   * @param checkpointFirst - The checkpoint the page asked the run to take of
   *   what it writes before its first write; absent, it takes none.
   */
  private async startExecution(
    msg: InboundRequest,
    rawConfig: unknown,
    triggeredBy: 'manual' | 'rerun',
    muteAutomation = false,
    checkpointFirst?: RunCheckpointRequest,
  ): Promise<void> {
    // Build a deterministic ID from the message ID to detect genuine duplicates
    const operationId = msg.id;
    const failure: OperationFailureContext = { module: 'sync', operation: msg.type };
    // Held under the run's id until it is registered: the page offers Cancel
    // as soon as it asks for the run, and a cancel sent while Production
    // Guard asked was refused as a run not found — the run then started once
    // the question was answered.
    const pending = this.registry?.holdUntilStart(operationId);

    try {
      // Fill per-object batch sizes from the `sandforge.sync.defaultBatchSize`
      // setting when the webview omitted them.
      const defaultBatchSize =
        this.deps.services?.getSandforgeSetting?.('sync.defaultBatchSize', 200) ?? 200;
      const parsedConfig = rawConfig as { objects: Array<{ batchSize?: number }> };
      const config = {
        ...parsedConfig,
        objects: parsedConfig.objects.map((o) => ({
          ...o,
          batchSize: o.batchSize ?? defaultBatchSize,
        })),
      } as unknown as import('@sandforge/shared').SyncConfig;
      Object.assign(failure, objectsFailureContext(config.objects));

      // Production guard check on target org. No write without it: a guard
      // that was never injected refuses the run.
      const guard = this.deps.infraServices?.productionGuard;
      if (!guard) {
        this.recordRefused(operationId, config.targetOrgId, PRODUCTION_GUARD_MISSING.code);
        sendHandlerError(
          this.deps,
          'sync:execute',
          'sync:error',
          msg,
          new Error(PRODUCTION_GUARD_MISSING.message),
          { code: PRODUCTION_GUARD_MISSING.code },
        );
        sendOperationFailed(this.deps, operationId, PRODUCTION_GUARD_MISSING.message, false, {
          context: failure,
        });
        return;
      }
      const { check, decision } = await consultProductionGuard(
        guard,
        this.buildGuardRequest(config),
      );
      // What the run carries to the audit trail when it ends.
      const guardDecision = decision;
      if (decision === 'refused' || decision === 'declined') {
        this.recordStopped(operationId, config.targetOrgId, decision);
      }
      if (decision === 'refused') {
        throw guardBlockedError(check.blockedReason ?? check.impactSummary);
      }
      // Production Guard's question, which every write to a production org is
      // asked and no setting turns off: the user's explicit consent.
      if (decision === 'declined') {
        const message = 'Operation cancelled by user (confirmation declined).';
        // Settle the in-flight useBridgeMutation listener on sync:error
        // (same dual-channel contract as the catch paths below), with the
        // code every write path declines with: the page says it in the
        // interface language by it, where this prose is English.
        sendHandlerError(this.deps, 'sync:execute', 'sync:error', msg, new Error(message), {
          code: GUARD_REFUSAL.declined,
        });
        sendOperationFailed(this.deps, operationId, message, false, { context: failure });
        return;
      }
      // Cancelled while the guard asked: the run does not start, nothing is
      // written, and the page is answered with a run cancelled before it
      // synced any object.
      if (pending?.signal.aborted) {
        this.answerCancelledBeforeStart(msg, config, decision);
        return;
      }

      // Check for duplicate operation
      if (this.dmlTracker.isDuplicate(operationId)) {
        this.deps.log(`[WARN] Duplicate sync operation detected: ${operationId}`);
        sendHandlerError(this.deps, 'sync:execute', 'sync:error', msg, new SentTwiceError());
        sendOperationFailed(this.deps, operationId, SENT_TWICE_MESSAGE, false, {
          context: failure,
          authored: true,
        });
        return;
      }
      this.dmlTracker.register(operationId, 'sync', 'upsert', config.objects?.length ?? 0);

      // Start performance tracking and register the operation ID
      this.activeOperationIds.add(operationId);
      this.deps.infraServices?.performanceTracker?.start(operationId, 'sync');

      const description = syncRunWords(config.objects?.length ?? 0);
      sendOperationStarted(this.deps, operationId, 'sync', description);
      // Feed the Monitor "live operations" panel (total unknown until queries
      // run), where its Pause reaches the run's gate as the Sync page's does.
      this.liveTracker?.register(operationId, 'sync', description, 0, { pausable: true });

      // Create AbortController for this operation
      const abortController = new AbortController();

      // Build the execution promise (runs detached in the background)
      const executionPromise = this.executeSync(
        msg,
        config,
        operationId,
        abortController,
        triggeredBy,
        guardDecision,
        muteAutomation,
        checkpointFirst,
      );

      // Register with BackgroundOperationRegistry if available
      if (this.registry) {
        this.registry.register(operationId, 'sync', description, executionPromise, abortController);
      } else {
        // Fallback: await directly when no registry is available
        await executionPromise;
      }

      // Return immediately -- execution continues in background
    } catch (err: unknown) {
      this.dmlTracker.markFailed(operationId);
      // Dual channel, single display: `operation:failed` carries the lifecycle
      // (webview clears global loading + auto AI-resolver); `sync:error` is the
      // `<domain>:error` channel useBridgeMutation listens on — it settles the
      // in-flight mutation with the real message. The webview surfaces the
      // error from sync:error only, so the user sees it exactly once.
      sendHandlerError(this.deps, 'sync:execute', 'sync:error', msg, err, {
        code: guardRefusalCode(err),
      });
      sendOperationFailed(this.deps, operationId, extractErrorMessage(err), true, {
        context: failure,
      });
    } finally {
      pending?.release();
    }
  }

  /**
   * Answer a run the user cancelled before it started: recorded as stopped
   * under the code of a run cancelled before it started, with the guard's
   * decision, and answered as a run cancelled before it synced any object. It
   * is no run of the history, which keeps the runs that read or wrote.
   */
  private answerCancelledBeforeStart(
    msg: InboundRequest,
    config: SyncConfig,
    decision: GuardDecision,
  ): void {
    recordWriteRun(this.deps, {
      action: 'sync_execute',
      module: 'sync',
      operationId: msg.id,
      orgId: config.targetOrgId,
      outcome: 'stopped',
      guard: decision,
      code: ABORTED_BEFORE_START,
    });
    const result: SyncExecutionResult = {
      configId: config.id,
      operationId: msg.id,
      // Never a success, as a run a cancel stopped never is.
      status: 'partial',
      objectResults: [],
      totalProcessed: 0,
      totalSuccess: 0,
      totalFailed: 0,
      totalSkipped: 0,
      duration: 0,
      timestamp: new Date().toISOString(),
      cancelled: true,
      error: 'Cancelled before it started: nothing was written.',
    };
    const response = buildResponse(this.deps, msg, 'sync:execute:response', result);
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} (cancelled before it started)`);
  }

  /**
   * End a run a cancel stopped, the way a cancelled backup ends: aborted in
   * the registry, and posted as a completion that says it was aborted.
   *
   * A cancelled sync was posted with the status its objects came to, so the
   * recent operations and Home listed a run the user had stopped as succeeded
   * or failed, and Live Operations kept it running until it was done.
   *
   * @param operationId - The run's id.
   * @param wentThrough - The records a run went through; a simulation counts objects.
   */
  private endCancelled(operationId: string, wentThrough?: EndCount): void {
    // Aborted already when the cancel came through the registry, which is
    // then a no-op.
    endStoppedRun(
      this.deps,
      { registry: this.registry, liveTracker: this.liveTracker },
      operationId,
      { why: undefined, wrote: false, wentThrough },
    );
  }

  /**
   * Execute sync operation in the background.
   * Extracted from handleExecute to allow detached execution via BackgroundOperationRegistry.
   *
   * Resolves with the orchestrator result so scheduled executions
   * (`executeScheduled`) can persist lastRunAt/lastResult; failures are
   * reported on `operation:failed` and converted to a failure-status result
   * rather than a rejection, keeping the registry's monitored promise clean.
   * A run the registry's abort stopped resolves with the objects it reached,
   * `cancelled` set, and ends as cancelled; an error thrown while a cancel is
   * pending is still a failure.
   */
  private async executeSync(
    msg: InboundRequest,
    asked: import('@sandforge/shared').SyncConfig,
    operationId: string,
    abortController: AbortController,
    triggeredBy: SyncHistoryEntry['triggeredBy'],
    guardDecision?: GuardDecision,
    muteAutomation = false,
    checkpointFirst?: RunCheckpointRequest,
  ): Promise<SyncExecutionResult> {
    // A configuration sent with no id, which the bridge takes — the page
    // always gives one, a host may not — is named after its run. Its file was
    // written with no configId, which the store reads no line of, and its
    // removal answered "nothing to remove" with every record it wrote in the target.
    const config: import('@sandforge/shared').SyncConfig = asked.id
      ? asked
      : { ...asked, id: operationId };
    const robustnessConfig = robustnessConfigOf(this.deps);
    /** What the run muted of the target's automation, once it ended. */
    let mutedAutomation: import('@sandforge/shared').MutedAutomation | undefined;
    /** The run's gate when it mutes the target's automation, and its lease. */
    let muting: ReturnType<typeof mutingSyncWriteGate> | undefined;
    /**
     * Whether the run sent a write to the target: the checkpoint it took
     * first is kept once it did, whatever became of the run after, and
     * deleted when it never did.
     */
    let wrote = false;
    /** Whether a call of it broke once it was out: the target may hold its records. */
    let callBroke = false;
    /** What became of its emails at its gate: what its audit entry says of them. */
    let emails: RunEmailsSaid | undefined;
    /**
     * The run's gate, its answer on the emails kept as it answers. Let
     * through, what it is about to write is noted for a gate of the same
     * target to take off until its entry ends it: a seed or a clone started
     * while a sync wrote read room the sync was taking.
     */
    /** The run's writer, once built: the gate that lets the run write bounds its smaller calls. */
    let writerOfTheRun: BulkDataWriter | undefined;
    const emailsKeptBy = (gate: SyncWriteGate): SyncWriteGate => ({
      measure: (counted) => gate.measure(counted),
      hold: async (counted) => {
        const held = await gate.hold(counted);
        emails = held.answer.emails;
        if (held.answer.go && held.check.apiRequests) {
          writerOfTheRun?.limitSmallerCallsBy(held.check.apiRequests);
        }
        if (held.answer.go) {
          noteRunBegun(
            { action: 'sync_execute', orgId: config.targetOrgId, operationId },
            {
              mb: held.check.storage.estimateMB,
              ...(held.rowBytes ? { rowBytes: held.rowBytes } : {}),
            },
          );
        }
        return held;
      },
    });
    // The run's pause, found by `sync:pause` and `sync:resume` while it runs.
    const pauseGate = new PauseGate();
    this.pauseGates.set(operationId, pauseGate);
    // What the run creates, kept under its id as it writes it, whoever started
    // it: its removal takes that back, from the history or the results.
    const creations = this.runCreations?.recorder({
      runId: operationId,
      configId: config.id,
      configName: config.name ?? '',
      sourceOrgId: config.sourceOrgId,
      targetOrgId: config.targetOrgId,
      // The Organization Ids beside the names: its removal and its verification
      // from the command line are by an alias, which reaches the org they name
      // or is refused.
      ...organizationIdsNowOf(this.deps, config),
      // The key each object matched on, written as read: its verification
      // reads it once the configuration is neither saved nor in the history.
      matchFields: syncMatchFieldsOf(config.objects),
      ...(config.keepContactPoints === true ? { keepContactPoints: true as const } : {}),
    });
    // What it writes over, its values kept first in the DataOps store, as a
    // backup of the target: what its removal gives back.
    const backupFiles = this.backupRecords;
    const overwrites =
      creations && backupFiles
        ? storeOverwriteBackup({
            runId: operationId,
            orgId: config.targetOrgId,
            files: backupFiles,
            meta: this.deps.configStore,
          })
        : undefined;
    // The checkpoint asked first, taken under the run's Stop and named on its file.
    const checkpoint = checkpointFirst
      ? this.runCheckpointOf(config, operationId, checkpointFirst, {
          signal: abortController.signal,
          ...(creations ? { recorder: creations } : {}),
        })
      : undefined;
    /** Say how many records the backup holds, once the run has ended. */
    const closeBackup = (): void => {
      try {
        overwrites?.close();
      } catch (err: unknown) {
        this.deps.log(
          `[WARN] sync ${operationId}: the backup of what it wrote over could not be listed whole: ` +
            extractErrorMessage(err),
        );
      }
    };

    try {
      const readers = await this.readersFor(config, abortController.signal);
      const { sourceConn, targetConn } = readers;
      // The user it writes as, kept in its file for the sweep of its removal:
      // asked as the run begins, and waited for only by an object settled by date.
      const runUser = keepRunUser(creations, () => targetConn.identity(), `sync ${operationId}`);
      keepOrgClock(creations, () => targetConn, `sync ${operationId}`);
      const targetRows = readers.queryTargetRows;
      const keeper =
        creations && overwrites
          ? syncOverwriteKeeper({
              query: targetRows,
              backup: overwrites,
              recorder: creations,
              describe: readers.describeTargetFields,
              // An encrypted field the run's user reads masked is not kept.
              viewsEncrypted: viewsEncryptedDataOnce(targetRows),
            })
          : undefined;

      // The object under way and how many of its records went, said with the
      // run's own progress: a run of small objects said nothing until its end.
      const progress = new SyncRunProgress(({ percentage, processed, total, label, object }) =>
        sendOperationProgress(
          this.deps,
          operationId,
          percentage,
          processed,
          total,
          label,
          object && { object },
        ),
      );

      // Build robustness utilities
      const bulkExecutor = new BulkApiExecutor(robustnessConfig.bulk.threshold);
      // Salesforce caps concurrent Bulk API jobs per org, not per run, so a
      // sync counts its jobs against the same limiter as every other write
      // path. (`sandforge.sync.maxConcurrentOps` caps concurrent sync *runs* —
      // see SyncScheduleHandler — not the jobs inside one.)
      const bulkManager = bulkManagerOf(this.deps);
      // Build the record writer: mutualizes insert/upsert/update/delete across
      // the streaming, Bulk API, and REST batch paths (see BulkDataWriter).
      const recorded = creations ? progress.over(syncWriterCalls(creations, keeper)) : undefined;
      // Of a run that anonymizes, the real values it writes over: see `syncWrittenOver`.
      const writtenOver = syncWrittenOver(targetConn, config, this.anonymizationMode(), (line) =>
        this.deps.log(line),
      );
      const calls = writtenOver ? writtenOver.watching(recorded) : recorded;
      const recordWriter = new BulkDataWriter({
        connection: targetConn,
        bulkExecutor,
        bulkManager,
        retryConfig: robustnessConfig.retry,
        signal: abortController.signal,
        pauseGate,
        onProgress: (processed, total, label) => {
          const pct = Math.round((processed / total) * 100);
          progress.step(pct, processed, total, label);
          this.liveTracker?.updateProgress(operationId, pct, processed, total, label);
        },
        log: (message) => this.deps.log(message),
        // Each call as it goes and as it answers, kept by the run's recorder,
        // a Bulk API job with its id once the org opened it: see
        // `syncWriterCalls`. The object's write notes what no call answered
        // once it returns (`noteUnanswered`).
        ...(calls
          ? {
              calls: {
                ...calls,
                broken: (objectName, operation, rows) => {
                  callBroke = true;
                  calls.broken?.(objectName, operation, rows);
                },
              },
            }
          : {}),
        // A call a limit of the target's automation refuses goes again
        // smaller, within what the run's gate allows (`writerOfTheRun`).
        splitOnLimits: true,
        look: readers.look,
        ...(writtenOver ? { outOfFeed: writtenOver.outOfFeed } : {}),
      });
      // What it dates anew of the records of other runs, kept for their removals.
      const dated = {
        orgId: config.targetOrgId,
        dates: datesIn(config.targetOrgId, operationId),
        org: removalOrg(targetConn, 'sync:execute'),
      };
      const writer = dated.dates.writing(dated.org, recordWriter, { bringsBack: true });
      writerOfTheRun = writer;

      // Lazy-import sync dependencies
      const { DataSync } = await import('../../modules/sync/DataSync.js');
      const { ConflictResolver } = await import('../../modules/sync/ConflictResolver.js');
      const { FieldMappingService } = await import('../../modules/sync/FieldMapping.js');
      const { TransformPipeline } = await import('../../modules/sync/TransformPipeline.js');

      /** A write about to go to the target: once one goes, the run has written. */
      const sending = (rows: readonly unknown[]): void => {
        if (rows.length > 0) wrote = true;
      };
      const dataSync = new DataSync({
        // Each call of a write told to the run as it answers, beside the
        // run's own recorder: the pairs of what it wrote are kept as it goes.
        upsert: (objectName, externalIdField, records, batchSize, calls) => {
          sending(records);
          return writer.upsert(objectName, externalIdField, records, batchSize, calls);
        },
        insert: (objectName, records, batchSize, calls) => {
          sending(records);
          return writer.insert(objectName, records, batchSize, calls);
        },
        // Each row once, when the run asks it of the lookups it owes.
        update: (objectName, records, batchSize, options) => {
          sending(records);
          return writer.update(objectName, records, batchSize, options);
        },
        delete: (objectName, recordIds, batchSize) => {
          sending(recordIds);
          return writer.delete(objectName, recordIds, batchSize);
        },
        describeTargetFields: readers.describeTargetFields,
        refusalReads: refusalReadsOf(targetConn),
        runningUser: async () => (await targetConn.identity()).user_id,
        limitNotes: (objectName, operations) => writer.limitNotes(objectName, operations),
      });
      const conflictResolver = new ConflictResolver();
      const fieldMapping = new FieldMappingService();
      const transformPipeline = new TransformPipeline();

      const syncDeps = {
        dataSync,
        conflictResolver,
        fieldMapping,
        transformPipeline,
        querySource: readers.querySource,
        // An encrypted field the source's user reads masked is left out of every record.
        maskedSourceFields: readers.maskedSourceFields,
        // Its describe, for what a delta read does not follow of a filter.
        sourceFields: readers.sourceFields,
        queryTarget: readers.queryTarget,
        services: this.deps.services,
        // The personal data of its rows anonymized in the mode everything, or
        // as its configuration asks: a schedule's and a pipeline's as the panel's.
        anonymization: await this.anonymizationFor(readers.sourceConn),
        // Same contract as seed: without BOTH the config and the callback the
        // `grappe:*` channels never fire and the run's Grappe panel stays blank.
        grappeConfig: readGrappeConfig(this.deps.services),
        onGrappeEvent: (event: GrappeEventEnvelope) => postGrappeEvent(this.deps, event),
        countSource: readers.countSource,
        countPersonAccounts: readers.countPersonAccounts,
        // The parents its objects' lookups name written first, from the
        // describe each write reads too.
        describeTargetFields: readers.describeTargetFields,
        // The same, asked of the target again once the mute's lease assigned
        // a permission set, which may have opened record types to the user.
        describeTargetFieldsAgain: readers.describeTargetFieldsAgain,
        // The lease the gate took, given back once the last write is through,
        // before the record types the target gave are read back.
        leaseOfTheGate: () => muting?.lease(),
        // What reads back the record types the target gave the records the
        // run created without one, once its writes are through, as the
        // command line reads them.
        queryTargetRows: targetRows,
        refusalReads: refusalReadsOf(targetConn),
        // What the run gives its records once they are in, held to what they hold right before it.
        targetClock: clockOf(targetConn),
        runningUser: async () => (await targetConn.identity()).user_id,
        // The tasks the target writes for the run's emails are the run's: it keeps no value of them.
        ...(keeper ? { madeForTheRun: madeForTheRunBy(keeper) } : {}),
        querySourceRows: readers.querySourceRows,
        // What an earlier run of a saved configuration copied, still in the
        // target, left as it is: found by the ids each insert reads.
        readSourceIds: readers.readSourceIds,
        readSourceRows: readers.readSourceRows,
        sourceBound: readers.sourceBound,
        findInTarget: readers.findInTarget,
        // Held, before its first write, to the target's data storage, its
        // daily emails and the setting's volume: asked of the user who
        // started it, refused past the emails when nobody watches it.
        // Asked to take a checkpoint first, the gate scopes it from what still
        // runs, asks about it, and takes it once the question is answered,
        // before the mute's lease.
        writeGate: ((): SyncWriteGate => {
          const policy: SyncGatePolicy =
            triggeredBy === 'schedule' || triggeredBy === 'pipeline' ? 'unattended' : 'ask';
          if (!muteAutomation) {
            return emailsKeptBy(
              this.writeGateFor(config, readers, policy, undefined, checkpoint?.gate),
            );
          }
          // Asked to mute, the gate plans the mute from what the target runs
          // on the objects the run writes, measures what still runs, and
          // takes the lease once it lets the run write.
          muting = mutingSyncWriteGate(
            (read, mutePlan) =>
              this.writeGateFor(config, readers, policy, read, checkpoint?.gate, mutePlan),
            this.targetAutomationOf(config),
            this.mutePlanOf(targetConn),
            operationId,
            {
              target: orgDisplayName(
                this.deps.orgManager.getOrg(config.targetOrgId),
                config.targetOrgId,
              ),
              liftedBy: syncEmailsAnswerOf(policy).emailsLiftedBy,
            },
          );
          return emailsKeptBy(muting.gate);
        })(),
        // Both orgs' record types, a record's mapped to the target's.
        recordTypes: readers.recordTypes,
        // Both orgs' currencies: a row in one the target does not hold active
        // goes in its corporate currency, its amounts converted.
        currencies: readers.currencies,
        // Both orgs' standard price books: the source's matched to the
        // target's, and the prices written as the platform takes them.
        standardPricebooks: readers.standardPricebooks,
        onObjectBegun: (begun: SyncObjectBegun) => progress.begin(begun),
        // The controller the registry aborts: Live Operations' Cancel, and
        // the Sync page's.
        signal: abortController.signal,
        // The page's Pause and Resume.
        pauseGate,
        // A delta configuration's watermarks, kept beside it.
        deltaStore: this.deltaStoreFor(),
        deltaReads: readers.deltaReads,
        targetObjects: readers.targetObjects,
        // When a configuration that settles by date wrote last, kept beside it.
        ownWrites: this.syncConfigStore.ownWritesStore(),
        // The files of the records it writes, when the configuration copies
        // them, with their progress on the run's.
        files: {
          ...readers.files,
          copy: datedWrites(readers.files.copy, () => dated),
          onProgress: (percent: number, label: string) => {
            progress.step(percent, 0, 0, label);
            this.liveTracker?.updateProgress(operationId, percent, 0, 0, label);
          },
        },
        ...(creations ? { creations, runUser } : {}),
        ...keepingRelations(overwrites, creations),
        look: readers.look,
        // Which record of the target each record of a saved configuration's
        // runs became: an earlier run's copy is what a lookup at it names. A
        // run of it that stopped part way refuses the run (`earlierRunOpen`).
        idMap: this.idMapFor(),
        earlierRuns: this.earlierRunsFor(config),
        // Another run of it still going refuses it too (`syncRunLock`).
        runLock: this.runLockFor(config),
      };
      if (!this.deps.services) {
        throw new Error(
          'SyncOpsHandler: composition-root services not injected. Wire ExtensionHandlersDeps.services in extension.ts.',
        );
      }
      const orchestrator = this.deps.services.syncOrchestrator(syncDeps);

      await this.assertFieldTypesMatch(
        config,
        sourceConn,
        targetConn,
        robustnessConfig.timeouts.describe,
      );

      progress.step(10, 0, 1, 'Initializing sync');
      const wentThroughIt = await orchestrator.execute(config).finally(async () => {
        mutedAutomation = await muting?.release();
      });
      const ran = (await writtenOver?.said(wentThroughIt)) ?? wentThroughIt;
      // Its checkpoint kept once it wrote, deleted when it wrote nothing: a
      // run stopped before its first write, or with no row to write.
      const kept = await this.settleRunCheckpoint(checkpoint, wrote, operationId);
      // The objects whose read of the source the bound cut: the run copied
      // part of each, and is partial, as the command line says it. It ended
      // on success — its file, the page, the history and Live Operations —
      // with a toast that closed itself the only word of the cut. A failure
      // stays one; the cut is named beside it.
      const cut = [...readers.cutAtReadCap];
      const status = ran.stoppedByFile ? endedByItsFile(syncRunWrote(ran), callBroke) : ran.status;
      /** Why its own file stopped it, and before what: nobody cancelled it. */
      const stoppedFor = ran.stoppedByFile
        ? (ran.error ?? runFileStoppedWords('no reason given'))
        : undefined;
      const result: SyncExecutionResult = {
        ...ran,
        status,
        // On its results and in its History, as in Live Operations.
        ...(stoppedFor !== undefined ? { error: withTheWayOut(stoppedFor) } : {}),
        ...(cut.length > 0
          ? {
              status: status === 'success' ? 'partial' : status,
              readCap: readers.readCap,
              cutAtReadCap: cut,
            }
          : {}),
        ...(mutedAutomation ? { mutedAutomation } : {}),
        ...(kept ? { checkpoint: kept } : {}),
      };
      await creations?.end({ status: result.status, cancelled: result.cancelled === true });
      closeBackup();
      /** What it went through over all its objects: its progress counts within each call's object. */
      const wentThrough = { records: result.totalProcessed };
      if (result.cancelled) {
        this.endCancelled(operationId, wentThrough);
      } else if (stoppedFor !== undefined) {
        endStoppedRun(
          this.deps,
          { registry: this.registry, liveTracker: this.liveTracker },
          operationId,
          {
            why: stoppedFor,
            wrote: result.status !== 'failure',
            wentThrough,
          },
        );
      } else {
        sendOperationProgress(this.deps, operationId, 100, 1, 1, 'Sync complete');
        sendOperationCompleted(this.deps, operationId, {
          status: (result as { status?: string }).status ?? 'completed',
        });
        // A run the org refused whole, or that a check stopped, resolves too:
        // it is no more a success in Live Operations than on the Sync page.
        if (result.status === 'failure') {
          const why = result.error ?? 'No record could be synced.';
          this.liveTracker?.fail(operationId, why, wentThrough);
        } else if (result.status === 'partial') {
          this.liveTracker?.partial(operationId, undefined, wentThrough);
        } else {
          this.liveTracker?.complete(operationId, wentThrough);
        }
      }
      this.dmlTracker.markCompleted(operationId);
      if (config.files) {
        const outcomes = result.objectResults.flatMap((r) => (r.files ? [r.files] : []));
        this.deps.log(`[sync] ${operationId} files: ${filesSummaryLine(outcomes)}`);
      }
      checkApiLimits(sourceConn.limitInfo, 'sync:execute completion (source)');
      checkApiLimits(targetConn.limitInfo, 'sync:execute completion (target)');

      // Persist the execution in the sync history (powers sync:history:*).
      // A logging failure must never fail the sync itself — log and move on.
      try {
        this.historyLogger?.logExecution(config, result, triggeredBy);
      } catch (historyErr: unknown) {
        this.deps.log(`[WARN] sync history logging failed: ${extractErrorMessage(historyErr)}`);
      }
      this.recordRun(config, operationId, result, guardDecision, triggeredBy, emails);

      const response = buildResponse(this.deps, msg, 'sync:execute:response', result);
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
      return result;
    } catch (err: unknown) {
      // What it created before it failed stays removable, the run ended.
      await creations?.end({ status: 'failure' });
      closeBackup();
      this.dmlTracker.markFailed(operationId);
      // The checkpoint it took first, kept once it wrote, deleted when it
      // wrote nothing: its lease refused after the take among them.
      const kept = await this.settleRunCheckpoint(checkpoint, wrote, operationId);
      const deleted = kept?.state === 'deleted';
      this.liveTracker?.fail(operationId, extractErrorMessage(err));
      // Refused before its first write — by its write gate, or for an insert
      // that could not tell what earlier runs copied: nothing was written, so
      // it is recorded as stopped, under its code, as a run Production Guard
      // stopped is, and the history keeps no run of it. The page words the
      // refusal by its code; one of its checkpoint's carries the take's.
      if (err instanceof SyncRunRefused) {
        const refusal = checkpoint?.refusal();
        const message = deleted ? `${err.message} ${BEFORE_RUN_DELETED_WORDS}` : err.message;
        // The page says what became of the checkpoint itself, in its language.
        const beside = {
          ...(refusal ? { checkpointRefusal: refusal.code } : {}),
          ...(kept ? { checkpoint: kept } : {}),
        };
        recordWriteRun(this.deps, {
          action: 'sync_execute',
          module: 'sync',
          operationId,
          orgId: config.targetOrgId,
          outcome: 'stopped',
          guard: guardDecision,
          code: err.code,
          details: {
            triggeredBy,
            ...(refusal ? { checkpointRefusal: refusal.code } : {}),
            ...runEmailsDetailsOf(emails),
          },
        });
        sendHandlerError(this.deps, 'sync:execute', 'sync:error', msg, err, {
          code: err.code,
          extraPayload: beside,
        });
        sendOperationFailed(this.deps, operationId, message, false, {
          context: {
            module: 'sync',
            operation: msg.type,
            ...objectsFailureContext(config.objects),
          },
        });
        return {
          ...err.result,
          configId: config.id,
          operationId,
          status: 'failure',
          timestamp: new Date().toISOString(),
          error: message,
          refusedCode: err.code,
          ...(kept ? { checkpoint: kept } : {}),
        };
      }
      // Transport-level failure: the org was unreachable — queue the config so
      // OfflineManager replays it when connectivity returns.
      // Guard on `triggeredBy`: a replay (`rerun`) that fails again is NOT
      // re-queued. Without this the drain loop is infinite — each failed replay
      // re-enqueues while the probe still reports 'online', the debounced drain
      // replays it a second later, and every cycle fires operationQueued +
      // operationExecuted notifications. One replay attempt, then the failure
      // surfaces through the normal operation:failed channel and that's it.
      // A run asked to take a checkpoint first is not queued either: replayed
      // from its configuration alone, it would write with no checkpoint to
      // rewind it to, which the person had asked for. Nor is one asked to mute
      // the target's automation, which a replay ran unmuted, or one that had
      // written: replayed whole, it inserted its first objects twice.
      const replayable =
        isNetworkError(err) && triggeredBy !== 'rerun' && checkpointFirst === undefined;
      if (replayable && !wrote && !muteAutomation && this.deps.infraServices?.offlineManager) {
        const queued = this.deps.infraServices.offlineManager.enqueue({
          id: operationId,
          type: 'sync',
          orgId: config.targetOrgId,
          payload: { config: config as unknown as Record<string, unknown> },
        });
        if (queued) {
          this.deps.log(`[OFFLINE] sync queued for replay on reconnect: ${operationId}`);
        }
      } else if (isNetworkError(err) && triggeredBy === 'rerun') {
        this.deps.log(
          `[OFFLINE] sync replay failed again — not re-queued (replay outcomes surface via operation:failed): ${operationId}`,
        );
      } else if (replayable) {
        this.deps.log(
          `[OFFLINE] sync not queued for replay (${wrote ? 'it wrote before the cut' : 'it mutes the automation'}): ${operationId}`,
        );
      }
      // Dual channel, single display (see startExecution): operation:failed
      // carries the lifecycle, sync:error settles the in-flight mutation with
      // the real message. Scheduled runs have no listener — the extra message
      // is simply ignored. A run that failed before its first write says its
      // checkpoint is gone with it: the page in its language, from `checkpoint`.
      const failed = deleted
        ? new Error(`${extractErrorMessage(err)} ${BEFORE_RUN_DELETED_WORDS}`)
        : replayable && wrote
          ? new Error(`${extractErrorMessage(err)} ${NOT_REPLAYED_WROTE_WORDS}`)
          : err;
      // Failure-status result (instead of a rejection) so scheduled executions
      // can persist lastResult='failure' without an unhandled rejection in the
      // BackgroundOperationRegistry's monitored promise.
      // A run that failed partway through carries what it had already written
      // (SyncRunFailure). Without it every failure read as "0 objects, 0 ms".
      const partial = err instanceof SyncRunFailure ? err.result : undefined;
      const failureResult: SyncExecutionResult = {
        ...(partial ?? {
          objectResults: [],
          totalProcessed: 0,
          totalSuccess: 0,
          totalFailed: 0,
          totalSkipped: 0,
          duration: 0,
        }),
        configId: config.id,
        operationId,
        status: 'failure',
        timestamp: new Date().toISOString(),
        error: extractErrorMessage(failed),
        ...(kept ? { checkpoint: kept } : {}),
      };

      // The page says a run cut after it wrote is not run again in its
      // language, beside the connection's words and code, which it explains;
      // and shows of any that wrote what it did by then, and its removal.
      sendHandlerError(this.deps, 'sync:execute', 'sync:error', msg, err, {
        extraPayload: {
          ...(kept ? { checkpoint: kept } : {}),
          ...(replayable && wrote ? { wroteBeforeCut: true } : {}),
          ...(partial?.created ? { result: failureResult } : {}),
        },
      });
      sendOperationFailed(this.deps, operationId, extractErrorMessage(failed), true, {
        context: { module: 'sync', operation: msg.type, ...objectsFailureContext(config.objects) },
      });

      // Persist the failed execution too (same contract as the success path
      // above). A run that threw is precisely the one the user needs in the
      // history panel — it is what `sync:history:rerun` replays — and logging
      // only successes left history and re-run dead for every failed run.
      // A logging failure must never mask the sync's own error.
      try {
        this.historyLogger?.logExecution(config, failureResult, triggeredBy);
      } catch (historyErr: unknown) {
        this.deps.log(`[WARN] sync history logging failed: ${extractErrorMessage(historyErr)}`);
      }
      // What it wrote before it failed is in the partial result, when there is one.
      this.recordRun(config, operationId, failureResult, guardDecision, triggeredBy, emails);

      return failureResult;
    } finally {
      this.pauseGates.delete(operationId);
      if (this.activeOperationIds.has(operationId)) {
        this.deps.infraServices?.performanceTracker?.complete(operationId);
        this.activeOperationIds.delete(operationId);
      }
    }
  }
}
