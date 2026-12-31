import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as z from 'zod';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  AuditAction,
  AuditOutcome,
  CheckpointReplayAnnex,
  CheckpointReplayChoices,
  CheckpointReplayRefusal,
  ForgeAutomationWrite,
  ForgeConfig,
  ForgeGraph,
  ForgeRemovalSteps,
  ForgeSweepResult,
  FrozenDiscoveryOrigin,
  FrozenGraphCoverage,
  FrozenLastVerifyInfo,
  FrozenLoadApiRequests,
  FrozenLoadAutomationInfo,
  FrozenLoadEmailsInfo,
  FrozenLoadLeaves,
  FrozenLoadReportInfo,
  FrozenLoadStorageInfo,
  FrozenProjectConfig,
  FrozenRemovalPreview,
  FrozenReplayInfo,
  FrozenReplayLoadConfig,
  FrozenReplayRef,
  FrozenReplayRequest,
  FrozenReloadSweep,
  FrozenReloadSweepListing,
  FrozenRemovalResult,
  FrozenRulesFileInfo,
  FrozenSelectProgress,
  FrozenSelectionSummary,
  FrozenStatusInfo,
  ForgeRunObjectRecords,
  ForgeTargetAutomation,
  GuardDecision,
  MutedAutomation,
  MutePlan,
  OrgCheckpoint,
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunCheckpointRequest,
  RunCheckpointTaken,
} from '@sandforge/shared';
import {
  AUDIT_TRAIL_LIMIT,
  aliasWordOf,
  auditMutedOf,
  checksNotMade,
  guardTierOf,
  removalStepsWithSweep,
  removalStepsWrites,
  stillRunningOf,
  orgDisplayName,
} from '@sandforge/shared';
import { ProductionGuard, withGivenAnswer } from '../../core/precheck/ProductionGuard.js';
import type { SafetyTier } from '../../core/precheck/ProductionGuard.js';
import { asOneChange } from '../../core/storage/ConfigStore.js';
import {
  consultProductionGuard,
  strongerDecision,
} from '../../core/precheck/consultProductionGuard.js';
import { AuditTrailStore, noteRunBegun, recordWriteRun } from '../../modules/audit/auditTrail.js';
import { stoppedByFile } from '../../modules/audit/stoppedByFile.js';
import {
  NOTHING_REMOVED,
  objectsRemovedOf,
  removalOrg,
  removeRunRecords,
  setBackToDraftOf,
  type RemovalOrg,
  type RemovalPreviewObject,
  type RunRemovalOptions,
  type RunRemovalOutcome,
} from '../../modules/forge/ForgeRunRemoval.js';
import { numberRoomOf } from '../../modules/forge/describeBounds.js';
import { datesIn, type MovedDates } from '../../modules/forge/movedDates.js';
import {
  datasetSince,
  notCheckedOf,
  type DatasetNotChecked,
} from '../../modules/frozendataset/datasetSince.js';
import {
  deactivatedHoldReads,
  deactivatedInPlace,
  leavesRecordsRefusal,
  leftByReloadSweeps,
} from '../../modules/frozendataset/undeletableHold.js';
import { leavesOfLoads, type RemovalPreviewed } from '../../modules/frozendataset/loadLeaves.js';
import {
  listSweeps,
  type SweepTake,
  sweepAuditDetails,
  sweepAuditObjects,
  sweepAutomationOf,
  sweepEndWith,
  sweepParts,
  SweepsInOneGo,
  type SweepInput,
  type SweepParts,
  type SweepTies,
} from '../../modules/forge/ForgeRunSweep.js';
import {
  otherRunsInSweep,
  removalBeganOf,
  removalSweepOf,
  sweepOrgOf,
  sweepRefusalCode,
  withoutPlatformCopies,
  writtenWithCalls,
  type LocalRun,
  type OtherModuleRuns,
  type RemovalSweep,
} from './removalSweep.js';
import { replayStopOf, type ReplayStops } from './replayStops.js';
import { unansweredWrite } from '../../modules/forge/runsBesideCalls.js';
import { runNotRead } from '../../modules/forge/runsNotRead.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import {
  isMuteRefusedError,
  muteForRun,
  muteOrgOf,
  mutePartOf,
  type HeldMute,
  type MuteLeaseOptions,
  type RunMute,
} from '../../modules/forge/AutomationMuteLease.js';
import {
  API_BUDGET_EXCEEDED,
  CHECKPOINT_REFUSED,
  apiBudgetCheckOf,
  apiBudgetRefusal,
  automationReadRequests,
  checkpointPartOf,
  checkpointScopeStop,
  countedStorageBytes,
  deliverabilityPartOf,
  limitsOfOrg,
  readApiBudget,
  readDataStorage,
  storageCountedWords,
  storageRoomMB,
  STORAGE_ROUNDING_MARGIN_MB,
  takeCheckpointFirst,
  readEmailLimits,
  type ApiBudgetCheck,
  type DataStorage,
  type LimitsTransport,
} from '../../modules/forge/ForgeRunGate.js';
import { automationRoomOf, roomBytesOf } from '../../modules/forge/fitBudget.js';
import { refusalReadsOf } from '../../modules/forge/stages/refusalReads.js';
import { duplicateRulesOf } from '../../modules/seed/seedDuplicateRules.js';
import {
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
} from '../../modules/forge/targetDeliverability.js';
import { runEmailsDetailsOf, runEmailsSaidOf } from '../../modules/forge/runEmailsSaid.js';
import {
  beforeRunFailedWords,
  type BeforeRunAsk,
  type BeforeRunCheckpoints,
  type BeforeRunOwn,
} from '../../modules/checkpoint/beforeRunCheckpoint.js';
import { takenByRemoval } from '../../modules/forge/previewedRemoval.js';
import { previewedObjects, removalSpanOf } from '../../modules/frozendataset/loadRemovalReads.js';
import { keepLoadDates, loadWindowOf } from '../../modules/frozendataset/removalWindow.js';
import { loadsOfStatus } from '../../modules/frozendataset/loadsOfStatus.js';
import { orgsOfSasKeys, sasFilesOf } from '../../modules/frozendataset/sasOrgKey.js';
import { ReplayMappingStore } from '../../modules/frozendataset/ReplayMappingStore.js';
import { targetDescribeOf } from '../../modules/frozendataset/targetDescribe.js';
import {
  calledOf,
  listedLoad,
  openCallsOfLoad,
  loadRemovalStatus,
  loadCallsAhead,
  removalCallsAhead,
  removalCallsOf,
} from '../../modules/frozendataset/loadCallSettle.js';
import { answerCallWord } from '../../modules/frozendataset/loadCallWord.js';
import { removalRefusalOf, sweepsAlone } from '../../modules/frozendataset/loadRemovalRefusal.js';
import {
  LOAD_JOB_ENDED,
  jobEndedWords,
  loadOnceItsJobsAnswered,
  readLoadJobs,
  recordsJoined,
  refusedForItsJobs,
  type LoadJobRead,
} from '../../modules/frozendataset/loadJobs.js';
import { LoadLineRefusedError } from '../../core/engine/callLines.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import {
  removalAuditObjects,
  removalAuditOutcome,
  removalMark,
  removalStatus,
} from '../../modules/forge/removalOutcome.js';
import { automationNames } from '../../modules/forge/changedWhileWriting.js';
import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import { organizationIdNowOf, orgsNowOf } from './organizationIdNow.js';
import type {
  BackgroundOperationRegistry,
  PendingStart,
} from '../../core/engine/BackgroundOperationRegistry.js';
import {
  buildResponse,
  sendHandlerError,
  sendNotification,
  sendOperationStarted,
  sendOperationProgress,
  sendOperationCompleted,
  sendOperationFailed,
  robustnessConfigOf,
  bulkManagerOf,
  ABORTED_BEFORE_START,
  PRODUCTION_GUARD_MISSING,
  undeletableAsker,
} from './HandlerTypes.js';
import { payloadText, WritingOrgs } from './writingOrgs.js';
import {
  validatePayload,
  frozenAsCodePayloadSchema,
  frozenConfigImportPayloadSchema,
  frozenConfigSavePayloadSchema,
  frozenSelectPayloadSchema,
  frozenExtractPayloadSchema,
  frozenLoadPayloadSchema,
  frozenRemoveAutomationPayloadSchema,
  frozenRemovePayloadSchema,
  frozenRemovePreviewPayloadSchema,
  frozenRemoveSweepPayloadSchema,
  frozenRemoveAcceptCallPayloadSchema,
  frozenRulesApprovePayloadSchema,
  frozenRulesClearPayloadSchema,
  frozenRulesDraftPayloadSchema,
  frozenVerifyReplayPayloadSchema,
} from '../validatePayload.js';
import { logger } from '../../logger.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { frozenAuditObjects, frozenContactPointsAudit, loadedRecords } from './frozenLoadCounts.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import { organizationRead } from '../../core/precheck/orgKindLive.js';
import { readOrgClassification, toolingReadOf } from '../../core/precheck/readOrgClassification.js';
import { currentUserName } from '../../core/connection/sfEnvironment.js';
import { EMAIL_MESSAGE } from '../../core/common/platformRecords.js';
import { orgCurrencyOf } from '../../core/common/recordCurrencies.js';
import { queryAll, type PagedReads } from '../../core/common/soqlQueryHelper.js';
import { throttle } from '../../core/common/throttle.js';
import { TimeoutManager, TimeoutError } from '../../core/engine/TimeoutManager.js';
import { clearedCoverage } from '../../modules/frozendataset/clearedWithoutARule.js';
import { TextsCutShort, textsCutCoverage } from '../../modules/dataops/textsCut.js';
import { controlRefusalOf } from '../../modules/frozendataset/controlRefusal.js';
import { peopleOfADataset } from '../../modules/frozendataset/datasetPeople.js';
import { loadWriters, type LoadWriters } from '../../modules/frozendataset/loadWriters.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows.js';
import {
  DEFAULT_MAX_NODES,
  GraphDiscoveryService,
} from '../../modules/forge/GraphDiscoveryService.js';
import { holdsAPlace } from '../../modules/forge/GraphDiscoveryService.js';
import type {
  DiscoveryOptions,
  ObjectDescribe,
} from '../../modules/forge/GraphDiscoveryService.js';
import { archiveOf, withArchivedActivities } from '../../modules/dataops/archivedActivities.js';
import { SchemaCache } from '../../core/metadata/SchemaCache.js';
import type { ChangesAhead } from '../../core/removal/changesAhead.js';
import { readAsNoted } from '../../core/metadata/readAs.js';
import { readPicklistFieldValues } from '../../core/metadata/recordTypePicklists.js';
import type { ScopableField } from '../../modules/forge/ScopedSoqlBuilder.js';
import {
  CoverageMatrixSelector,
  CustomMetadataCalloutMockDetector,
  DeterministicPseudonymizer,
  EMPTY_RULES_FILE,
  FrozenDatasetAnonymizer,
  FrozenDatasetExtractor,
  FrozenDatasetLoader,
  FrozenDatasetWriter,
  DatasetIncompleteError,
  FrozenLoadCancelledError,
  FrozenLoadFailedError,
  InsideRepoPathError,
  LoadConfigError,
  LoadGuardError,
  LoadRecordsExceededError,
  MissingSaltError,
  NonReidentificationControl,
  PostLoadVerifier,
  ReloadTakesAlongError,
  SELECTION_FILE_NAME,
  SelectionRefusedError,
  SasPathGuard,
  SasReferenceIdMappingStore,
  ScopedDossierHealthChecker,
  assertLoadTier,
  TargetRecordTypeIdResolver,
  VolumetryBudgetExceededError,
  frozenDatasetDigest,
  holdsSchemaWords,
  lacksItsWords,
  buildFrozenManifest,
  contactPointsKeptIn,
  contractOfLoad,
  countingContractPath,
  createBulkDmlWriter,
  datasetRecordCount,
  leftToThePlatformCoverage,
  loadAsked,
  loadCreatedRecords,
  loadRecordsKept,
  manifestInfoAt,
  loadRecordsLeft,
  loadsSweptWith,
  loadTokensFromSas,
  parsePseudonymRules,
  readDiscoveryFromSas,
  readFrozenDataset,
  readWholeDataset,
  readSelectionFor,
  readSelectionFromSas,
  requiredFieldsLeftEmpty,
  rootsNotReadOf,
  rulesFileStateOf,
  RulesFileError,
  approvalReadingOf,
  draftRules,
  filledSince,
  pendingKeepOf,
  proposedKeepsHeld,
  readDraftObjects,
  rulesReviewOf,
  withDraftRules,
  withKeepApproved,
  sanitizeControlReport,
  schemaStampOf,
  serializePseudonymRules,
  toManifestInfo,
  unruledCoverage,
  whyNotReused,
  withFieldsCleared,
  withSchemaDefaults,
  pilotScopeOf,
  writeDiscoveryToSas,
  writeSelectionToSas,
  writtenByThePlatformOf,
  type DiscoveringStep,
  type KeptDiscovery,
  type CoverageSelectionResult,
  type FrozenDataset,
  type FrozenDmlWriter,
  type FrozenLoadConfig,
  type FrozenLoadProgressEvent,
  type FrozenLoadReport,
  type FrozenManifest,
  type LoadWritten,
  type PostLoadVerdict,
  type RecordedLoad,
  type StoppedCall,
  type RuleSchemaField,
  type TargetOrgAccess,
} from '../../modules/frozendataset/index.js';
import {
  commandLineSaltKeeper,
  type FrozenSaltKeeper,
} from '../../modules/frozendataset/FrozenSalt.js';
import {
  auditedLoadsOf,
  lastWriteOfLoad,
  notedLoadsInto,
  otherSasRunsOf,
  sasMarkOf,
  type MarkedLoad,
} from '../../modules/frozendataset/otherSasLoads.js';
import { loadEmailsOf, type LoadEmails } from '../../modules/frozendataset/loadEmails.js';
import {
  loadRequestsEstimate,
  type LoadRequestsInput,
} from '../../modules/frozendataset/loadRequests.js';
import { relationsWithoutAddress } from '../../modules/frozendataset/datasetEmailRelations.js';
import { loadAutomationOf } from '../../modules/frozendataset/loadAutomation.js';
import {
  loadPreviewRuns,
  type LoadPreviewRuns,
} from '../../modules/frozendataset/loadPreviewRuns.js';
import { gateLoadTier } from '../../modules/frozendataset/loadTierGate.js';
import { lockResentPart } from '../../modules/frozendataset/stoppedLoad.js';
import { recordsWritten, wroteOrMayHave } from '../../modules/frozendataset/loadWrote.js';
import { writtenPerObjectPart } from '../../modules/frozendataset/writtenBeforeStop.js';
import { makeFolderOf } from '../../modules/frozendataset/sasFolder.js';
import { newDatasetDir, newSasDir, sasRefusalDetail } from './frozenSasPlace.js';
import {
  FROZEN_EARLIER_LOAD_OPEN,
  FrozenEarlierLoadOpenError,
  earlierLoadOpenBefore,
} from '../../modules/frozendataset/earlierLoadOpen.js';
import {
  frozenAsCodeOf,
  frozenConfigFileOf,
  frozenConfigFromFile,
} from '../../modules/frozendataset/configFile.js';
import {
  CheckpointStoreError,
  defaultCheckpointStoreRoot,
  openCheckpointStore,
  organizationKey,
  type CheckpointFolder,
  type OrgCheckpointStore,
} from '../../modules/checkpoint/OrgCheckpointStore.js';
import { receivedStoreRootOf } from '../../modules/checkpoint/checkpointArchive.js';
import { readReplayAnnex } from '../../modules/checkpoint/replay/replayAnnex.js';
import {
  convertCheckpoint,
  type ReplayConversion,
  type ReplayTarget,
} from '../../modules/checkpoint/replay/checkpointToDataset.js';
import { replaySinceAudit } from '../../modules/checkpoint/replay/replayPredates.js';
import {
  COMMAND_LINE_REPLAY_WORDS,
  replayAuditDetails,
  replaySourceRefusal,
  type ReplayGuardTarget,
} from '../../modules/checkpoint/replay/replaySourceGuard.js';
import {
  ReplayStore,
  defaultReplayStoreRoot,
  type ReplayFolder,
} from '../../modules/checkpoint/replay/replayStore.js';

/**
 * The writer of a preview: it writes nothing, and says so if a write ever
 * reaches it — a preview reads what the load reads before its first write,
 * and stops there.
 */
const PREVIEW_WRITER: FrozenDmlWriter = {
  insert: async () => {
    throw new Error('A preview writes nothing.');
  },
  update: async () => {
    throw new Error('A preview writes nothing.');
  },
  delete: async () => {
    throw new Error('A preview writes nothing.');
  },
};

/** Message types handled by FrozenDatasetHandler. */
const FROZEN_TYPES = new Set([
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
]);

/**
 * The code a reload is refused with, before anything is written, when a
 * removal of the loads it replaces would leave records in the org.
 */
const REPLACE_LEAVES_RECORDS = 'REPLACE_LEAVES_RECORDS';

/** What a refused reload read that each load's removal would leave, on its error. */
const leavesSaid = (refused: {
  error: unknown;
  leaves?: FrozenLoadLeaves[];
}): { leaves?: FrozenLoadLeaves[] } => (refused.leaves ? { leaves: refused.leaves } : {});

/** What a removal has found once it knows what it deletes, nothing deleted yet. */
export interface FrozenRemovalQuestion {
  /** What the target runs on what the removal and its sweep delete, or why it could not be read. */
  read: ForgeTargetAutomation | { unread: string };
  /** What each step of the removal writes, what the sweep deletes among its deletes. */
  steps: ForgeRemovalSteps;
  /** The mute asked for, planned from that read, nothing assigned yet. */
  mute: RunMute | undefined;
}

/** Why a removal goes no further, in the words and under the code its error carries. */
export interface FrozenRemovalStop {
  message: string;
  code: string;
}

/**
 * What the command line asks a removal, as the commands that take a run back
 * ask it: once the sweep has read what it takes and Production Guard answered,
 * before the lease, a person answering holding no permission set assigned, and
 * before the first delete. The panel's confirmation lists all this before the
 * org's name is typed; the sweep the command line sends does not read before
 * the removal does, so the question waits for it, on what both delete.
 */
export type FrozenRemovalAsker = (
  question: FrozenRemovalQuestion,
) => Promise<FrozenRemovalStop | undefined>;

/** A removal its asker stopped before its first delete. */
class RemovalStopped extends Error {
  constructor(readonly stop: FrozenRemovalStop) {
    super(stop.message);
    this.name = 'RemovalStopped';
  }
  get code(): string {
    return this.stop.code;
  }
}

/**
 * A load its gate on the emails stopped before its first write: past what the
 * target has left today (`FROZEN_EMAILS_EXCEEDED`), or delivered without the
 * accord (`EMAILS_NOT_ACCEPTED`), with what the gate found, for the panel to
 * say it.
 */
class LoadEmailsStop extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly emails: FrozenLoadEmailsInfo,
    /** The org the load was refused into, by its registered id. */
    readonly orgId: string,
  ) {
    super(message);
    this.name = 'LoadEmailsStop';
  }
}

/**
 * A load its question on the target's automation stopped before its first
 * write: the target runs automation as it inserts or updates, or would not
 * say what it runs, and the load came without the accord
 * (`AUTOMATION_NOT_ACCEPTED`), with what the question found, for the panel
 * to say it.
 */
class LoadAutomationStop extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly automation: FrozenLoadAutomationInfo,
    /** The org the load was refused into, by its registered id. */
    readonly orgId: string,
  ) {
    super(message);
    this.name = 'LoadAutomationStop';
  }
}

/**
 * A load its gate on the API requests stopped before anything was taken for
 * it: it takes more of them than the target has left today
 * (`API_BUDGET_EXCEEDED`), with what the gate counted, for the panel to say it.
 */
class LoadBudgetStop extends Error {
  readonly code = API_BUDGET_EXCEEDED;
  constructor(
    message: string,
    readonly apiRequests: FrozenLoadApiRequests,
    /** The org the load was refused into, by its registered id. */
    readonly orgId: string,
  ) {
    super(message);
    this.name = 'LoadBudgetStop';
  }
}

/** The code a load is refused under when its records take more data storage than the target has left. */
const FROZEN_STORAGE_EXCEEDED = 'FROZEN_STORAGE_EXCEEDED';

/** What a load's gate on the data storage measured, for the panel to say it. */
type FrozenLoadStorage = Omit<FrozenLoadStorageInfo, 'refusal'>;

/**
 * A load its gate on the data storage stopped before anything was taken for
 * it: its records take more than the target has left, with the figures.
 */
class LoadStorageStop extends Error {
  readonly code = FROZEN_STORAGE_EXCEEDED;
  constructor(
    message: string,
    readonly storage: FrozenLoadStorage,
    /** The org the load was refused into, by its registered id. */
    readonly orgId: string,
  ) {
    super(message);
    this.name = 'LoadStorageStop';
  }
}

/** MB as a refusal says them: rounded up, two decimals under 10. */
function megabytesWords(mb: number): string {
  const factor = mb < 10 ? 100 : 10;
  return String(mb <= 0 ? 0 : Math.ceil(mb * factor - 1e-9) / factor);
}

/**
 * The target's `/limits`, asked once however many of a preview's gates read
 * them: its data storage and its API requests read from one answer, as the
 * load reads them.
 */
function limitsReadOnce(conn: LimitsTransport): LimitsTransport {
  let answer: Promise<unknown> | undefined;
  return {
    request: (request) => {
      if (answer === undefined) {
        answer = Promise.resolve().then(() => conn.request(request));
        answer.catch(() => {});
      }
      return answer;
    },
  };
}

/**
 * The refusal of a load whose records take more data storage than the
 * target has left, or nothing: the dataset's records at most, by the
 * documented sizes, with what the target's automation that still runs
 * creates under them ({@link loadAutomationBytes}), against what is left
 * and, on a reload, what its purge deletes first. What is left is what the
 * target says less the half MB its rounding may hide and what runs from this
 * machine wrote to it, or are still writing, that it has not counted yet
 * ({@link storageRoomMB}), as the gates of a seed, a clone, an Autopilot run
 * and a sync take them off: read whole, a load let through records another
 * run was about to take the room of. A target that would not say holds nothing back. A pilot, the way out the
 * refusal names, is held to
 * the records of its root folder (`dataset` is then that folder), as its gate
 * on the API requests holds it: let through whatever it took, a folder larger
 * than what the target has left would go on until the target answered
 * STORAGE_LIMIT_EXCEEDED, as a whole load into a Developer Edition did before
 * this gate, its children refused under parents that went in.
 */
function loadStorageRefusal(input: {
  dataset: FrozenDataset;
  storage: DataStorage | { unread: string };
  /** What of the dataset the load sends ({@link LoadSent}); every record when absent. */
  sent?: LoadSent;
  purged?: LoadRequestsInput['purged'];
  /** What the target's automation that still runs creates under the records. */
  automationBytes?: number;
  target: string;
  /** Said of a replay of a checkpoint, whose way out is fewer objects: it has no pilot. */
  replay?: boolean;
  /** Said of a pilot, whose `dataset` is its root folder: its way out is no pilot. */
  pilot?: boolean;
}): { message: string; storage: FrozenLoadStorage } | undefined {
  if ('unread' in input.storage) return undefined;
  const automationBytes = Math.max(0, input.automationBytes ?? 0);
  const bytes = loadRecordsBytes(input.dataset, input.sent) + automationBytes;
  const freedBytes = (input.purged ?? [])
    .filter((step) => step.deletes)
    .reduce((sum, step) => sum + countedStorageBytes(step.objectApiName, { rows: step.rows }), 0);
  const MB = 1024 * 1024;
  const { remainingMB, maxMB, uncountedWrites } = input.storage;
  if (bytes <= storageRoomMB(input.storage) * MB + freedBytes) return undefined;
  // The half MB of the rounding is said when it alone refuses, as the other gates say it.
  const unroundedMB = Math.max(0, remainingMB - (uncountedWrites?.mb ?? 0));
  const counted = {
    ...(uncountedWrites ? { uncountedWrites } : {}),
    ...(bytes <= unroundedMB * MB + freedBytes ? { roundingMB: STORAGE_ROUNDING_MARGIN_MB } : {}),
  };
  const storage: FrozenLoadStorage = {
    estimateMB: bytes / MB,
    ...(automationBytes > 0 ? { automationMB: automationBytes / MB } : {}),
    remainingMB,
    maxMB,
    ...(freedBytes > 0 ? { freedMB: freedBytes / MB } : {}),
    ...counted,
    ...(input.pilot === true ? { pilot: true as const } : {}),
  };
  // What was taken off what the target says it has left, in brackets after it.
  const takenOff = storageCountedWords(counted, input.target);
  const freed =
    storage.freedMB !== undefined
      ? `, and what the reload deletes first frees about ${megabytesWords(storage.freedMB)} MB`
      : '';
  // As a clone's and a seed's refusal say it: the part their records do not take themselves.
  const automation =
    storage.automationMB !== undefined
      ? `, about ${megabytesWords(storage.automationMB)} MB of it for what the target's ` +
        'automation creates under them'
      : '';
  if (input.replay === true) {
    return {
      storage,
      message:
        `The replay was refused before it wrote anything: the checkpoint's records take about ` +
        `${megabytesWords(storage.estimateMB)} MB of data storage${automation}, and ` +
        `${input.target} has ${remainingMB} MB left of ${maxMB} MB${takenOff}${freed}. To replay ` +
        `part of it, ${COMMAND_LINE_REPLAY_WORDS.fewerObjects}; or free data storage in ` +
        `${input.target}. ` +
        'Nothing was written.',
    };
  }
  // A pilot purges nothing: what it takes is its root folder's, against what is left.
  if (input.pilot === true) {
    return {
      storage,
      message:
        'The pilot was refused before it wrote anything: the records of its root folder take ' +
        `about ${megabytesWords(storage.estimateMB)} MB of data storage${automation}, and ` +
        `${input.target} has ${remainingMB} MB left of ${maxMB} MB${takenOff}. Extract a smaller ` +
        'dataset, with a lower budget in the configuration, a new selection and a new ' +
        `extraction; or free data storage in ${input.target}. Nothing was written.`,
    };
  }
  return {
    storage,
    message:
      `The load was refused before it wrote anything: the dataset's records take about ` +
      `${megabytesWords(storage.estimateMB)} MB of data storage${automation}, and ` +
      `${input.target} has ${remainingMB} MB left of ${maxMB} MB${takenOff}${freed}. Load a pilot ` +
      'first, one root folder of it; or extract a smaller dataset, with a lower budget in the ' +
      'configuration, a new selection and a new extraction; or free data storage in ' +
      `${input.target}. Nothing was written.`,
  };
}

/**
 * What of a dataset a load sends, as far as the target's list of its objects
 * and the dataset tell before anything else is read: the objects the target
 * has and takes inserts of, and of their records every one but those the
 * platform writes as it takes others (`writtenByThePlatformOf`).
 */
interface LoadSent {
  takes(objectApiName: string): boolean;
  byThePlatform: ReadonlySet<string>;
}

/** The objects an org lists (`/sobjects`), each with whether it takes inserts. */
const listedObjectsSchema = z
  .object({
    sobjects: z.array(
      z.object({ name: z.string().min(1), createable: z.boolean().optional() }).loose(),
    ),
  })
  .loose();

/**
 * The data storage a dataset's records take, by the documented sizes: of
 * the records the load sends, when `sent` says which. Counted whole, a load
 * whose 3 450 account-contact relations the target had no object for was
 * said to take 17.8 MB for the 5 643 records it would send.
 */
function loadRecordsBytes(dataset: FrozenDataset, sent?: LoadSent): number {
  return dataset.objects.reduce((sum, object) => {
    if (sent !== undefined && !sent.takes(object.objectApiName)) return sum;
    const rows =
      sent === undefined
        ? object.records.length
        : object.records.filter((record) => !sent.byThePlatform.has(record.referenceId)).length;
    return sum + countedStorageBytes(object.objectApiName, { rows });
  }, 0);
}

/**
 * What the target's automation that still runs, the mute's plan holding,
 * creates under the records a load inserts and updates: one record of each
 * object its flows create, under each record, every write it makes of an
 * object counted (`automationRoomOf`), as a clone's gate and a seed's count
 * it. Nothing when the automation could not be read: its refusal is said
 * apart. A load's dry run said 17.8 MB, its records alone, beside a flow
 * that opens a task under each contact it inserts.
 *
 * @param writes - The writes the load makes of each object.
 */
function loadAutomationBytes(
  read: ForgeTargetAutomation | { unread: string },
  plan: Pick<MutePlan, 'assign'> | undefined,
  dataset: FrozenDataset,
  writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean,
): number {
  if (!('objects' in read)) return 0;
  const room = automationRoomOf(stillRunningOf(read, plan, writes), writes);
  const rows = new Map(
    dataset.objects.map((object) => [object.objectApiName, object.records.length]),
  );
  return roomBytesOf(room, (objectApiName) => rows.get(objectApiName) ?? 0);
}

/**
 * A refusal a load's preview found beside the required fields its
 * configuration leaves empty: its code and its words, the org, and what its
 * gate found, as the load's own refusal for it names them (`errorDetailOf`).
 */
interface RefusedBeside {
  code: string;
  message: string;
  orgId: string;
  automation?: FrozenLoadAutomationInfo;
  emails?: FrozenLoadEmailsInfo;
  storage?: FrozenLoadStorage;
  apiRequests?: FrozenLoadApiRequests;
  params?: CheckpointReplayRefusal['params'];
}

/** What a load's gate measured of the data storage, as its refusal names it: the figures, without the refusal. */
function storageFiguresOf(storage: FrozenLoadStorageInfo): FrozenLoadStorage {
  return {
    estimateMB: storage.estimateMB,
    ...(storage.automationMB !== undefined ? { automationMB: storage.automationMB } : {}),
    remainingMB: storage.remainingMB,
    maxMB: storage.maxMB,
    ...(storage.freedMB !== undefined ? { freedMB: storage.freedMB } : {}),
    ...(storage.uncountedWrites ? { uncountedWrites: storage.uncountedWrites } : {}),
    ...(storage.roundingMB !== undefined ? { roundingMB: storage.roundingMB } : {}),
    ...(storage.pilot === true ? { pilot: true as const } : {}),
  };
}

/**
 * What a load writes of its dataset, as its gates on the emails and the API
 * requests count it: a pilot's root folder alone (`pilotScopeOf`), the whole
 * dataset otherwise — or when the folder cannot be told, the pilot itself then
 * refused for it before its first write.
 */
function writtenOf(
  dataset: FrozenDataset,
  config: Pick<FrozenProjectConfig, 'rootObject'>,
  pilot: boolean | undefined,
): FrozenDataset {
  if (pilot !== true) return dataset;
  try {
    return pilotScopeOf(dataset, config.rootObject);
  } catch {
    return dataset;
  }
}

/** A response's part that says a replay, when there is one to say. */
function replayPart(info: FrozenReplayInfo | undefined): { replay?: FrozenReplayInfo } {
  return info ? { replay: info } : {};
}

/**
 * The records a replay's load found in the target and linked rather than
 * created, but for the standard price book, which a replay never makes: by
 * the keys its links name, or a catalogue's natural key. What the platform
 * wrote itself with a record the load inserted is no record of the
 * checkpoint linked.
 */
function linkedOfReport(
  report: Pick<FrozenLoadReport, 'perObject'>,
  dataset: Pick<FrozenDataset, 'standardPricebook'>,
): number {
  let linked = 0;
  for (const object of report.perObject) {
    const own = object.reused - (object.writtenByThePlatform ?? 0);
    const book =
      dataset.standardPricebook !== undefined && object.objectApiName === 'Pricebook2' && own > 0
        ? 1
        : 0;
    linked += own - book;
  }
  return linked;
}

/** The checkpoint a load scoped before its gate on the API requests, to be taken after it. */
interface ScopedLoadCheckpoint {
  checkpoints: BeforeRunCheckpoints;
  ask: BeforeRunAsk;
  own: BeforeRunOwn;
  estimate: RunCheckpointEstimate;
}

/**
 * What a load's gate on the API requests says of them: the check, and the
 * refusal a load meets past what the target has left.
 */
function loadApiRequestsOf(check: ApiBudgetCheck, target: string): FrozenLoadApiRequests {
  // The rows a lock refuses go again past what it counted (`BulkDataWriter.locksAgain`):
  // said, with their bound, as a sync's refusal says them.
  const refusal = apiBudgetRefusal(check, target, LOCK_RESENDS_NOT_COUNTED);
  return {
    verdict: check.verdict,
    estimate: check.estimate,
    ...(check.verdict === 'unread'
      ? { unread: check.unread }
      : { remaining: check.remaining, max: check.max }),
    ...(check.parts ? { parts: { ...check.parts } } : {}),
    ...(refusal !== undefined ? { refused: { code: API_BUDGET_EXCEEDED, message: refusal } } : {}),
  };
}

/**
 * What each step of a load's removal writes: what it deletes — the platform's
 * copies of the load's lines on an object it never wrote among them —, what it
 * sets back to Draft first, and what its sweep deletes beside them.
 *
 * @param load - The load removed, when it is one (`RecordedLoad`): one that
 *   kept the user it wrote as has its removal take the duplicate record sets
 *   the target's rules made of its records (`removalSpanOf` hands the removal
 *   that user), and what fires as they go is read with the rest. Read without
 *   them, a trigger on the sets was neither named nor muted. A reload's purge
 *   takes no set.
 */
function removalStepsOfLoad(
  plan: readonly ForgeRunObjectRecords[],
  swept: readonly string[],
  load?: Pick<RecordedLoad, 'runUserId'>,
): ForgeRemovalSteps {
  const removed = [...new Set(plan.map((object) => object.objectApiName))];
  const userKept = Boolean(load?.runUserId);
  return removalStepsWithSweep(
    {
      setToDraft: setBackToDraftOf(removed),
      delete: objectsRemovedOf(removed, [], { userKept }),
    },
    swept,
  );
}

/**
 * Whether a sweep took all it was asked to and left nothing it found: no
 * record refused, kept as changed since, or still waiting, and nothing made
 * late, tied to nothing, or of an object a reload deactivates kept. A reload
 * keeps the load it swept recorded otherwise, for the next sweep of it.
 */
function sweepTookAll(result: ForgeSweepResult): boolean {
  const { status, left = [], leftInPlace = [] } = result;
  return status === 'success' && left.length + leftInPlace.length === 0;
}

/** What a reload asked of the sweep of each load it replaces. */
interface ReloadSweepAsked {
  includeChanged: boolean;
  sweepLate: boolean;
  sweepUntied: boolean;
}

/**
 * Whether a load's gate on the emails found anything to say: something that
 * still runs sends one, or could not be read. Nothing is said otherwise, as a
 * seed says nothing of a run that sends none.
 */
function saysSomething(info: FrozenLoadEmailsInfo): boolean {
  return info.verdict !== 'nothingSends' || info.counted.length > 0 || info.uncounted !== undefined;
}

/** The sweep of a load swept with a reload or a removal, and how that run judges what it did. */
interface SweepOfALoad {
  loadedAt: string;
  sweep: RemovalSweep;
  /** The org it sweeps, asked the names of the users its result reads as its automation. */
  org: ReturnType<typeof removalOrg>;
  judged?: (result: ForgeSweepResult) => ForgeSweepResult;
}

/**
 * A reload's sweep as the reload judges it. What it kept as changed since the
 * load it swept, not asked to include it, it was not asked to take, as what
 * came late is not: said kept, the load kept recorded for the next sweep —
 * which `includeChanged` lets take it — and no failure of the sweep. Counted
 * among what the sweep left, a task a user had edited since the load ended
 * that reload partial, then every reload after it, exit 3, with no reload
 * able to take it. Anything else left — refused, still waiting, a class
 * asked for and kept, a sweep that would not run — stands as it was.
 */
function reloadSweepJudged(result: ForgeSweepResult, asked: ReloadSweepAsked): ForgeSweepResult {
  if (asked.includeChanged || result.refusal !== undefined) return result;
  if (result.status !== 'partial' && result.status !== 'failure') return result;
  const onlyChanged = result.objects.every(
    (object) =>
      object.refused === 0 &&
      object.deleted + object.alreadyGone + object.keptChanged === object.found,
  );
  const classAskedAndLeft = (result.left ?? []).some(
    (left) =>
      (left.class === 'late' && asked.sweepLate) || (left.class === 'untied' && asked.sweepUntied),
  );
  const keptChanged = result.objects.some((object) => object.keptChanged > 0);
  return onlyChanged && !classAskedAndLeft && keptChanged
    ? { ...result, status: 'success' }
    : result;
}

/** ConfigStore category for all frozen-dataset data. */
const FROZEN_CATEGORY = 'frozen';

/** ConfigStore key of the per-project configuration. */
const CONFIG_KEY = 'frozen:config';

/** ConfigStore key of the last load run pointers, whichever org it went to (status). */
const LAST_RUN_KEY = 'frozen:lastRun';

/**
 * ConfigStore key of the last load run pointers of each target org, by its
 * registered id (verify). Kept for the last load alone, a load into another
 * org replaced the pointers of the first: its verification read the other
 * org's contract, and was refused.
 */
const LAST_RUNS_KEY = 'frozen:lastRuns';

/**
 * ConfigStore key of the last verification verdict, whichever org it was of,
 * as it was kept before each org kept its own: read to be moved to the org it
 * was of, then dropped.
 */
const LAST_VERIFY_KEY = 'frozen:lastVerify';

/**
 * ConfigStore key of the last verification verdict of each target org, by its
 * registered id. Kept as one verdict, a verification of one org replaced the
 * other's, and the page showed it beside whichever org was selected.
 */
const LAST_VERIFIES_KEY = 'frozen:lastVerifies';

/** Token file name inside the sas ({{TOKEN}} values for SOQL templates). */
const TOKENS_FILE_NAME = 'tokens.json';

/** Default rules file name when the config does not point at one. */
const DEFAULT_RULES_FILE_NAME = 'rules.json';

/**
 * No rules file where the extraction reads it. Its own code, and the path
 * beside the message, so the panel says it in the interface language and
 * points at the button that writes one: refused in raw English, a first
 * extraction stopped there with nothing on the page saying what to write.
 */
class RulesFileMissingError extends Error {
  constructor(
    readonly rulesPath: string,
    message: string,
  ) {
    super(message);
    this.name = 'RulesFileMissingError';
  }
}

/** Opens a file in an editor of the window. */
type OpenInEditor = (filePath: string) => Promise<void>;

/** The window's own editor, the VS Code API fetched on first use as the other adapters do. */
const openInVsCodeEditor: OpenInEditor = async (filePath) => {
  const vscode = await import('vscode');
  await vscode.window.showTextDocument(vscode.Uri.file(filePath), { preview: false });
};

/** Default dataset semver when the config does not declare one. */
const DEFAULT_DATASET_VERSION = '0.1.0';

/** Selection / extraction timeouts (long, but bounded — probes + full pull). */
const SELECT_TIMEOUT_MS = 10 * 60_000;
const EXTRACT_TIMEOUT_MS = 15 * 60_000;

/** The code an extraction out of its time is answered with: run again, it reads the same roots. */
const EXTRACT_TIMEOUT = 'EXTRACT_TIMEOUT';

/**
 * How long the describes of a graph kept in the sas are held once reused:
 * past the longest step, so an extraction finds them to its end. The next
 * step asks the org again whether its schema changed.
 */
const KEPT_DESCRIBE_TTL_MS = 30 * 60_000;

/** The graph a step reads, where it came from, and — discovered — how to keep it for the next step. */
interface StepGraph {
  /** The graph as discovery answered it, before the configuration's exclusions. */
  graph: ForgeGraph;
  origin: FrozenDiscoveryOrigin;
  /**
   * Keep the graph in the sas with the describes of its objects and of the
   * objects named, those the step read beside them. Absent for a graph
   * reused: it is kept already.
   */
  keep?: (described: Iterable<string>) => Promise<void>;
}

/** How long the read of what the target's flows create may take, for a sweep: as Forge's. */
const SWEEP_AUTOMATION_TIMEOUT_MS = 60_000;

/** How long listing what a sweep would take may take: the automation read, then one read per object. */
const SWEEP_LIST_TIMEOUT_MS = 120_000;

/** A verification's verdict as it is kept, its org by the key it is kept under. */
type FrozenLastVerify = Omit<FrozenLastVerifyInfo, 'orgId'>;

/** Pointers persisted after a load so verify/status can chain onto it. */
interface FrozenLastRun {
  contractPath: string;
  datasetDir: string;
  manifestPath: string;
  targetOrgId: string;
  status: string;
  at: string;
  /** The dataset's digest once loaded: what tells one extracted again into its folder since. */
  datasetDigest?: string;
}

/**
 * Post progress at most once per `delayMs`, save the line that ends a step —
 * an object written, a pass done, a check failed — which goes at once, after
 * the one held back, as Forge lets its terminal events through. The throttle
 * keeps only the last event it holds: an object's closing line went whenever
 * the next came within the interval, and the Load tab never listed it.
 */
function throttleProgress(
  post: (event: FrozenLoadProgressEvent) => void,
  delayMs: number,
): ((event: FrozenLoadProgressEvent) => void) & { flush: () => void } {
  const throttled = throttle(post, delayMs);
  const send = (event: FrozenLoadProgressEvent): void => {
    if (event.status === 'started') {
      throttled(event);
      return;
    }
    throttled.flush();
    post(event);
  };
  return Object.assign(send, { flush: throttled.flush });
}

/**
 * Whether a path exists. Asked before every optional read of the sas, and
 * asked without holding the extension host while the disk answers.
 */
async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Map a selection result to its REDACTED bridge summary: source record IDs
 * stay in the sas — a real↔anonymized correspondence table never crosses
 * the bridge.
 */
function toSelectionSummary(
  result: CoverageSelectionResult,
  selectionPath: string,
  graph: FrozenGraphCoverage | undefined,
): FrozenSelectionSummary {
  return {
    combinations: result.roots.map((root) => ({
      combinationKey: root.combinationKey,
      axisValues: root.axisValues,
      edgeCase: root.edgeCase,
    })),
    uncovered: result.uncovered,
    volumetry: result.volumetry,
    selectedAt: result.selectedAt,
    selectionPath,
    ...(graph ? { graph } : {}),
    ...(result.stopped ? { stopped: result.stopped } : {}),
  };
}

/** The graph with the objects the configuration leaves out marked so. */
function withoutExcluded(graph: ForgeGraph, excluded: readonly string[] | undefined): ForgeGraph {
  if (!excluded || excluded.length === 0) return graph;
  const out = new Set(excluded);
  return {
    ...graph,
    nodes: graph.nodes.map((n) => (out.has(n.objectApiName) ? { ...n, included: false } : n)),
  };
}

/** How far a discovery reached, at the cap it ran with. */
function graphCoverage(graph: ForgeGraph, maxNodes: number): FrozenGraphCoverage {
  // The objects that take a place under the cap: an empty table takes none,
  // and counted, it read as the cap raised.
  return {
    objects: graph.nodes.filter(holdsAPlace).length,
    truncated: graph.truncated === true,
    maxNodes,
    ...(graph.examined !== undefined ? { examined: graph.examined } : {}),
  };
}

/**
 * Map an engine load report to its bridge DTO (alignedRecords dropped).
 * Exported so it can be tested.
 */
export function toLoadReportInfo(report: FrozenLoadReport): FrozenLoadReportInfo {
  return {
    status: report.status,
    orgId: report.orgId,
    mode: report.mode,
    startedAt: report.startedAt,
    durationMs: report.durationMs,
    alignment: {
      excludedObjects: report.alignment.excludedObjects,
      removals: report.alignment.removals,
      adjustments: report.alignment.adjustments,
      recordTypeIssues: report.alignment.recordTypeIssues,
    },
    placeholders: report.placeholders,
    requiredDefaults: report.requiredDefaults,
    perObject: report.perObject,
    ...(report.sentAgainForALock ? { sentAgainForALock: report.sentAgainForALock } : {}),
    ...(report.mayHaveBeenWritten ? { mayHaveBeenWritten: report.mayHaveBeenWritten } : {}),
    ...(report.valuesSetSince ? { valuesSetSince: report.valuesSetSince } : {}),
    pass2: report.pass2,
    personContact: report.personContact,
    statuses: report.statuses,
    purge: report.purge,
    ...(report.leftToThePlatform ? { leftToThePlatform: report.leftToThePlatform } : {}),
    ...(report.untypedFeedItems ? { untypedFeedItems: report.untypedFeedItems } : {}),
    ...(report.heldForExcludedParents
      ? { heldForExcludedParents: report.heldForExcludedParents }
      : {}),
    ...(report.quotesLeftUnsynced ? { quotesLeftUnsynced: report.quotesLeftUnsynced } : {}),
    ...(report.keysLeftEmpty ? { keysLeftEmpty: report.keysLeftEmpty } : {}),
    ...(report.keysShared ? { keysShared: report.keysShared } : {}),
    ...(report.pricesStoodFor ? { pricesStoodFor: report.pricesStoodFor } : {}),
    ...(report.recordTypesGiven ? { recordTypesGiven: report.recordTypesGiven } : {}),
    ...(report.runUserId ? { runUserId: report.runUserId } : {}),
    mappingPath: report.mappingPath,
    contractPath: report.contractPath,
  };
}

/**
 * How a load ended, for the audit trail: a load that lists no failure
 * succeeded; one that lists some put part of its records in the target —
 * inserted, or reused on a reload — or none of them.
 */
function frozenOutcome(report: FrozenLoadReport): AuditOutcome {
  if (report.status === 'completed') return 'success';
  const landed = report.perObject.reduce((sum, o) => sum + o.inserted + o.reused, 0);
  return landed > 0 ? 'partial' : 'failure';
}

/**
 * How a load the cancel stopped ended, for the audit trail: never a success,
 * since it did not write the whole dataset. Stopped when the cancel came
 * before it wrote anything and the org had refused nothing — no record
 * created, none purged — as a run stopped before its first write is recorded;
 * read as partial, a load that wrote nothing said it had put part of the
 * dataset in the target. Cancelled otherwise, its counts saying what it wrote
 * and what the org refused by then: recorded as partial, or failed when the
 * org had refused all it was sent, it read as a load the org cut short.
 */
function cancelledFrozenOutcome(written: LoadWritten): AuditOutcome {
  const refused =
    written.perObject.reduce((sum, o) => sum + o.failed.length, 0) + written.purge.failures.length;
  return !wroteOrMayHave(written) && refused === 0 ? 'stopped' : 'cancelled';
}

/**
 * The mark of a load of this handler as a checkpoint taken before it names
 * its own: the id of its request, under Frozen Dataset's name, so that no
 * request id of another page's run can ever pass for it.
 */
function frozenMarkOf(requestId: string): string {
  return `frozen:${requestId}`;
}

/** The writes a load makes of the objects of its dataset: it inserts them, then updates what it inserted. */
const LOAD_WRITES = (_objectApiName: string, write: string): boolean =>
  write === 'insert' || write === 'update';

/**
 * A load stopped for the checkpoint it was asked to take first, before its
 * lease and its first write: refused at its scope or at its take, the take
 * failed (`CHECKPOINT_REFUSED`), or the load's Cancel came while it read
 * (`LOAD_CANCELLED`). Nothing was written.
 */
class CheckpointFirstStop extends Error {
  constructor(
    readonly code: typeof CHECKPOINT_REFUSED | 'LOAD_CANCELLED',
    message: string,
  ) {
    super(message);
    this.name = 'CheckpointFirstStop';
  }
}

/**
 * What a load did per object, for the audit trail: records inserted and the
 * placeholders created for them, records a reload deactivated or purged, and
 * the ones the org refused — duplicates it skipped among them, since the org
 * would not take them. Of an object a cancel stopped while it was written, or
 * the load failed at, the records kept from the target, which were neither.
 * Of the records inserted, those the org took only once written again without
 * the fields it refused them on, which lack a value the dataset holds.
 */
/**
 * Per object, the dataset records the load gave a real id in the target, read
 * back from the mapping store it persists — reused and inserted alike. The
 * store holds this run's mapping only: the loader replaces it whole. Counted,
 * never copied: the ids stay in the sas.
 *
 * @returns `undefined` when the mapping cannot be read back; the lineage then
 *   counts what the load wrote.
 */
async function frozenCarried(
  dataset: FrozenDataset,
  mappingStore: SasReferenceIdMappingStore,
): Promise<Record<string, number> | undefined> {
  try {
    const mapping = await mappingStore.load();
    return Object.fromEntries(
      dataset.objects.map((object) => [
        object.objectApiName,
        object.records.filter((record) => mapping.has(record.referenceId)).length,
      ]),
    );
  } catch {
    return undefined;
  }
}

// ── What a load sets up: the project's dataset, or a checkpoint replayed ──

/**
 * What a load sets up, and where what it wrote is kept: the Frozen project's
 * dataset and its sas, or a checkpoint replayed into another org
 * (`sandforge checkpoint replay`), which keeps what its loads wrote in the
 * folder of the checkpoint's replays (`ReplayStore`), reads no configuration
 * of the project and saves none. The load, its preview, its verification and
 * its removal are the same; only this changes.
 */
interface LoadSource {
  /** The configuration the load reads: the project's, or the one a replay is given for its load alone. */
  config: FrozenProjectConfig;
  /** The folder its mapping and counting contract are kept in, outside any repository. */
  sasDir(guard: SasPathGuard): string;
  /** The store of what its loads wrote into the org the request names. */
  mappingStore(guard: SasPathGuard): SasReferenceIdMappingStore;
  /**
   * What it loads, and what the audit trail calls it: the dataset with its
   * manifest and folder, or the checkpoint converted (`convertCheckpoint`).
   */
  read(guard: SasPathGuard): Promise<{
    dataset: FrozenDataset;
    manifest?: FrozenManifest;
    datasetDir?: string;
    label: string;
  }>;
  /** Set for a checkpoint replayed. */
  replay?: ReplayLoad;
}

/** A checkpoint replayed into the org a request names: see {@link LoadSource}. */
interface ReplayLoad extends ReplayStops {
  /** The folder of the checkpoint's replays, outside the checkpoint's own. */
  folder: ReplayFolder;
  /** The other org, as it answered once connected. */
  target: ReplayTargetIdentity;
  /** Where the counting contract of its loads into the other org is. */
  contractPath: string;
  /** The checkpoint, its folder and its annex: read for a load, its preview and its verification. */
  checkpoint?: {
    checkpoint: OrgCheckpoint;
    folder: CheckpointFolder;
    annex: CheckpointReplayAnnex | undefined;
  };
  choices?: CheckpointReplayChoices;
  /** The checkpoint converted and the other org as read for it, once read. */
  converted?: { conversion: ReplayConversion; target: ReplayTarget };
  /**
   * The other org is a sandbox marked Staging, let in (`LoadGuardInput.stagingReplay`):
   * a load confirmed by its name typed, or what writes nothing into it.
   */
  stagingReplay?: true;
}

/** The other org of a replay, as the guard knows it once connected, and as its conversion reads it. */
interface ReplayTargetIdentity extends ReplayGuardTarget {
  organizationId: string;
  /** The user the replay writes as. */
  runningUserId: string;
  tier: 'sandbox' | 'scratch' | 'developer';
}

/**
 * A replay refused before anything is written, and before the other org is
 * read when the refusal is the checkpoint's: its code, and what it names for
 * a page to word it in its own language.
 */
class ReplayRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly params: Readonly<Record<string, string | number>> = {},
  ) {
    super(message);
    this.name = 'ReplayRefused';
  }
}

/**
 * Where a replay finds its checkpoint and keeps what it wrote: see
 * {@link FrozenDatasetHandler.setReplayStores}.
 */
export interface FrozenReplayStores {
  /** The stores a checkpoint replayed is looked for in, in order: this machine's, then the files received. */
  checkpoints(): OrgCheckpointStore[];
  replays: ReplayStore;
}

/**
 * This machine's stores: `checkpoints/` and the files received beside it,
 * opened only where they are — a replay makes no store — and `replays/`.
 */
function machineReplayStores(): FrozenReplayStores {
  const root = defaultCheckpointStoreRoot();
  return {
    checkpoints: () =>
      [root, receivedStoreRootOf(root)].flatMap((dir) => {
        if (!existsSync(dir)) return [];
        const opened = openCheckpointStore({ root: dir });
        return 'store' in opened ? [opened.store] : [];
      }),
    replays: new ReplayStore({ root: defaultReplayStoreRoot() }),
  };
}

/**
 * The configuration of a replay's load: the one it is given, its links
 * (`--link Object=Field`) among the identity keys, and nothing of the
 * project's — a replay loads no pilot, so it has no root object.
 */
function replayConfigOf(
  given: FrozenReplayLoadConfig | undefined,
  choices: Pick<CheckpointReplayChoices, 'link'> | undefined,
): FrozenProjectConfig {
  const links = Object.fromEntries(
    (choices?.link ?? []).map((link) => [link.objectApiName, [...link.fields]]),
  );
  const identityKeys = { ...given?.identityKeys, ...links };
  return {
    rootObject: '',
    axes: [],
    edgeCases: [],
    ...given,
    ...(Object.keys(identityKeys).length > 0 ? { identityKeys } : {}),
  };
}

/**
 * What the entries of a removal and of a sweep say of the loads they take
 * back: their module, and the mark of the sas the loads wrote to, which
 * tells them from the loads of another sas (`otherSasRunsOf`): a replay's
 * folder, or the project's sas, unless told.
 */
interface RemovalAudit {
  module: 'frozen' | 'checkpoint';
  sasMark?: string;
}

/** The {@link RemovalAudit} of a source's loads. */
function removalAuditOf(source: Pick<LoadSource, 'replay'>): RemovalAudit {
  return source.replay
    ? { module: 'checkpoint', sasMark: sasMarkOf(source.replay.folder.dir) }
    : { module: 'frozen' };
}

/** What a load's entries in the audit trail are recorded as: a Frozen load, or a replay. */
function auditedAs(source: Pick<LoadSource, 'replay'>): {
  action: AuditAction;
  module: 'frozen' | 'checkpoint';
} {
  return source.replay
    ? { action: 'checkpoint_replay', module: 'checkpoint' }
    : { action: 'frozen_load', module: 'frozen' };
}

/**
 * Domain handler for the Frozen Reference Dataset module (`frozen:*`).
 *
 * Covers the whole lifecycle without any UI: project config, coverage-matrix
 * selection, extraction + pseudonymization + 4-point gate + frozen write,
 * replayable load (Production Guard + entry guards, pilot mode) and the
 * chained read-only post-load verification.
 *
 * Security invariants enforced at this boundary:
 *  - the sas/dataset paths go through SasPathGuard (refused inside the repo);
 *  - the pseudonymization salt comes from its keeper (`FrozenSalt`): the
 *    editor's secret storage, `SANDFORGE_FROZEN_SALT` where it is set, a file
 *    on the command line — its SHA-256 fingerprint is the only salt-derived
 *    value ever surfaced;
 *  - source record IDs never cross the bridge (selection summary redacted);
 *  - control violations name the fields, never a value.
 */
export class FrozenDatasetHandler implements DomainHandler {
  private registry?: BackgroundOperationRegistry;
  /** What the Monitor's Live Operations panel lists, with a Cancel for each run. */
  private liveTracker?: LiveOperationTracker;
  /**
   * Reads what the target's flows create, for the sweep of a load's removal:
   * the handler's own reader, as Forge reads it, unless another is set. It
   * was Forge's, handed over once Forge's composition had loaded: a sweep
   * asked before that, the Forge page never opened, said the automation was
   * not read.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames) => (await this.ownReader()).read(orgId, objectApiNames),
  };
  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;
  /** What keeps the pseudonymization salt between extractions: see {@link setSaltKeeper}. */
  private saltKeeper: FrozenSaltKeeper = commandLineSaltKeeper();
  /** Where the rules file `frozen:rules:create` writes is opened: see {@link setRulesEditor}. */
  private openInEditor: OpenInEditor = openInVsCodeEditor;
  /** The runs of the other modules on an org, for a sweep's untied refusal: see {@link setOtherModuleRuns}. */
  private otherModuleRuns: OtherModuleRuns = () => Promise.resolve([]);

  /** The mappings whose load is being removed, by file: one removal at a time each. */
  private readonly removing = new Set<string>();

  /**
   * The orgs a load's removal or its sweep writes to now, from its request
   * until it ends: a checkpoint of one is refused meanwhile.
   */
  private readonly writing = new WritingOrgs();

  /**
   * The loads under way, by the id of their request, each with the org it
   * writes to, from its request until it ends: a checkpoint of that org is
   * refused meanwhile — but the one a load takes of what it writes before
   * its first write, which names the load's own mark.
   */
  private readonly loading = new Map<string, string>();

  /**
   * What a load asked to take a checkpoint of what it writes before its first
   * write takes it through (`Checkpoint first`). Without it, such a load is
   * refused before its first write.
   */
  private beforeRunCheckpoints?: BeforeRunCheckpoints;

  /**
   * Describe caches shared by every discovery this handler builds.
   *
   * GraphDiscoveryService.discover is schema-scoped, not record-scoped — the
   * record id is consumed only by the key-prefix lookup in resolveRootObject —
   * so every candidate root probed by CoverageMatrixSelector replayed a
   * byte-identical describe sequence against the org. Without memoization that
   * is one uncached BFS per candidate, on an org where a single forge run was
   * already measured at 600+ describe round trips.
   *
   * Same keys and options as composition/forgeComposition.ts, which fronts the
   * identical two adapters and has carried this cache since v1.8.
   */
  private readonly describeCache = new SchemaCache<ObjectDescribe>({
    defaultTtl: 5 * 60_000,
    // As many as a discovery describes — four per place under its cap, the
    // cap at most five hundred — so the extraction of every candidate finds
    // the describes the discovery made. Held to fifty, a discovery of a large
    // org pushed out its own first describes before the extraction asked.
    maxSize: 2_000,
    maxSizeBytes: 200 * 1024 * 1024,
    // Gone once their five minutes are up, read or not: kept until read, the
    // describes of a large org's discovery stayed for the life of the window.
    releaseExpired: true,
  });

  private readonly describeGlobalCache = new SchemaCache<
    Array<{ name: string; keyPrefix: string | null }>
  >({
    defaultTtl: 5 * 60_000,
    maxSize: 16,
    maxSizeBytes: 50 * 1024 * 1024,
  });

  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {}

  /**
   * Drop the describes held for an org that is no longer the org it was: a
   * refreshed sandbox takes production's schema as of the refresh.
   *
   * @param orgId - The registered org.
   */
  forgetOrg(orgId: string): void {
    this.describeCache.invalidateByPrefix(`${orgId}::`);
    this.describeGlobalCache.invalidate(orgId);
  }

  /**
   * Inject the shared registry so dataset loads are cancellable.
   * Called from ExtensionHandlers, same as SeedOpsHandler.
   */
  setRegistry(registry: BackgroundOperationRegistry): void {
    this.registry = registry;
  }

  /** Where `frozen:rules:create` opens the file it writes, in place of the window's editor. */
  setRulesEditor(open: OpenInEditor): void {
    this.openInEditor = open;
  }

  /** Inject the tracker the Monitor's Live Operations panel lists. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /** Inject what a load takes a checkpoint of what it writes before its first write through. */
  setBeforeRunCheckpoints(checkpoints: BeforeRunCheckpoints): void {
    this.beforeRunCheckpoints = checkpoints;
  }

  /**
   * Another reader of the target's automation than the handler's own: the
   * objects the target's flows create as a load's records are written, which
   * the sweep of a load's removal looks at.
   */
  setTargetAutomation(reader: Pick<TargetAutomationReader, 'read'>): void {
    this.targetAutomation = reader;
  }

  /** How a removal of a load reads its target: records a reset gave back, as they were (`asGivenBack`). */
  private removalReads: <T extends RemovalOrg>(org: T) => T = (org) => org;

  /**
   * The target of a load's removal: read so, by the dates other runs' removals
   * moved, those it moves kept. A removal and its sweeps give one `dates`: what
   * their reads may cost is counted once.
   */
  private removalReadsIn<T extends RemovalOrg>(dates: MovedDates, org: T): T {
    return this.removalReads(dates.watching(org));
  }

  /** Inject another way for a load's removal to read its target than as the org says. */
  setRemovalReads(reads: <T extends RemovalOrg>(org: T) => T): void {
    this.removalReads = reads;
  }

  /** Where and how a load that mutes keeps its lease, in place of the home directory's. */
  setMuteLeases(options: MuteLeaseOptions): void {
    this.muteLeases = options;
  }

  /** Where and how the mute leases are kept, when not the home directory's. */
  private muteLeases: MuteLeaseOptions = {};

  /**
   * Whether whoever reads a load's refusals can ask it to mute: not when an
   * environment relays the command's lines, which mutes nothing. Told so, a
   * refusal for what runs, or for its emails, names no `--mute-automation`.
   */
  setMuteOffered(offered: boolean): void {
    this.muteOffered = offered;
  }

  /** See {@link setMuteOffered}. */
  private muteOffered = true;

  /**
   * What a removal is asked before its first delete, in place of the panel's
   * confirmation, which listed what it fires before the org's name was typed:
   * see {@link FrozenRemovalAsker}. None in the panel.
   */
  setRemovalAsker(asker: FrozenRemovalAsker): void {
    this.removalAsker = asker;
  }

  /** See {@link setRemovalAsker}. */
  private removalAsker: FrozenRemovalAsker | undefined;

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
   * Where the pseudonymization salt is kept: VS Code's secret storage in the
   * editor (`secretStorageSaltKeeper`), the environment or a file on the
   * command line. Until set, `SANDFORGE_FROZEN_SALT` alone.
   */
  setSaltKeeper(keeper: FrozenSaltKeeper): void {
    this.saltKeeper = keeper;
  }

  /**
   * Whether a load of this window, a load's removal or its sweep writes to
   * the registered org now: a checkpoint of it would hold its records half
   * written. `except` is the mark of a load a checkpoint is taken before: its
   * own does not count, and only its own.
   */
  isWritingTo(orgId: string, except?: string): boolean {
    if (this.writing.has(orgId)) return true;
    for (const [requestId, writesTo] of this.loading) {
      if (writesTo === orgId && (except === undefined || except !== frozenMarkOf(requestId))) {
        return true;
      }
    }
    return false;
  }

  /**
   * Run a load with the org its request names held as written to, under the
   * id of its request, until it settles, however it ends. A request that
   * names no org holds none.
   */
  private async loadingDuring(msg: InboundRequest, run: () => Promise<void>): Promise<void> {
    const orgId = payloadText(msg, 'targetOrgId');
    if (orgId === undefined) return run();
    this.loading.set(msg.id, orgId);
    try {
      await run();
    } finally {
      this.loading.delete(msg.id);
    }
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!FROZEN_TYPES.has(msg.type)) return false;

    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);

    switch (msg.type) {
      case 'frozen:config:get':
        this.handleConfigGet(msg);
        return true;
      case 'frozen:config:save':
        this.handleConfigSave(msg);
        return true;
      case 'frozen:config:export':
        this.handleConfigExport(msg);
        return true;
      case 'frozen:config:import':
        this.handleConfigImport(msg);
        return true;
      case 'frozen:asCode':
        await this.handleAsCode(msg);
        return true;
      case 'frozen:select':
        await this.handleSelect(msg);
        return true;
      case 'frozen:extract':
        await this.handleExtract(msg);
        return true;
      case 'frozen:load':
        await this.loadingDuring(msg, () => this.handleLoad(msg));
        return true;
      case 'frozen:load:preview':
        await this.handlePreview(msg);
        return true;
      case 'frozen:verify':
        await this.handleVerify(msg);
        return true;
      case 'frozen:remove':
        await this.writing.during(payloadText(msg, 'targetOrgId'), () => this.handleRemove(msg));
        return true;
      case 'frozen:remove:sweep':
        await this.writing.during(payloadText(msg, 'targetOrgId'), () =>
          this.handleRemoveSweep(msg),
        );
        return true;
      case 'frozen:remove:accept-call':
        await this.handleAcceptCall(msg);
        return true;
      case 'frozen:remove:automation':
        await this.handleRemoveAutomation(msg);
        return true;
      case 'frozen:remove:preview':
        await this.handleRemovePreview(msg);
        return true;
      case 'frozen:status':
        await this.handleStatus(msg);
        return true;
      case 'frozen:rules:clear':
        await this.handleRulesClear(msg);
        return true;
      case 'frozen:rules:create':
        await this.handleRulesCreate(msg);
        return true;
      case 'frozen:rules:draft':
        await this.handleRulesDraft(msg);
        return true;
      case 'frozen:rules:approve':
        await this.handleRulesApprove(msg);
        return true;
      default:
        return false;
    }
  }

  // ── Config ─────────────────────────────────────────────────────────────

  private loadConfig(): FrozenProjectConfig | null {
    return this.deps.configStore.get<FrozenProjectConfig>(CONFIG_KEY) ?? null;
  }

  private handleConfigGet(msg: InboundRequest): void {
    const config = this.loadConfig();
    const response = buildResponse(this.deps, msg, 'frozen:config:get:response', {
      config,
      sasDir: this.resolveSasDir(config),
      datasetDir: this.resolveDatasetDir(config),
    });
    this.deps.broker.postToWebview(response);
  }

  private handleConfigSave(msg: InboundRequest): void {
    const parsed = validatePayload(
      frozenConfigSavePayloadSchema,
      msg,
      'frozen:config:save:error',
      this.deps,
    );
    if (!parsed) return;
    this.deps.configStore.set(CONFIG_KEY, parsed.config, FROZEN_CATEGORY);
    const response = buildResponse(this.deps, msg, 'frozen:config:save:response', {
      success: true,
    });
    this.deps.broker.postToWebview(response);
  }

  /** The folders of the workspace, in the editor's order: what a rules file is named from. */
  private workspaceFolders(): string[] {
    return this.deps.services?.getWorkspaceFolders?.() ?? [];
  }

  /** The saved configuration as a file of the project, for the page to save (`configFile.ts`). */
  private handleConfigExport(msg: InboundRequest): void {
    const config = this.loadConfig();
    const answer =
      config === null
        ? { missing: 'config' as const }
        : frozenConfigFileOf(config, this.workspaceFolders());
    this.deps.broker.postToWebview(
      buildResponse(this.deps, msg, 'frozen:config:export:response', answer),
    );
  }

  /** A configuration's file saved in place of the configuration: the file wins (`configFile.ts`). */
  private handleConfigImport(msg: InboundRequest): void {
    const parsed = validatePayload(
      frozenConfigImportPayloadSchema,
      msg,
      'frozen:config:import:error',
      this.deps,
    );
    if (!parsed) return;
    const read = frozenConfigFromFile(parsed.config, this.loadConfig(), this.workspaceFolders());
    if ('refusals' in read) {
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:config:import:response', {
          saved: false,
          refusals: read.refusals,
        }),
      );
      return;
    }
    this.deps.configStore.set(CONFIG_KEY, read.config, FROZEN_CATEGORY);
    this.deps.broker.postToWebview(
      buildResponse(this.deps, msg, 'frozen:config:import:response', {
        saved: true,
        kept: read.kept,
        ...(read.rulesFilePath !== undefined ? { rulesFilePath: read.rulesFilePath } : {}),
      }),
    );
  }

  /** The dataset of this machine as the line and the resource that load it again. */
  private async handleAsCode(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenAsCodePayloadSchema,
      msg,
      'frozen:asCode:error',
      this.deps,
    );
    if (!parsed) return;
    const config = this.loadConfig();
    try {
      // An org with no alias of its own is `<alias>` on the line, which the
      // page says how to give it: never the username the registry keeps.
      const targetOrg = parsed.targetOrgId
        ? this.deps.orgManager.getOrg(parsed.targetOrgId)
        : undefined;
      const target = targetOrg ? aliasWordOf(targetOrg) : undefined;
      const answer =
        config === null
          ? { missing: 'config' as const }
          : await frozenAsCodeOf(config, this.resolveDatasetDir(config), target || undefined);
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:asCode:response', answer),
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'frozen:asCode', 'frozen:asCode:error', msg, err, {
        code: 'DATASET_UNREADABLE',
      });
    }
  }

  // ── Paths (sas is OUTSIDE the repo by construction) ────────────────────

  /** Default sas root: `~/.sandforge-sas` (home — never the workspace repo). */
  private resolveSasDir(config: FrozenProjectConfig | null): string {
    return config?.sasDir ?? path.join(os.homedir(), '.sandforge-sas');
  }

  private resolveDatasetDir(config: FrozenProjectConfig | null): string {
    return config?.datasetDir ?? path.join(this.resolveSasDir(config), 'dataset');
  }

  /**
   * The pseudonymization rules file, absolute: where the configuration
   * points, else `rules.json` in the sas. The extraction reads it and the
   * panel's "clear these" writes it, so both name the same file.
   */
  private resolveRulesPath(config: FrozenProjectConfig | null): string {
    return path.resolve(
      config?.rulesFilePath ?? path.join(this.resolveSasDir(config), DEFAULT_RULES_FILE_NAME),
    );
  }

  /** The rules file where the extraction reads it, as `frozen:status` says it. */
  private async rulesFileInfo(config: FrozenProjectConfig | null): Promise<FrozenRulesFileInfo> {
    const rulesPath = this.resolveRulesPath(config);
    let text: string | null = null;
    try {
      text = (await pathExists(rulesPath)) ? await fs.readFile(rulesPath, 'utf8') : null;
    } catch (err: unknown) {
      return { path: rulesPath, found: true, invalid: extractErrorMessage(err) };
    }
    const state = rulesFileStateOf(text);
    // Its rules by object, for their review on the page: read from the file
    // alone, never from the org.
    const review =
      text !== null && 'ruleCount' in state && state.ruleCount > 0
        ? rulesReviewOf(parsePseudonymRules(JSON.parse(text)))
        : undefined;
    return { path: rulesPath, ...state, ...(review ? { review } : {}) };
  }

  // ── Engine wiring ──────────────────────────────────────────────────────

  /** Read `{{TOKEN}}` values from the sas (absent file → no tokens). */
  private async loadTokens(sasDir: string, guard: SasPathGuard): Promise<Record<string, string>> {
    if (!(await pathExists(path.join(sasDir, TOKENS_FILE_NAME)))) {
      return {};
    }
    return loadTokensFromSas(sasDir, TOKENS_FILE_NAME, guard);
  }

  /**
   * An object of an org as discovery reads it, described once and kept: the
   * discovery and every extraction of a selection ask for the same objects.
   */
  private async describeObject(orgId: string, objectApiName: string): Promise<ObjectDescribe> {
    const cacheKey = `${orgId}::${objectApiName}`;
    const cached = this.describeCache.get(cacheKey);
    if (cached) return cached;
    const formatted = await new TimeoutManager(30_000).withTimeout(
      `frozen:describe:${objectApiName}`,
      async () => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        const meta = await conn.describe(objectApiName);
        return {
          name: meta.name,
          fields: meta.fields.map((f) => ({
            name: f.name,
            label: f.label,
            type: f.type,
            referenceTo: f.referenceTo ?? [],
            relationshipName: f.relationshipName ?? null,
            isMasterDetail: f.cascadeDelete === true,
            nillable: f.nillable !== false,
            createable: f.createable !== false,
            updateable: f.updateable !== false,
            restrictedPicklist: f.restrictedPicklist === true,
            ...(holdsSchemaWords(f)
              ? { picklistValues: (f.picklistValues ?? []).map(({ value }) => value) }
              : {}),
            defaultedOnCreate: f.defaultedOnCreate === true,
            ...(f.compoundFieldName ? { compoundFieldName: f.compoundFieldName } : {}),
            ...(typeof f.length === 'number' && f.length > 0 ? { length: f.length } : {}),
            ...(f.unique === true ? { unique: true } : {}),
            ...numberRoomOf(f),
          })),
          childRelationships: (meta.childRelationships ?? []).map((cr) => ({
            childSObject: cr.childSObject,
            field: cr.field,
            relationshipName: cr.relationshipName ?? cr.field,
            isCascadeDelete: cr.cascadeDelete === true,
          })),
        };
      },
      30_000,
    );
    this.describeCache.set(cacheKey, formatted);
    return formatted;
  }

  /** Forge discovery service, wired on the same connection helper as Forge. */
  private buildDiscoveryService(): GraphDiscoveryService {
    return new GraphDiscoveryService({
      describeObject: (orgId, objectApiName) => this.describeObject(orgId, objectApiName),
      // With the activities the org archived, as discovery asks them counted:
      // an object whose rows are all archived is no empty table.
      queryCount: async (orgId, soql, _signal, options) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        return (await (options?.all ? archiveOf(conn) : conn).query(soql)).totalSize;
      },
      // By API name and type, as Forge reads them: the detector's patterns
      // read the words of a label, and the API name handed to it as one hid
      // `Notification_Email__c` and `SMS_Number__c` from it.
      detectPII: (fields) => {
        const detector = this.deps.infraServices?.piiDetector;
        return detector ? personalFieldsByApiName(detector, fields) : [];
      },
      describeGlobal: (orgId) => this.describeGlobal(orgId),
    });
  }

  /** The objects of an org and the key prefix of each, described once and kept. */
  private async describeGlobal(
    orgId: string,
  ): Promise<Array<{ name: string; keyPrefix: string | null }>> {
    const cached = this.describeGlobalCache.get(orgId);
    if (cached) return cached;
    const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
    const r = await conn.describeGlobal();
    const formatted = r.sobjects.map((s) => ({ name: s.name, keyPrefix: s.keyPrefix ?? null }));
    this.describeGlobalCache.set(orgId, formatted);
    return formatted;
  }

  /**
   * The key prefix of each object of an org, by object: which object an id
   * belongs to, for the extractor. The describe discovery already asked for.
   */
  private async keyPrefixes(orgId: string): Promise<ReadonlyMap<string, string>> {
    const prefixes = new Map<string, string>();
    for (const { name, keyPrefix } of await this.describeGlobal(orgId)) {
      if (keyPrefix) prefixes.set(name, keyPrefix);
    }
    return prefixes;
  }

  /**
   * Discovery config for a root object.
   *
   * The record id only picks the root object: discovery walks the schema and
   * counts org-wide, so the graph is the same for every root of one object and
   * each run discovers it once.
   */
  private discoveryConfig(sourceOrgId: string, rootRecordId: string): ForgeConfig {
    return {
      inputMode: 'record',
      recordId: rootRecordId,
      depth: 'full',
      sourceOrgId,
      // Discovery is read-only; the target org id is irrelevant to the BFS
      // but required by the ForgeConfig shape.
      targetOrgId: sourceOrgId,
      anonymizePII: false,
      // An object with no record in the whole org has none in any dossier,
      // and reading it costs a query per dossier measured. Measured against a
      // real org, an Opportunity reached 400 objects of which 69 held any.
      skipEmpty: true,
      batchSize: 'auto',
    };
  }

  /** The selection the sas keeps, held to the source and the root object of a step. */
  private selectionFor(
    sourceOrgId: string,
    { rootObject }: FrozenProjectConfig,
    sasDir: string,
    guard: SasPathGuard,
  ): Promise<CoverageSelectionResult> {
    return readSelectionFor(
      sasDir,
      { sourceOrgId, rootObject },
      (orgId) => this.orgNameOf(orgId),
      guard,
    );
  }

  /** The discovery options of a run: the configured object cap. */
  private discoveryOptions(config: FrozenProjectConfig): { maxNodes: number } {
    return { maxNodes: config.maxNodes ?? DEFAULT_MAX_NODES };
  }

  /**
   * The graph a selection or an extraction reads: the one an earlier step
   * kept in the sas, when it is of the same org, root object and cap, less
   * than a day old, and the org says its schema did not change since and the
   * objects it left out as empty still are — or a discovery of its own, with
   * why the kept one would not do.
   *
   * Each step of the command line is a process of its own, and the describes
   * a discovery makes went with it: run on the Developer Edition source, the
   * selection and the extraction after it sent four hundred requests each,
   * the same two hundred describes and counts twice. Reused, a graph costs
   * the one request that asks the org whether its schema changed since
   * (`If-Modified-Since` on its list of objects, which the org answers with
   * `304 Not Modified` when no object changed), and one for every five of
   * the objects it left out as empty; and the describes kept with it serve
   * the step's reads.
   */
  private async graphOfStep(context: {
    step: DiscoveringStep;
    sourceOrgId: string;
    config: FrozenProjectConfig;
    sasDir: string;
    guard: SasPathGuard;
    rootRecordId: string;
    signal?: AbortSignal;
    onProgress?: DiscoveryOptions['onProgress'];
  }): Promise<StepGraph> {
    const { sourceOrgId, config, sasDir, guard } = context;
    const { maxNodes } = this.discoveryOptions(config);
    const wanted = { sourceOrgId, rootObject: config.rootObject, maxNodes };
    const read = await readDiscoveryFromSas(sasDir, guard);
    let reason: string;
    if ('kept' in read) {
      const kept = read.kept;
      let notReused =
        whyNotReused(kept, wanted) ?? (await this.schemaChangeSince(sourceOrgId, kept));
      if (notReused === undefined) {
        // Its describes hold, the schema unchanged: a discovery made again for
        // a table filled since reads them too.
        this.holdKeptDescribes(sourceOrgId, kept);
        const connect = () =>
          getJsforceConnection(sourceOrgId, this.deps.orgRegistry, this.deps.orgManager);
        notReused = await filledSince(kept, connect, context.signal);
      }
      if (notReused === undefined) {
        return {
          graph: kept.graph,
          origin: { reusedFrom: kept.step, discoveredAt: kept.discoveredAt },
        };
      }
      reason = notReused;
    } else {
      reason = read.none;
    }

    // The org's clock as the discovery begins: what the next step asks the
    // org whether its schema changed since.
    let schemaStamp: string | undefined;
    try {
      const conn = await getJsforceConnection(
        sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      schemaStamp = schemaStampOf((await conn.soap.getServerTimestamp()).timestamp);
    } catch (err: unknown) {
      this.deps.log(`[WARN] frozen: the source did not give its clock: ${String(err)}`);
    }
    const graph = await this.buildDiscoveryService().discover(
      this.discoveryConfig(sourceOrgId, context.rootRecordId),
      {
        maxNodes,
        ...(context.signal ? { signal: context.signal } : {}),
        ...(context.onProgress ? { onProgress: context.onProgress } : {}),
      },
    );
    const discoveredAt = new Date().toISOString();
    return {
      graph,
      origin: { rediscovered: reason },
      keep: async (described) => {
        const names = new Set([
          ...graph.nodes.filter((n) => n.included).map((n) => n.objectApiName),
          ...described,
        ]);
        const describes: Record<string, ObjectDescribe> = {};
        for (const name of names) {
          const held = this.describeCache.get(`${sourceOrgId}::${name}`);
          if (held) describes[name] = held;
        }
        await writeDiscoveryToSas(
          sasDir,
          {
            fileVersion: 1,
            ...wanted,
            step: context.step,
            discoveredAt,
            ...(schemaStamp ? { schemaStamp } : {}),
            graph,
            describes,
            objects: this.describeGlobalCache.get(sourceOrgId) ?? [],
          },
          guard,
        );
      },
    };
  }

  /**
   * Whether the source's schema changed since a kept graph was discovered:
   * `undefined` when the org says no object changed since its stamp, why the
   * graph is discovered again otherwise. Changed, what is held of the org is
   * dropped, and its list of objects, which the org sends with its answer,
   * held in its place.
   */
  private async schemaChangeSince(orgId: string, kept: KeptDiscovery): Promise<string | undefined> {
    if (!kept.schemaStamp) return 'the graph kept carries no stamp of the org';
    try {
      const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
      const answer: unknown = await conn.request({
        method: 'GET',
        url: '/sobjects',
        headers: { 'If-Modified-Since': new Date(kept.schemaStamp).toUTCString() },
      });
      const sobjects =
        typeof answer === 'object' && answer !== null
          ? (answer as { sobjects?: unknown }).sobjects
          : undefined;
      // Not modified: the org answers with no body.
      if (!Array.isArray(sobjects)) return undefined;
      this.forgetOrg(orgId);
      this.describeGlobalCache.set(
        orgId,
        sobjects.flatMap((s: unknown) => {
          const { name, keyPrefix } = (s ?? {}) as { name?: unknown; keyPrefix?: unknown };
          return typeof name === 'string'
            ? [{ name, keyPrefix: typeof keyPrefix === 'string' ? keyPrefix : null }]
            : [];
        }),
      );
      return `the source's schema changed since the graph kept was discovered, on ${kept.discoveredAt}`;
    } catch (err: unknown) {
      return `the source could not say whether its schema changed: ${extractErrorMessage(err)}`;
    }
  }

  /** Hold the describes and the objects of a kept graph, for the reads of the step that reuses it. */
  private holdKeptDescribes(orgId: string, kept: KeptDiscovery): void {
    for (const [name, described] of Object.entries(kept.describes)) {
      // Kept before the values of its picklists were, it is described again.
      if (lacksItsWords(described)) continue;
      this.describeCache.set(`${orgId}::${name}`, described, KEPT_DESCRIBE_TTL_MS);
    }
    if (kept.objects.length > 0) {
      this.describeGlobalCache.set(orgId, kept.objects, KEPT_DESCRIBE_TTL_MS);
    }
  }

  /**
   * Per-object field describes for the extractor's scope-aware queries, from
   * the describes discovery made and keeps.
   *
   * Each was asked of the org afresh: one describe per object per
   * extraction, and a selection extracts once per candidate and once more to
   * measure what it kept. Counted on an org shaped like a large one, half the
   * calls of a selection were describes of objects discovery had already
   * described.
   */
  private async describeScopableFields(
    orgId: string,
    objectApiName: string,
  ): Promise<ScopableField[]> {
    const described = await this.describeObject(orgId, objectApiName);
    return described.fields.map((f) => ({
      name: f.name,
      type: f.type,
      referenceTo: f.referenceTo,
      // Which lookups are required: the extractor fetches the parents they
      // name when scope did not reach them, and knows no other way.
      nillable: f.nillable !== false,
    }));
  }

  /**
   * The fields of each object the dataset holds, as the rules' defaults read
   * them, from the describes discovery made and keeps. An object the org will
   * not describe has none: its restricted picklists stay cleared, as with no
   * describe at all, and no required field of it is named.
   */
  private async ruleSchemaOf(
    orgId: string,
    objects: ReadonlyArray<{ objectApiName: string }>,
  ): Promise<Map<string, RuleSchemaField[]>> {
    const schema = new Map<string, RuleSchemaField[]>();
    for (const { objectApiName } of objects) {
      try {
        const described = await this.describeObject(orgId, objectApiName);
        schema.set(objectApiName, described.fields);
      } catch (err: unknown) {
        this.deps.log(
          `[WARN] frozen: ${objectApiName} could not be described for the rules: ${String(err)}`,
        );
      }
    }
    return schema;
  }

  /**
   * The reference-id mapping of the sas, bound to the org the target answers
   * as now (its `Organization.Id`).
   *
   * A refreshed sandbox keeps its registered id and answers with a new one.
   * The mapping is written with that id and read against it, so the records
   * of the org the sandbox was are never taken for records of the org it is.
   * When the org cannot say, the store is bound to nothing and judges nothing.
   *
   * The store asks on first use rather than here: a load reaches its mapping
   * only once the entry guards have passed, and a production org refused by
   * the tier guard must not have been read before the refusal.
   */
  private mappingStoreFor(
    sasDir: string,
    targetOrgId: string,
    guard: SasPathGuard,
  ): SasReferenceIdMappingStore {
    const organizationId = async (): Promise<string | undefined> => {
      try {
        const [row] = await this.buildTargetOrgAccess().query(
          targetOrgId,
          'SELECT Id FROM Organization',
        );
        return typeof row?.Id === 'string' ? row.Id : undefined;
      } catch (err: unknown) {
        this.deps.log(`[WARN] frozen: the target did not say which org it is: ${String(err)}`);
        return undefined;
      }
    };
    // Its files, whichever of the page and the command line named them.
    const now = organizationIdNowOf(this.deps, targetOrgId) ?? targetOrgId;
    return new SasReferenceIdMappingStore(sasDir, {
      ...sasFilesOf(sasDir, targetOrgId, now, guard),
      toldAs: targetOrgId,
      organizationId,
      guard,
      serverTime: this.serverTimeOf(targetOrgId),
    });
  }

  /** The time the org says it is, asked when called. */
  private serverTimeOf(orgId: string): () => Promise<string> {
    return async () => {
      const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
      return (await conn.soap.getServerTimestamp()).timestamp;
    };
  }

  /**
   * Target-org access adapter over jsforce (query / describe / UI API).
   * The UI API `picklist-values` call is the ONLY source that sees
   * RecordType assignment gaps.
   */
  private buildTargetOrgAccess(): TargetOrgAccess {
    return {
      query: async (orgId, soql) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        return queryAll(withArchivedActivities(conn), soql);
      },
      count: async (orgId, soql) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        return (await withArchivedActivities(conn).query(soql)).totalSize;
      },
      describe: async (orgId, objectApiName) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        return targetDescribeOf(await conn.describe(objectApiName));
      },
      describeGlobal: async (orgId) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        return conn.describeGlobal();
      },
      // The read Forge's record type check makes too, narrowed to one field.
      picklistValues: async (orgId, objectApiName, recordTypeId, fieldApiName) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        return readPicklistFieldValues(conn, objectApiName, recordTypeId, fieldApiName);
      },
      // Only the SOAP API tells it, as it tells a removal.
      userId: async (orgId) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        return (await conn.soap.getUserInfo()).userId;
      },
      currency: async (orgId) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        return orgCurrencyOf(await conn.soap.getUserInfo());
      },
    };
  }

  /** Map the project config to the engine's FrozenLoadConfig. */
  private toLoadConfig(config: FrozenProjectConfig): FrozenLoadConfig {
    return {
      protectedOrgIds: config.protectedOrgIds,
      identityKeys: config.identityKeys,
      undeletableObjects: config.undeletableObjects,
      requiredLookupPlaceholders: config.requiredLookupPlaceholders,
      excludedObjects: config.excludedObjects,
      requiredFieldDefaults: config.requiredFieldDefaults,
      picklistRules: config.picklistRules,
      defaultPicklistRule: config.defaultPicklistRule,
      duplicateErrorPatterns: config.duplicateErrorPatterns,
      rootObjectApiName: config.rootObject,
    };
  }

  /** Classify an engine error into an actionable bridge error code. */
  private errorCodeFor(err: unknown, fallback: string): string {
    if (err instanceof RulesFileMissingError) return 'RULES_MISSING';
    if (err instanceof SelectionRefusedError || err instanceof DatasetIncompleteError) {
      return err.code;
    }
    if (err instanceof LoadGuardError) return 'GUARD_REFUSED';
    if (err instanceof InsideRepoPathError) return 'SAS_PATH_REFUSED';
    if (err instanceof MissingSaltError) return 'SALT_MISSING';
    if (err instanceof VolumetryBudgetExceededError) return 'BUDGET_EXCEEDED';
    if (err instanceof LoadConfigError) return 'LOAD_CONFIG';
    if (err instanceof LoadRecordsExceededError) return 'MAX_RECORDS';
    // Refused as a reload whose removal would leave records is, the way out
    // the same: take the load back first.
    if (err instanceof ReloadTakesAlongError) return REPLACE_LEAVES_RECORDS;
    if (err instanceof FrozenEarlierLoadOpenError) return err.code;
    if (err instanceof LoadLineRefusedError) return err.code;
    if (err instanceof TimeoutError) return 'TIMEOUT';
    if (err instanceof ReplayRefused) return err.code;
    // A replay's checkpoint or folder named by an id of another shape.
    if (err instanceof CheckpointStoreError && err.code === 'invalid') return 'INVALID_PAYLOAD';
    return fallback;
  }

  /**
   * What an error names beside its message, for the panel to word it in the
   * interface language: the guard that refused a load and what it refused
   * (`guard`, `orgId`, `tier`), the folder a repository holds (`path`, `repo`),
   * the rules file the extraction looked for (`rulesPath`), the figures of a
   * budget gone past (`total`, `budgetMax`, `heaviest`), or what the
   * configuration has to declare (`gaps`). Nothing for any other error.
   */
  private errorDetailOf(err: unknown): Record<string, unknown> | undefined {
    if (err instanceof ReplayRefused) return { params: err.params };
    if (err instanceof RulesFileMissingError) return { rulesPath: err.rulesPath };
    if (err instanceof SelectionRefusedError || err instanceof DatasetIncompleteError) {
      return err.params;
    }
    if (err instanceof LoadGuardError) return { guard: err.code, ...err.params };
    if (err instanceof InsideRepoPathError) return sasRefusalDetail(err);
    if (err instanceof VolumetryBudgetExceededError) {
      return { total: err.total, budgetMax: err.budgetMax, heaviest: err.heaviest };
    }
    if (err instanceof LoadConfigError && err.gaps) {
      return {
        gaps: err.gaps,
        ...((err.refusedBeside ?? []).length > 0 ? { refusedBeside: err.refusedBeside } : {}),
      };
    }
    if (err instanceof LoadConfigError && err.recordTypesUntold) {
      return { recordTypesUntold: err.recordTypesUntold };
    }
    if (err instanceof LoadConfigError && err.uncomparableKey) {
      return { uncomparableKey: err.uncomparableKey };
    }
    if (err instanceof LoadEmailsStop) return { emails: err.emails, orgId: err.orgId };
    if (err instanceof LoadAutomationStop) {
      return { automation: err.automation, orgId: err.orgId };
    }
    if (err instanceof LoadBudgetStop) return { apiRequests: err.apiRequests, orgId: err.orgId };
    if (err instanceof LoadStorageStop) return { storage: err.storage, orgId: err.orgId };
    return undefined;
  }

  /**
   * The gate of a load on the emails of what still runs as it writes
   * (`loadEmailsOf`), read through the load's connection as the user it
   * writes as: the daily limits and the deliverability only when something
   * sends, and no Apex in a production org, which the entry guards refuse
   * first.
   */
  private loadEmailsFor(input: {
    conn: LimitsTransport;
    orgId: string;
    orgTier: SafetyTier;
    read: ForgeTargetAutomation | { unread: string };
    plan?: Pick<MutePlan, 'assign'>;
    writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean;
    dataset: FrozenDataset;
    accepted: boolean;
    mayMute: boolean;
  }): Promise<LoadEmails> {
    return loadEmailsOf({
      read: input.read,
      ...(input.plan ? { plan: input.plan } : {}),
      writes: input.writes,
      // At most, as Production Guard counts a load: a reload's records found
      // again in the target are among them. A pilot's are its root folder's.
      inserts: input.dataset.objects
        .map((object) => ({ objectApiName: object.objectApiName, rows: object.records.length }))
        .filter((object) => object.rows > 0),
      readLimits: () => readEmailLimits(input.conn),
      readDeliverability: () =>
        input.orgTier === 'production'
          ? Promise.resolve(NO_APEX_IN_PRODUCTION)
          : readEmailDeliverability(input.conn),
      accepted: input.accepted,
      target: this.orgNameOf(input.orgId),
      mayMute: input.mayMute,
    });
  }

  /**
   * The gate of a load on the API requests it takes of its target, as Seed's,
   * Sync's and the clone's: its own ({@link loadRequestsEstimate}) — the
   * records it writes at most, a pilot's root folder's, as its gate on the
   * emails counts them, and on
   * a reload what its purge takes —, the checkpoint taken first, the lease of
   * the mute it holds while it writes and the read of the deliverability,
   * against the daily requests the target has left, read as the user it
   * writes as. A target that would not say is said in the log, and holds
   * nothing back.
   */
  private async loadApiCheck(input: {
    conn: LimitsTransport;
    dataset: FrozenDataset;
    config: Pick<FrozenProjectConfig, 'identityKeys'>;
    purged?: LoadRequestsInput['purged'];
    read: ForgeTargetAutomation | { unread: string };
    checkpoint?: Pick<RunCheckpointEstimate, 'estimate'>;
    plan?: Pick<MutePlan, 'assign'>;
    emails?: Pick<LoadEmails, 'run'>;
    orgId: string;
    operation: string;
    /**
     * The requests a replay's reads of the target took before its load: the
     * target counts them minutes late (`/limits`), and its daily ones are
     * spent all the same.
     */
    replayReads?: number;
  }): Promise<FrozenLoadApiRequests> {
    const budget = await readApiBudget(input.conn).catch((err: unknown) => ({
      unread: extractErrorMessage(err),
    }));
    const duplicateRules = duplicateRulesOf(input.read);
    const rows = input.dataset.objects.map(({ objectApiName, records }) => ({
      objectApiName,
      rows: records.length,
    }));
    const check = apiBudgetCheckOf(
      {
        run:
          loadRequestsEstimate({
            inserts: rows,
            relationsWithoutAddress: relationsWithoutAddress(input.dataset.objects),
            ...(input.purged ? { purged: input.purged } : {}),
            ...(input.config.identityKeys?.[EMAIL_MESSAGE] ? { emailsKeyed: true } : {}),
            threshold: robustnessConfigOf(this.deps).bulk.threshold,
            ...(duplicateRules ? { duplicateRules } : {}),
            automationRead: automationReadRequests(input.read),
          }) +
          (input.replayReads ?? 0) +
          datesIn(input.orgId).readsAtMost(rows),
        ...checkpointPartOf(input.checkpoint),
        ...mutePartOf(input.plan),
        ...deliverabilityPartOf(input.emails?.run.ofRun),
      },
      budget,
    );
    if (check.verdict === 'unread') {
      this.deps.log(
        `[WARN] ${input.operation}: the daily API requests the target has left could not be ` +
          `read (${check.unread})`,
      );
    }
    return loadApiRequestsOf(check, this.orgNameOf(input.orgId));
  }

  /**
   * What a reload's purge takes of the loads before it, per object, as
   * {@link purgeStepsOf} reads them from the sas: deleted, or set inactive
   * where the configuration says the platform does not delete the object.
   * Nothing of a sas a refresh of the target made stale.
   */
  private async purgedOf(
    store: SasReferenceIdMappingStore,
    config: FrozenProjectConfig,
  ): Promise<NonNullable<LoadRequestsInput['purged']>> {
    if (await store.isStale()) return [];
    const deactivated = config.undeletableObjects ?? {};
    return (await store.recordedLoads())
      .flatMap((load) => loadRecordsLeft(load))
      .map(({ objectApiName, ids }) => ({
        objectApiName,
        rows: ids.length,
        deletes: !Object.hasOwn(deactivated, objectApiName),
      }));
  }

  /** An org as the command line names it in a refusal: its alias, else its user, else its id. */
  private orgNameOf(orgId: string): string {
    const org = this.deps.orgManager.getOrg(orgId);
    return orgDisplayName(org, orgId);
  }

  /** Load the saved config or emit the actionable CONFIG_MISSING error. */
  private requireConfig(msg: InboundRequest, errorType: string): FrozenProjectConfig | null {
    const config = this.loadConfig();
    if (!config) {
      sendHandlerError(
        this.deps,
        msg.type,
        errorType,
        msg,
        new Error(
          'No frozen dataset configuration saved — save the project configuration first ' +
            '(frozen:config:save: coverage axes, root object, budget, load rules).',
        ),
        { code: 'CONFIG_MISSING' },
      );
      return null;
    }
    return config;
  }

  // ── The source of a load: the project's dataset, or a checkpoint replayed ──

  /**
   * Where a replay finds its checkpoint and keeps what it wrote, in place of
   * this machine's stores: a command line's `--store`, a test's folder.
   */
  setReplayStores(stores: FrozenReplayStores): void {
    this.replayStores = stores;
  }

  /** See {@link setReplayStores}: this machine's stores until set. */
  private replayStores?: FrozenReplayStores;

  private replayStoresInUse(): FrozenReplayStores {
    this.replayStores ??= machineReplayStores();
    return this.replayStores;
  }

  /**
   * What a request's load sets up and where what it wrote is kept: the
   * project's dataset and sas, from its saved configuration, or the checkpoint
   * `replay` names (see {@link replaySourceOf}). Answered on the request's
   * error channel, and undefined, when there is none: no configuration saved,
   * or a replay refused.
   *
   * @param reads - What a replay is read for: its checkpoint, to be loaded
   *   (`load`), previewed (`preview`) or verified (`checkpoint`); or the
   *   mapping of its loads alone, to be removed — the checkpoint perhaps
   *   deleted since.
   * @param onRefused - Told the code of a replay refused, for a load to record.
   */
  private async sourceOf(
    msg: InboundRequest,
    request: { targetOrgId: string; replay?: FrozenReplayRequest; pilot?: boolean },
    errorType: string,
    reads: 'load' | 'preview' | 'checkpoint' | 'mapping',
    onRefused?: (code: string) => void,
  ): Promise<LoadSource | undefined> {
    if (request.replay === undefined) {
      const config = this.requireConfig(msg, errorType);
      return config ? this.datasetSource(config, request.targetOrgId) : undefined;
    }
    try {
      if (request.pilot === true) {
        throw new ReplayRefused(
          'REPLAY_NO_PILOT',
          'A replay loads no pilot: simulate it, then replay it whole. Nothing was read or written.',
        );
      }
      return await this.replaySourceOf(request.targetOrgId, request.replay, reads);
    } catch (err: unknown) {
      const code = this.errorCodeFor(err, 'REPLAY_ERROR');
      onRefused?.(code);
      const detail = this.errorDetailOf(err);
      sendHandlerError(this.deps, msg.type, errorType, msg, err, {
        code,
        retryable: err instanceof TimeoutError,
        ...(detail ? { extraPayload: detail } : {}),
      });
      return undefined;
    }
  }

  /** The project's dataset and sas, as its saved configuration names them. */
  private datasetSource(config: FrozenProjectConfig, targetOrgId: string): LoadSource {
    const sasDir = (guard: SasPathGuard): string =>
      guard.assertOutsideRepo(this.resolveSasDir(config));
    return {
      config,
      sasDir,
      mappingStore: (guard) => this.mappingStoreFor(sasDir(guard), targetOrgId, guard),
      read: async (guard) => {
        const datasetDir = guard.assertOutsideRepo(this.resolveDatasetDir(config));
        const { dataset, manifest } = await readWholeDataset(datasetDir, guard);
        return { dataset, manifest, datasetDir, label: manifest.version };
      },
    };
  }

  /**
   * A checkpoint replayed into the org a request names, its own org never
   * asked: the target's tier first — never a production org, and a sandbox
   * marked Staging only for a load whose request carries its name as the
   * person typed it, or for what writes nothing into it (a simulation, a
   * verification) or takes back what a replay wrote there, before anything of
   * it is read ({@link stagingReplayOf}) —, then which org it is,
   * then, to be loaded, previewed or verified, the checkpoint as this machine
   * keeps it and the replay's guards (`replaySourceRefusal`): the
   * checkpoint's own org, real data unmasked, too many records. Its
   * conversion is read with the source (`LoadSource.read`), the other org
   * read for it as the load reads it. Everything its loads write is kept in
   * the folder of the checkpoint's replays, under the Organization Id the
   * other org answered with.
   */
  private async replaySourceOf(
    targetOrgId: string,
    request: FrozenReplayRequest,
    reads: 'load' | 'preview' | 'checkpoint' | 'mapping',
  ): Promise<LoadSource> {
    const orgTier = this.targetTier(targetOrgId);
    const stagingReplay =
      orgTier === 'staging' ? this.stagingReplayOf(targetOrgId, request, reads) : undefined;
    assertLoadTier({
      orgId: targetOrgId,
      orgName: this.orgNameOf(targetOrgId),
      orgTier,
      ...(stagingReplay ? { stagingReplay } : {}),
    });
    const stores = this.replayStoresInUse();
    const folder = stores.replays.folderOf(request.organizationId, request.checkpointId);
    const target = await this.replayTargetOf(targetOrgId);
    const targetKey = organizationKey(target.organizationId);
    const replay: ReplayLoad = {
      folder,
      target,
      contractPath: stores.replays.contractPathOf(folder, targetKey),
      ...(stagingReplay ? { stagingReplay } : {}),
    };
    const serverTime = this.serverTimeOf(targetOrgId);
    const mappingStore = (guard: SasPathGuard): SasReferenceIdMappingStore =>
      new ReplayMappingStore(
        folder.dir,
        { guard, orgId: targetKey, organizationId: target.organizationId, serverTime },
        targetOrgId,
      );
    if (reads === 'mapping') {
      return {
        config: replayConfigOf(request.config, undefined),
        sasDir: () => folder.dir,
        mappingStore,
        read: () => Promise.reject(new Error('A removal of a replay reads no checkpoint')),
        replay,
      };
    }
    const kept = await this.replayedCheckpointOf(stores, request);
    // A verification is of the replay as it was asked last, unless told.
    const choices =
      request.choices ??
      (await stores.replays.read(folder))?.targets.find((each) => each.organizationId === targetKey)
        ?.choices;
    if (choices === undefined) {
      throw new ReplayRefused(
        'NO_LOAD',
        `No replay of checkpoint ${request.checkpointId} into ${target.name} is recorded on this ` +
          'machine: replay it there first, then verify. Nothing was read or written.',
        { checkpoint: request.checkpointId, target: target.name },
      );
    }
    const refused = replaySourceRefusal({
      checkpoint: kept.checkpoint,
      checkpointId: request.checkpointId,
      choices,
      target,
    });
    if (refused) throw new ReplayRefused(refused.code, refused.message, refused.params);
    if (kept.checkpoint === undefined) {
      throw new ReplayRefused('REPLAY_CHECKPOINT_UNUSABLE', 'The checkpoint does not read.');
    }
    const checkpoint = kept.checkpoint;
    replay.checkpoint = { checkpoint, folder: kept.folder, annex: kept.annex };
    replay.choices = choices;
    const config = replayConfigOf(request.config, choices);
    return {
      config,
      sasDir: () => folder.dir,
      mappingStore,
      read: async () => {
        replay.converted ??= await this.convertReplay(replay, choices, targetOrgId, config);
        if (reads === 'load' || reads === 'preview') {
          const { folder } = kept;
          const read = { folder, checkpoint, choices, target, converted: replay.converted };
          const window = this.deps.infraServices;
          // A preview says it; its load goes no further, nothing written yet.
          const stop = await replayStopOf(replay, read, request, reads, window);
          if (stop) throw new ReplayRefused(stop.code, stop.message, stop.params);
        }
        return { dataset: replay.converted.conversion.dataset, label: checkpoint.name };
      },
      replay,
    };
  }

  /**
   * Whether a replay goes into a sandbox marked Staging, which may hold real
   * data: a load once its request carries the org's name as the person typed
   * it under the simulation — compared here with the name the panel gives the
   * org, never on the page's word alone —; a simulation and a verification,
   * which write nothing into it; and a removal, which takes back what a replay
   * wrote there. Its masking is the replay guard's as for any other org.
   *
   * @throws ReplayRefused `REPLAY_STAGING_UNCONFIRMED`, of a load without the
   *   name or with another, before anything of the org is read.
   */
  private stagingReplayOf(
    targetOrgId: string,
    request: FrozenReplayRequest,
    reads: 'load' | 'preview' | 'checkpoint' | 'mapping',
  ): true {
    if (reads !== 'load') return true;
    const name = this.orgNameOf(targetOrgId);
    if (request.confirmStaging === name) return true;
    throw new ReplayRefused(
      'REPLAY_STAGING_UNCONFIRMED',
      `${name} is a sandbox marked Staging, which may hold real data: a replay goes into it ` +
        'once its name is typed to confirm it. Nothing was read or written.',
      { target: name },
    );
  }

  /**
   * The checkpoint a replay names, as one of {@link FrozenReplayStores} keeps
   * it, with its annex: undefined for one taken before 1.81. A checkpoint
   * whose file does not read is told by its folder alone, which the replay's
   * guard refuses; one whose annex does not read is refused here.
   */
  private async replayedCheckpointOf(
    stores: FrozenReplayStores,
    request: FrozenReplayRef,
  ): Promise<{
    checkpoint?: OrgCheckpoint;
    folder: CheckpointFolder;
    annex: CheckpointReplayAnnex | undefined;
  }> {
    for (const store of stores.checkpoints()) {
      const read = (await store.checkpointsOf(request.organizationId)).find(
        (each) => each.folder.checkpointId === request.checkpointId,
      );
      if (read === undefined) continue;
      if (read.checkpoint === undefined) return { folder: read.folder, annex: undefined };
      try {
        return {
          checkpoint: read.checkpoint,
          folder: read.folder,
          annex: await readReplayAnnex(read.folder),
        };
      } catch (err: unknown) {
        if (!(err instanceof CheckpointStoreError)) throw err;
        throw new ReplayRefused(
          'REPLAY_CHECKPOINT_UNUSABLE',
          `${err.message}: what checkpoint '${read.checkpoint.name}' says of its record types, ` +
            'users and catalogue cannot be told. Nothing was read or written.',
          { checkpoint: read.checkpoint.name, why: 'damaged' },
        );
      }
    }
    throw new ReplayRefused(
      'CHECKPOINT_NOT_FOUND',
      `No checkpoint ${request.checkpointId} of org ${request.organizationId} is kept on this ` +
        'machine: import its file first, or name one the checkpoint list shows. Nothing was ' +
        'read or written.',
      { checkpoint: request.checkpointId },
    );
  }

  /**
   * The other org of a replay, as it answers once connected: its Organization
   * Id, the user the replay writes as, and what tells it for the sandbox a
   * checkpoint was of, refreshed since — its username, its My Domain, the
   * Organization Ids its registered entry had before a refresh the panel saw.
   */
  private async replayTargetOf(targetOrgId: string): Promise<ReplayTargetIdentity> {
    const access = this.buildTargetOrgAccess();
    const name = this.orgNameOf(targetOrgId);
    const read = async () => access.query(targetOrgId, 'SELECT Id FROM Organization');
    const [row] = await organizationRead(name, read);
    if (typeof row?.Id !== 'string') {
      throw new Error(`${name} did not say which org it is: nothing was read or written.`);
    }
    const organizationId = row.Id;
    const runningUserId = await access.userId?.(targetOrgId);
    if (runningUserId === undefined) {
      throw new Error(`${name} did not say which user the replay writes as.`);
    }
    const org = this.deps.orgManager.getOrg(targetOrgId);
    const detector = this.deps.sandboxRefreshes;
    const former = [
      org?.orgId,
      detector?.organizationIdOf(targetOrgId),
      ...(detector?.refreshesOf(targetOrgId).map((refresh) => refresh.previousOrganizationId) ??
        []),
    ].filter(
      (id): id is string =>
        typeof id === 'string' && id.slice(0, 15) !== organizationId.slice(0, 15),
    );
    return {
      name,
      organizationId,
      runningUserId,
      ...(org?.username ? { username: org.username } : {}),
      ...(org?.instanceUrl ? { instanceUrl: org.instanceUrl } : {}),
      formerOrganizationIds: [...new Set(former)],
      tier:
        org?.orgType === 'Sandbox'
          ? 'sandbox'
          : org?.orgType === 'Scratch'
            ? 'scratch'
            : 'developer',
    };
  }

  /**
   * The checkpoint converted for the other org (`convertCheckpoint`), read
   * through the access the load reads it with: refused when the owners
   * chosen are users it will not give records to.
   */
  private async convertReplay(
    replay: ReplayLoad,
    choices: CheckpointReplayChoices,
    targetOrgId: string,
    { identityKeys }: Pick<FrozenProjectConfig, 'identityKeys'>,
  ): Promise<{ conversion: ReplayConversion; target: ReplayTarget }> {
    const kept = replay.checkpoint;
    if (kept === undefined) throw new Error('The checkpoint of the replay was not read');
    const converted = await convertCheckpoint({
      folder: kept.folder,
      checkpoint: kept.checkpoint,
      annex: kept.annex,
      choices,
      access: this.buildTargetOrgAccess(),
      orgId: targetOrgId,
      organizationId: replay.target.organizationId,
      runningUserId: replay.target.runningUserId,
      tier: replay.target.tier,
      ...(replay.target.username !== undefined ? { username: replay.target.username } : {}),
      // A replay that masks reads how the other org classifies what the
      // checkpoint keeps no classification of: a sandbox of the same
      // production carries the same.
      readClassification: async (objects) =>
        readOrgClassification(
          toolingReadOf(
            await getJsforceConnection(targetOrgId, this.deps.orgRegistry, this.deps.orgManager),
          ),
          objects,
        ),
      targetName: replay.target.name,
      ...(identityKeys !== undefined ? { identityKeys } : {}),
    });
    if ('refusal' in converted) {
      throw new ReplayRefused(converted.refusal.code, converted.refusal.message, {
        users: converted.refusal.users.join(', '),
      });
    }
    return { conversion: converted.conversion, target: converted.target };
  }

  /**
   * What a replay says beside its plan or its report (`FrozenReplayInfo`):
   * the records the other org links by their keys counted apart from those
   * it creates.
   */
  private replayInfoOf(
    replay: ReplayLoad,
    linkedByKey: number,
    storage?: FrozenReplayInfo['storage'],
  ): FrozenReplayInfo | undefined {
    const kept = replay.checkpoint;
    const converted = replay.converted;
    if (kept === undefined || converted === undefined || replay.choices === undefined) {
      return undefined;
    }
    const { checkpoint } = kept;
    const { summary, filesLeft } = converted.conversion;
    return {
      checkpoint: {
        checkpointId: checkpoint.checkpointId,
        name: checkpoint.name,
        organizationId: checkpoint.org.organizationId,
        ...(checkpoint.org.alias !== undefined ? { alias: checkpoint.org.alias } : {}),
        takenAt: checkpoint.takenAt,
        tier: checkpoint.org.tier,
        annex: kept.annex !== undefined,
      },
      target: {
        organizationId: organizationKey(replay.target.organizationId),
        name: replay.target.name,
      },
      choices: replay.choices,
      summary: {
        ...summary,
        records: {
          ...summary.records,
          toCreate: Math.max(0, summary.records.toCreate - linkedByKey),
          linkedByKey,
        },
      },
      filesLeft: filesLeft.map(({ objectApiName, name }) => ({
        objectApiName,
        ...(name !== undefined ? { name } : {}),
      })),
      ...(storage ? { storage } : {}),
      ...(replay.changedSince ? { changedSince: replay.changedSince } : {}),
      ...(replay.classificationRefused
        ? { classificationRefused: replay.classificationRefused }
        : {}),
      requests: converted.target.requests,
    };
  }

  /**
   * What of `dataset` a load into the org `conn` reaches sends
   * ({@link LoadSent}), its preview and its gate alike: the org's list of
   * its objects, one request, read beside the dataset. Undefined when the
   * org would not list them: every record is counted then.
   */
  private async loadSentOf(
    conn: LimitsTransport,
    dataset: FrozenDataset,
  ): Promise<LoadSent | undefined> {
    let answer: unknown;
    try {
      answer = await conn.request({ method: 'GET', url: '/sobjects' });
    } catch {
      return undefined;
    }
    const listed = listedObjectsSchema.safeParse(answer);
    if (!listed.success) return undefined;
    const takes = new Set(
      listed.data.sobjects
        .filter((object) => object.createable !== false)
        .map((object) => object.name.toLowerCase()),
    );
    return {
      takes: (objectApiName) => takes.has(objectApiName.toLowerCase()),
      byThePlatform: writtenByThePlatformOf(dataset),
    };
  }

  /**
   * The data storage a load's records take against what the target has
   * left, as its gate counts them (`loadStorageRefusal`), and the refusal it
   * would meet past it (`FROZEN_STORAGE_EXCEEDED`), in a replay's words for a
   * replay: said by a preview, its dry run's. A replay's dry run said it and
   * a load's did not, which only its run refused. Undefined when the target
   * would not say.
   */
  private async loadStorageOf(input: {
    conn: LimitsTransport;
    dataset: FrozenDataset;
    /** What of the dataset the load sends ({@link loadSentOf}); every record when absent. */
    sent?: LoadSent;
    purged?: LoadRequestsInput['purged'];
    /** What the target's automation that still runs creates under the records ({@link loadAutomationBytes}). */
    automationBytes?: number;
    targetOrgId: string;
    replay?: boolean;
    /** Said of a pilot, whose `dataset` is its root folder ({@link writtenOf}). */
    pilot?: boolean;
  }): Promise<FrozenLoadStorageInfo | undefined> {
    // Read for the target, as the load's gate reads it: what runs from this
    // machine wrote to it and it has not counted yet is taken off.
    const limits = await readDataStorage(limitsOfOrg(input.conn, input.targetOrgId)).catch(
      () => undefined,
    );
    if (limits === undefined) return undefined;
    const automationBytes = Math.max(0, input.automationBytes ?? 0);
    const over = loadStorageRefusal({
      dataset: input.dataset,
      storage: limits,
      ...(input.sent ? { sent: input.sent } : {}),
      ...(input.purged ? { purged: input.purged } : {}),
      automationBytes,
      target: this.orgNameOf(input.targetOrgId),
      ...(input.replay === true ? { replay: true } : {}),
      ...(input.pilot === true ? { pilot: true } : {}),
    });
    const MB = 1024 * 1024;
    const estimateMB =
      over?.storage.estimateMB ??
      (loadRecordsBytes(input.dataset, input.sent) + automationBytes) / MB;
    return {
      estimateMB,
      ...(automationBytes > 0 ? { automationMB: automationBytes / MB } : {}),
      remainingMB: limits.remainingMB,
      maxMB: limits.maxMB,
      ...(over?.storage.freedMB !== undefined ? { freedMB: over.storage.freedMB } : {}),
      ...(limits.uncountedWrites ? { uncountedWrites: limits.uncountedWrites } : {}),
      ...(over?.storage.roundingMB !== undefined ? { roundingMB: over.storage.roundingMB } : {}),
      ...(input.pilot === true ? { pilot: true as const } : {}),
      ...(over ? { refusal: { code: FROZEN_STORAGE_EXCEEDED, message: over.message } } : {}),
    };
  }

  // ── frozen:select ──────────────────────────────────────────────────────

  private async handleSelect(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenSelectPayloadSchema,
      msg,
      'frozen:select:error',
      this.deps,
    );
    if (!parsed) return;
    const config = this.requireConfig(msg, 'frozen:select:error');
    if (!config) return;

    const operationId = `frozen-select-${this.deps.nextId()}`;
    sendOperationStarted(this.deps, operationId, 'frozen', 'Running coverage-matrix selection');

    /*
     * The selection's stop: its time running out, or a cancel — Live
     * Operations' Cancel, or `execution:abort` with this request's id. Either
     * stops it at its next step and stops waiting on the call in flight; what
     * it decided is kept and answered. It used to run under a timeout that
     * threw it all away: run for real on a large org, ten minutes of probing
     * ended on `frozen:select timed out after 600000ms`, nothing kept, and no
     * word on where it was.
     */
    const description = 'Coverage-matrix selection';
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort('timeout'), SELECT_TIMEOUT_MS);
    let settle: (err?: unknown) => void = () => {};
    const tracked = new Promise<void>((resolve, reject) => {
      settle = (err) => (err === undefined ? resolve() : reject(err));
    });
    // The registry attaches its own handlers; this only prevents an unhandled
    // rejection when no registry has been injected.
    tracked.catch(() => {});
    this.registry?.register(msg.id, 'frozen', description, tracked, abortController);
    this.liveTracker?.register(msg.id, 'frozen', description);
    /** Say a step to the panel, and to Live Operations. */
    const tell = (step: FrozenSelectProgress): void => {
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:select:progress', { ...step }),
      );
      if (step.phase === 'combination' && step.index !== undefined && step.of) {
        this.liveTracker?.updateProgress(
          msg.id,
          Math.round(((step.index - 1) / step.of) * 100),
          step.index - 1,
          step.of,
          step.combinationKey ?? '',
        );
      }
    };

    try {
      const guard = new SasPathGuard();
      const sasDir = await newSasDir(this.resolveSasDir(config), this.deps);
      const conn = await getJsforceConnection(
        parsed.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      // One answer per statement for the selection: the record types every
      // extraction pulls, the standard price book, a parent two candidates
      // share. Copied as handed out, so no extraction changes another's rows.
      const answered = new Map<string, Promise<Record<string, unknown>[]>>();
      const query = async (
        soql: string,
        reads: PagedReads = conn,
      ): Promise<Record<string, unknown>[]> => {
        let rows = answered.get(soql);
        if (!rows) {
          rows = queryAll(reads, soql);
          answered.set(soql, rows);
          rows.catch(() => answered.delete(soql));
        }
        return (await rows).map((row) => ({ ...row }));
      };
      const tokens = await this.loadTokens(sasDir, guard);
      const discoveryOptions = this.discoveryOptions(config);
      // The objects the extractions describe, kept with the graph for the
      // next step's reads.
      const described = new Set<string>();
      const extractor = new FrozenDatasetExtractor({
        query: (soql) => query(soql),
        // Counted in the volume when the dataset takes them; not asked for otherwise.
        ...(config.archivedActivities
          ? { queryArchived: (soql: string) => query(soql, archiveOf(conn)) }
          : {}),
        describeFields: (objectApiName) => {
          described.add(objectApiName);
          return this.describeScopableFields(parsed.sourceOrgId, objectApiName);
        },
        keyPrefixes: () => this.keyPrefixes(parsed.sourceOrgId),
      });
      // One instant for every measure of the selection, so a statement two
      // candidates' extractions share is the same statement.
      const asOf = new Date().toISOString();
      // One graph for the run: it is the root object's, whichever root asks.
      let graphOnce: Promise<StepGraph> | undefined;
      let reached = 0;
      const graphFor = async (rootRecordId: string): Promise<ForgeGraph> => {
        graphOnce ??= this.graphOfStep({
          step: 'select',
          sourceOrgId: parsed.sourceOrgId,
          config,
          sasDir,
          guard,
          rootRecordId,
          signal: abortController.signal,
          // A line every ten objects: a discovery of a large org reaches
          // hundreds, and the panel and the command line said nothing.
          onProgress: (event) => {
            if (event.phase !== 'object') return;
            if (event.discoveredCount - reached < 10 && event.queueRemaining > 0) return;
            reached = event.discoveredCount;
            tell({ phase: 'discovery', objects: event.discoveredCount });
          },
        });
        return withoutExcluded((await graphOnce).graph, config.excludedObjects);
      };
      // Volumetry = real extraction-scope footprint: the probe runs the
      // scope-aware extraction over the retained roots and counts per object.
      // Bounded by the configured budget (default 2 500 records).
      const measureVolumetry = async (rootRecordIds: string[]): Promise<Record<string, number>> => {
        if (rootRecordIds.length === 0) return {};
        const graph = await graphFor(rootRecordIds[0]);
        const extracted = await extractor.extract({
          graph,
          rootObject: config.rootObject,
          rootRecordIds,
          asOf,
          sasDir,
          excludedFields: config.excludedFields,
          // By name as well: an object discovery never reached has no node
          // to leave out, and the extraction would fetch it past the cap.
          excludedObjects: config.excludedObjects,
          archivedActivities: config.archivedActivities,
          tokens,
          guard,
        });
        const measured: Record<string, number> = {};
        for (const objectData of extracted.objects) {
          measured[objectData.objectApiName] = objectData.records.length;
        }
        return measured;
      };
      // Each candidate is judged on its own records, measured the same way.
      const checkHealth = new ScopedDossierHealthChecker(
        measureVolumetry,
        config.expectedObjects ?? [],
      );

      // The type of the field an axis filters on, which says how a probe
      // writes its values: a checkbox's bare, as SOQL takes it.
      const fieldType = async (objectApiName: string, field: string) =>
        (await this.describeObject(parsed.sourceOrgId, objectApiName)).fields.find(
          (f) => f.name.toLowerCase() === field.toLowerCase(),
        )?.type;
      const selector = new CoverageMatrixSelector({
        query,
        checkHealth,
        measureVolumetry,
        fieldType,
      });
      const result = await selector.select(
        {
          rootObject: config.rootObject,
          axes: config.axes,
          edgeCases: config.edgeCases,
          budgetMaxRecords: config.budgetMaxRecords,
          candidatesPerCombination: config.candidatesPerCombination,
          tokens,
        },
        { signal: abortController.signal, onProgress: tell },
      );

      const selectionPath = await writeSelectionToSas(sasDir, result, guard, {
        sourceOrgId: parsed.sourceOrgId,
        rootObject: config.rootObject,
      });
      // A discovery that failed has already said so through every candidate
      // it turned away; the summary just carries no graph. One still running
      // when the selection stopped is not waited for, nor kept.
      const found =
        graphOnce && !result.stopped ? await graphOnce.catch(() => undefined) : undefined;
      if (found?.keep) {
        await found.keep(described).catch((err: unknown) => {
          this.deps.log(`[WARN] frozen: the graph could not be kept in the sas: ${String(err)}`);
        });
      }
      const graph = found ? withoutExcluded(found.graph, config.excludedObjects) : undefined;
      const response = buildResponse(this.deps, msg, 'frozen:select:response', {
        selection: {
          ...toSelectionSummary(
            result,
            selectionPath,
            graph ? graphCoverage(graph, discoveryOptions.maxNodes) : undefined,
          ),
          ...(found ? { discovery: found.origin } : {}),
        },
      });
      this.deps.broker.postToWebview(response);
      sendOperationCompleted(this.deps, operationId, {
        roots: result.roots.length,
        total: result.volumetry.total,
        ...(result.stopped ? { stopped: result.stopped.reason } : {}),
      });
      if (result.stopped?.reason === 'cancelled') this.liveTracker?.cancel(msg.id);
      else this.liveTracker?.complete(msg.id);
      settle();
    } catch (err: unknown) {
      this.liveTracker?.fail(msg.id, extractErrorMessage(err));
      settle(err);
      sendHandlerError(this.deps, 'frozen:select', 'frozen:select:error', msg, err, {
        code: this.errorCodeFor(err, 'SELECT_ERROR'),
        retryable: err instanceof TimeoutError,
        extraPayload: this.errorDetailOf(err),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  // ── frozen:extract ─────────────────────────────────────────────────────

  private async handleExtract(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenExtractPayloadSchema,
      msg,
      'frozen:extract:error',
      this.deps,
    );
    if (!parsed) return;
    const config = this.requireConfig(msg, 'frozen:extract:error');
    if (!config) return;

    const operationId = `frozen-extract-${this.deps.nextId()}`;
    sendOperationStarted(this.deps, operationId, 'frozen', 'Extracting + pseudonymizing dataset');

    try {
      const guard = new SasPathGuard();
      const sasDir = await newSasDir(this.resolveSasDir(config), this.deps);
      const datasetDir = newDatasetDir(this.resolveDatasetDir(config), this.deps);
      // The salt kept, or — the first time, in the editor — one made and kept
      // from now on: never a second one beside it, or the same records would
      // get other pseudonyms. Where none is kept and none can be (the command
      // line), MissingSaltError says how to give it.
      const salt = await this.saltKeeper.forExtraction();
      const pseudonymizer = new DeterministicPseudonymizer(salt.salt);
      if (salt.created) this.sayTheSaltWasMade(pseudonymizer.saltFingerprint);

      if (!(await pathExists(path.join(sasDir, SELECTION_FILE_NAME)))) {
        sendHandlerError(
          this.deps,
          'frozen:extract',
          'frozen:extract:error',
          msg,
          new Error(
            `No selection found in ${sasDir} — run the coverage-matrix selection first ` +
              '(frozen:select).',
          ),
          { code: 'SELECTION_MISSING' },
        );
        return;
      }
      const selection = await this.selectionFor(parsed.sourceOrgId, config, sasDir, guard);
      const rootRecordIds = selection.roots.map((r) => r.rootRecordId);
      if (rootRecordIds.length === 0) {
        sendHandlerError(
          this.deps,
          'frozen:extract',
          'frozen:extract:error',
          msg,
          new Error(
            'The last selection kept no root: every combination was uncovered, and the ' +
              'selection says why for each. Adjust the axes or the expected objects, then ' +
              'run the selection again.',
          ),
          { code: 'SELECTION_EMPTY' },
        );
        return;
      }
      const tokens = await this.loadTokens(sasDir, guard);
      const rulesPath = this.resolveRulesPath(config);
      if (!(await pathExists(rulesPath))) {
        // The smallest file there is, and what it does, as the panel's Create
        // rules file writes it: from the command line, the refusal named no
        // form of it, and what to write was found by trial.
        throw new RulesFileMissingError(
          rulesPath,
          `Pseudonymization rules file not found at ${rulesPath} — it is the source of truth ` +
            '(object.field → generator). Create it, or set rulesFilePath in the configuration. ' +
            `The smallest is ${JSON.stringify(EMPTY_RULES_FILE)}: with no rule, the extraction ` +
            "clears every field, the platform's own words aside, then lists what it kept without " +
            'a rule and the required fields it left empty, which a load asks a value for.',
        );
      }
      const rules = parsePseudonymRules(JSON.parse(await fs.readFile(rulesPath, 'utf8')));

      const conn = await getJsforceConnection(
        parsed.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const discoveryOptions = this.discoveryOptions(config);
      // The selection's graph, when it kept one the source still matches.
      const found = await this.graphOfStep({
        step: 'extract',
        sourceOrgId: parsed.sourceOrgId,
        config,
        sasDir,
        guard,
        rootRecordId: rootRecordIds[0],
      });
      const graph = withoutExcluded(found.graph, config.excludedObjects);
      const described = new Set<string>();
      // Its time out, the extraction stops at its next read: left to run,
      // it went on reading the source for a step already answered.
      let extractSignal: AbortSignal | undefined;
      const query = (reads: PagedReads) => (soql: string) =>
        extractSignal?.aborted
          ? Promise.reject(new Error('The extraction ran out of time and stopped.'))
          : queryAll(reads, soql);
      const extractor = new FrozenDatasetExtractor({
        query: query(conn),
        queryArchived: query(archiveOf(conn)),
        describeFields: (objectApiName) => {
          described.add(objectApiName);
          return this.describeScopableFields(parsed.sourceOrgId, objectApiName);
        },
        keyPrefixes: () => this.keyPrefixes(parsed.sourceOrgId),
      });

      const author = parsed.author ?? 'sandforge';
      const datasetVersion = config.datasetVersion ?? DEFAULT_DATASET_VERSION;

      const { extracted, frozen, report, requiredLeftEmpty, keptUnruled, proposedCleared } =
        await new TimeoutManager(EXTRACT_TIMEOUT_MS).withTimeout(
          'frozen:extract',
          async (signal) => {
            extractSignal = signal;
            const extracted = await extractor.extract({
              graph,
              rootObject: config.rootObject,
              rootRecordIds,
              asOf: new Date().toISOString(),
              sasDir,
              excludedFields: config.excludedFields,
              excludedObjects: config.excludedObjects,
              archivedActivities: config.archivedActivities,
              tokens,
              guard,
            });
            extracted.people = await peopleOfADataset(extracted, rules, {
              describe: (name) => this.describeScopableFields(parsed.sourceOrgId, name),
              query: query(conn),
              stopped: () => signal.aborted,
            });
            // The rules with what the source's describes tell them: a
            // restricted picklist's value is a word of the schema, kept — but
            // for one the personal data detector names, a gender or a religion.
            const schema = await this.ruleSchemaOf(parsed.sourceOrgId, extracted.objects);
            const effective = withSchemaDefaults(
              rules,
              schema,
              this.deps.infraServices?.piiDetector ?? new PIIDetector(),
            );
            const textsCut = new TextsCutShort();
            const frozen = new FrozenDatasetAnonymizer().anonymize({
              extracted,
              rules: effective,
              pseudonymizer,
              datasetVersion,
              schema,
              textsCut,
            });
            const report = new NonReidentificationControl().run(extracted, frozen, effective, {
              author,
              pseudonymizer,
            });
            return {
              extracted,
              frozen,
              report,
              requiredLeftEmpty: requiredFieldsLeftEmpty(extracted, effective, schema),
              keptUnruled: {
                ...unruledCoverage(extracted, effective),
                ...clearedCoverage(extracted, frozen, effective, schema),
                ...textsCutCoverage(textsCut),
              },
              proposedCleared: proposedKeepsHeld(extracted, effective),
            };
          },
        );
      const rootsNotRead = rootsNotReadOf(rootRecordIds, config.rootObject, extracted.objects);
      if (requiredLeftEmpty.length > 0) {
        this.deps.log(
          `[WARN] frozen: the rules leave ${requiredLeftEmpty.length} required field(s) empty, which ` +
            `a load gives (picklist) or asks (any other) a value: ${requiredLeftEmpty.join(', ')}`,
        );
      }
      // Discovered here, the graph is kept for the next extraction, whatever
      // the control says of the rules.
      if (found.keep) {
        await found.keep(described).catch((err: unknown) => {
          this.deps.log(`[WARN] frozen: the graph could not be kept in the sas: ${String(err)}`);
        });
      }

      // The 4-point gate result is ALWAYS surfaced (PASS or FAIL).
      const controlMsg = buildResponse(this.deps, msg, 'frozen:control:result', {
        report: sanitizeControlReport(report),
      });
      this.deps.broker.postToWebview(controlMsg);

      if (!report.passed) {
        // A FAIL means nothing is written, hence nothing versioned.
        sendHandlerError(
          this.deps,
          'frozen:extract',
          'frozen:extract:error',
          msg,
          new Error(controlRefusalOf(report, rules)),
          { code: 'CONTROL_FAILED' },
        );
        return;
      }
      // Who the source was read as, said with the dataset it holds.
      const readAs = await readAsNoted(conn, this.orgNameOf(parsed.sourceOrgId), (line) =>
        this.deps.log(`[INFO] frozen: ${line}`),
      );

      // What the dataset holds — not what was read: an object left out for
      // its files is named in the coverage, not counted as frozen.
      const measured: Record<string, number> = {};
      for (const objectData of frozen.objects) {
        measured[objectData.objectApiName] = objectData.records.length;
      }
      const org = this.deps.orgManager.getOrg(parsed.sourceOrgId);
      const manifest = buildFrozenManifest({
        version: datasetVersion,
        source: {
          orgId: parsed.sourceOrgId,
          orgAlias: org?.alias,
          decisionDate: selection.selectedAt,
        },
        saltFingerprint: pseudonymizer.saltFingerprint,
        rulesVersion: rules.rulesVersion,
        volumetry: {
          budgetMax: selection.volumetry.budgetMax,
          measured,
          measuredAt: new Date().toISOString(),
        },
        nonReidentification: report,
        author,
        coverage: {
          ...graphCoverage(graph, discoveryOptions.maxNodes),
          unboundedObjects: extracted.unboundedObjects,
          filesLeftOut: frozen.filesLeftOut ?? [],
          ...(rootsNotRead ? { rootsNotRead } : {}),
          // What the dataset does not hold because no load could write it: a
          // tracked change, and what cannot go in without one.
          ...((extracted.leftToThePlatform ?? []).length > 0
            ? { leftToThePlatform: leftToThePlatformCoverage(extracted.leftToThePlatform ?? []) }
            : {}),
          // What it holds and cannot load as it is, for an object the
          // configuration leaves out.
          ...(extracted.exclusionCosts ? { exclusionCosts: extracted.exclusionCosts } : {}),
          ...(extracted.rowsOfDrafts ? { rowsOfDrafts: extracted.rowsOfDrafts } : {}),
          // What the rules leave empty that the source requires, said now
          // rather than at the load that would ask for it.
          ...(requiredLeftEmpty.length > 0 ? { requiredLeftEmpty } : {}),
          // What went in clear text with no rule saying so, the platform's own
          // words, what those fields held that is no such word, emptied, and
          // the fields emptied for want of a rule. And the texts cut to the
          // length of their field.
          ...keptUnruled,
          // What a draft proposed keeping that no one approved: cleared, said
          // rather than left for the dataset's empty amounts to tell.
          ...(proposedCleared.length > 0 ? { proposedKeepsCleared: proposedCleared } : {}),
          // What the dataset does not hold, read masked: encrypted fields the
          // source's user may not view in clear. Written when it names none
          // too: a manifest without it was written before the extraction left
          // them out, and a load of it leaves out the fields the target
          // encrypts unless told to write them.
          encryptedNotKept: extracted.encryptedNotKept ?? [],
          ...(extracted.encryptedUnread ? { encryptedUnread: extracted.encryptedUnread } : {}),
          ...(extracted.hiddenNames ? { hiddenNames: extracted.hiddenNames } : {}),
          ...(extracted.people?.notRead.length ? { peopleNotRead: extracted.people.notRead } : {}),
          ...(extracted.archivedActivities
            ? { archivedActivities: extracted.archivedActivities }
            : {}),
        },
      });

      const writeResult = await new FrozenDatasetWriter(guard).write(
        datasetDir,
        frozen,
        manifest,
        report,
      );
      const response = buildResponse(this.deps, msg, 'frozen:extract:response', {
        datasetDir: writeResult.dir,
        files: writeResult.files,
        recordCount: datasetRecordCount(frozen),
        manifest: toManifestInfo(manifest),
        discovery: found.origin,
        readAs,
      });
      this.deps.broker.postToWebview(response);
      sendOperationCompleted(this.deps, operationId, {
        records: datasetRecordCount(frozen),
        version: manifest.version,
      });
    } catch (err: unknown) {
      // Out of time, the extraction would run out of time again: it reads
      // every record of the roots the selection kept, the same ones. Said
      // "try it again", it was tried again, to the same end. Its code says
      // the way through, a smaller selection, and how long it was given.
      const timedOut = err instanceof TimeoutError;
      const said = timedOut
        ? new Error(
            `The extraction ran out of its ${EXTRACT_TIMEOUT_MS / 60_000} minutes and stopped, and ` +
              'nothing was written: it reads every record of the roots the selection kept, so run ' +
              'again it would stop again. Keep fewer roots: lower the budget in the ' +
              'configuration, or narrow the axes, then run the selection and the extraction again.',
          )
        : err;
      sendHandlerError(this.deps, 'frozen:extract', 'frozen:extract:error', msg, said, {
        code: timedOut ? EXTRACT_TIMEOUT : this.errorCodeFor(err, 'EXTRACT_ERROR'),
        retryable: false,
        extraPayload: timedOut ? { minutes: EXTRACT_TIMEOUT_MS / 60_000 } : this.errorDetailOf(err),
      });
    }
  }

  // ── frozen:rules:clear ─────────────────────────────────────────────────

  /**
   * Write a `clear` rule into the rules file for each field the panel names:
   * the fields an extraction kept in clear text without a rule, which its
   * result lists for review. The dataset already written keeps them as it
   * holds them; the next extraction clears them.
   *
   * The panel only showed what a dataset kept without a rule in its manifest
   * and on the command line, and clearing one meant editing the rules file by
   * hand. The file is written whole once its new content is complete, so an
   * interrupted write leaves the rules as they were.
   */
  private async handleRulesClear(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenRulesClearPayloadSchema,
      msg,
      'frozen:rules:clear:error',
      this.deps,
    );
    if (!parsed) return;
    const config = this.requireConfig(msg, 'frozen:rules:clear:error');
    if (!config) return;
    try {
      const rulesPath = this.resolveRulesPath(config);
      if (!(await pathExists(rulesPath))) {
        throw new RulesFileMissingError(
          rulesPath,
          `Pseudonymization rules file not found at ${rulesPath} — nothing was written. Create ` +
            'it, or set rulesFilePath in the configuration.',
        );
      }
      const result = withFieldsCleared(
        JSON.parse(await fs.readFile(rulesPath, 'utf8')),
        parsed.fields,
      );
      if (result.cleared.length > 0) {
        const pending = `${rulesPath}.${process.pid}.writing`;
        await fs.writeFile(pending, `${JSON.stringify(result.payload, null, 2)}\n`, 'utf8');
        await fs.rename(pending, rulesPath);
        this.deps.log(
          `[INFO] frozen: ${result.cleared.length} field(s) given a clear rule in ${rulesPath} ` +
            `(rules ${result.rulesVersion}): ${result.cleared.join(', ')}`,
        );
      }
      const response = buildResponse(this.deps, msg, 'frozen:rules:clear:response', {
        rulesPath,
        rulesVersion: result.rulesVersion,
        cleared: result.cleared,
        alreadyRuled: result.alreadyRuled,
      });
      this.deps.broker.postToWebview(response);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'frozen:rules:clear', 'frozen:rules:clear:error', msg, err, {
        code: this.errorCodeFor(err, 'RULES_CLEAR_ERROR'),
        extraPayload: this.errorDetailOf(err),
      });
    }
  }

  // ── frozen:rules:create ────────────────────────────────────────────────

  /**
   * Write the empty rules file where the extraction reads it, and open it.
   *
   * An extraction is refused without the file, and nothing in the panel made
   * one or said what it holds: a first-time user was stuck after the
   * selection. Empty is valid and safe — every field without a rule is
   * cleared, and the extraction's result then lists what it kept without a
   * rule for review. A file already there is never written over, whatever it
   * holds: it is opened as it is.
   */
  private async handleRulesCreate(msg: InboundRequest): Promise<void> {
    const rulesPath = this.resolveRulesPath(this.loadConfig());
    let created = false;
    try {
      await makeFolderOf(rulesPath, this.resolveSasDir(this.loadConfig()));
      try {
        // `wx`: the write fails rather than replace a file that is there.
        await fs.writeFile(rulesPath, serializePseudonymRules(EMPTY_RULES_FILE), {
          encoding: 'utf8',
          flag: 'wx',
        });
        created = true;
        this.deps.log(`[INFO] frozen: empty rules file written at ${rulesPath}`);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        // Something is there: a file is left as it is, anything else is no rules file.
        if (!(await fs.stat(rulesPath)).isFile()) {
          throw new Error(`${rulesPath} is not a file: no rules file can be written there.`);
        }
      }
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'frozen:rules:create', 'frozen:rules:create:error', msg, err, {
        code: 'RULES_CREATE_ERROR',
      });
      return;
    }
    let opened = false;
    try {
      await this.openInEditor(rulesPath);
      opened = true;
    } catch (err: unknown) {
      // Written is what was asked: an editor that would not open it leaves
      // the file where the line on the page names it.
      this.deps.log(`[WARN] frozen: rules file not opened: ${extractErrorMessage(err)}`);
    }
    this.deps.broker.postToWebview(
      buildResponse(this.deps, msg, 'frozen:rules:create:response', { rulesPath, created, opened }),
    );
  }

  // ── frozen:rules:draft ─────────────────────────────────────────────────

  /**
   * Draft a rule for each field of the objects the selection's graph reaches
   * into the rules file — from the source's classification, the personal data
   * detector and the fields' types, nothing of what the records hold — every
   * rule the file holds kept as declared (`rulesDraft`).
   *
   * The graph is the selection's, as the extraction finds it: the rules are
   * for the objects it reads. The file is written whole once its new content
   * is complete, so an interrupted write leaves the rules as they were.
   */
  private async handleRulesDraft(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenRulesDraftPayloadSchema,
      msg,
      'frozen:rules:draft:error',
      this.deps,
    );
    if (!parsed) return;
    const config = this.requireConfig(msg, 'frozen:rules:draft:error');
    if (!config) return;
    const refuse = (code: string, message: string): void =>
      sendHandlerError(this.deps, msg.type, 'frozen:rules:draft:error', msg, new Error(message), {
        code,
      });
    try {
      const guard = new SasPathGuard();
      const sasDir = guard.assertOutsideRepo(this.resolveSasDir(config));
      if (!(await pathExists(path.join(sasDir, SELECTION_FILE_NAME)))) {
        refuse(
          'SELECTION_MISSING',
          `No selection found in ${sasDir}: the rules are drafted for the objects the ` +
            "selection's graph reaches. Run the selection first.",
        );
        return;
      }
      const selection = await this.selectionFor(parsed.sourceOrgId, config, sasDir, guard);
      const root = selection.roots[0]?.rootRecordId;
      if (root === undefined) {
        refuse(
          'SELECTION_EMPTY',
          'The last selection kept no root, so it reaches no object to draft rules for. ' +
            'Adjust the axes or the expected objects, then run the selection again.',
        );
        return;
      }
      const found = await this.graphOfStep({
        step: 'extract',
        sourceOrgId: parsed.sourceOrgId,
        config,
        sasDir,
        guard,
        rootRecordId: root,
      });
      const objects = withoutExcluded(found.graph, config.excludedObjects)
        .nodes.filter((node) => node.included)
        .map((node) => node.objectApiName);
      const read = await this.readDraftOf(parsed.sourceOrgId, objects);
      const draft = draftRules(read.objects, this.detector(), config.excludedFields);
      const rulesPath = this.resolveRulesPath(config);
      const existing = (await pathExists(rulesPath))
        ? (JSON.parse(await fs.readFile(rulesPath, 'utf8')) as unknown)
        : undefined;
      const drafted = withDraftRules(existing, draft);
      if (drafted.created || drafted.added.length > 0) {
        await this.writeRules(rulesPath, drafted.payload);
      }
      const addedByBasis: Record<string, number> = {};
      for (const key of drafted.added) {
        const basis = draft.rules.get(key)?.basis ?? 'other';
        addedByBasis[basis] = (addedByBasis[basis] ?? 0) + 1;
      }
      this.deps.log(
        `[INFO] frozen: ${drafted.added.length} rule(s) drafted from the org into ${rulesPath} ` +
          `(rules ${drafted.rulesVersion}), ${drafted.alreadyRuled.length} left as declared`,
      );
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:rules:draft:response', {
          rulesPath,
          rulesVersion: drafted.rulesVersion,
          created: drafted.created,
          objects: objects.length,
          addedByBasis,
          proposedKeep: drafted.added.filter((key) => draft.rules.get(key)?.proposed === 'keep'),
          alreadyRuled: drafted.alreadyRuled.length,
          keptButPersonal: drafted.keptButPersonal,
          ...(drafted.personObjects.length > 0 ? { personObjects: drafted.personObjects } : {}),
          unread: draft.refused,
          toolingRequests: read.toolingRequests,
        }),
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, msg.type, 'frozen:rules:draft:error', msg, err, {
        code: this.rulesErrorCode(err, 'RULES_DRAFT_ERROR'),
        extraPayload: this.errorDetailOf(err),
      });
    }
  }

  // ── frozen:rules:approve ───────────────────────────────────────────────

  /**
   * Approve keeping the fields named whose keep a draft proposed — every one
   * when none is named — each the source's reading, done again now, still
   * proposes keeping: never a field it classifies or the detector names, nor
   * one of an object it would not say all of. Written with who and when.
   */
  private async handleRulesApprove(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenRulesApprovePayloadSchema,
      msg,
      'frozen:rules:approve:error',
      this.deps,
    );
    if (!parsed) return;
    const config = this.requireConfig(msg, 'frozen:rules:approve:error');
    if (!config) return;
    try {
      const rulesPath = this.resolveRulesPath(config);
      if (!(await pathExists(rulesPath))) {
        throw new RulesFileMissingError(
          rulesPath,
          `Pseudonymization rules file not found at ${rulesPath}: nothing was approved. Draft ` +
            'the rules from the org first.',
        );
      }
      const payload = JSON.parse(await fs.readFile(rulesPath, 'utf8')) as unknown;
      const pending = pendingKeepOf(parsePseudonymRules(payload));
      const asked = (parsed.fields ?? pending).filter((key) => pending.includes(key));
      const objects = [...new Set(asked.map((key) => key.slice(0, key.indexOf('.'))))];
      // Read again now: what the org classifies may have changed since the draft.
      const draft = draftRules(
        (await this.readDraftOf(parsed.sourceOrgId, objects)).objects,
        this.detector(),
        config.excludedFields,
      );
      const approvedBy = parsed.approvedBy ?? (currentUserName() || 'unknown');
      const approvedAt = new Date().toISOString();
      const result = withKeepApproved(
        payload,
        parsed.fields,
        (key) => approvalReadingOf(draft, key),
        { by: approvedBy, at: approvedAt },
      );
      if (result.approved.length > 0) {
        await this.writeRules(rulesPath, result.payload);
        this.deps.log(
          `[INFO] frozen: ${result.approved.length} proposed keep(s) approved by ${approvedBy} ` +
            `in ${rulesPath} (rules ${result.rulesVersion})`,
        );
      }
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:rules:approve:response', {
          rulesPath,
          rulesVersion: result.rulesVersion,
          approvedBy,
          approvedAt,
          approved: result.approved,
          personal: result.personal,
          unread: result.unread,
          notProposed: result.notProposed,
          notPending: result.notPending,
        }),
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, msg.type, 'frozen:rules:approve:error', msg, err, {
        code: this.rulesErrorCode(err, 'RULES_APPROVE_ERROR'),
        extraPayload: this.errorDetailOf(err),
      });
    }
  }

  /** What a draft reads of the source: each object's describe, kept by the session, and its classification. */
  private async readDraftOf(
    sourceOrgId: string,
    objects: readonly string[],
  ): Promise<Awaited<ReturnType<typeof readDraftObjects>>> {
    const conn = await getJsforceConnection(
      sourceOrgId,
      this.deps.orgRegistry,
      this.deps.orgManager,
    );
    return readDraftObjects(
      {
        describe: async (objectApiName) =>
          (await this.describeObject(sourceOrgId, objectApiName)).fields,
        classify: (names) => readOrgClassification(toolingReadOf(conn), names),
      },
      objects,
    );
  }

  /** The personal data detector the session runs. */
  private detector(): PIIDetector {
    return this.deps.infraServices?.piiDetector ?? new PIIDetector();
  }

  /** Write the rules file whole once its content is complete: an interrupted write leaves it as it was. */
  private async writeRules(rulesPath: string, payload: Record<string, unknown>): Promise<void> {
    await makeFolderOf(rulesPath, this.resolveSasDir(this.loadConfig()));
    const pending = `${rulesPath}.${process.pid}.writing`;
    await fs.writeFile(pending, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await fs.rename(pending, rulesPath);
  }

  /** The code of a draft's or an approval's error: a file that is no rules file has its own. */
  private rulesErrorCode(err: unknown, fallback: string): string {
    if (err instanceof RulesFileError || err instanceof SyntaxError) return 'RULES_INVALID';
    return this.errorCodeFor(err, fallback);
  }

  /**
   * The tier a load, its preview and its removal take the target for: the one
   * every guard takes it for (`guardTierOf`). A Developer Edition org says
   * IsSandbox false while it holds nobody's business: Forge cloned into one,
   * and the load refused it as production, leaving those with no sandbox of
   * their own nowhere to load a dataset. A production org of any other
   * edition, or of an edition not known, stays production, and every guard of
   * the load refuses it.
   */
  private targetTier(orgId: string): SafetyTier {
    const org = this.deps.orgManager.getOrg(orgId);
    return guardTierOf(org);
  }

  // ── frozen:load ────────────────────────────────────────────────────────

  /**
   * A load, held under the id of its request from the moment it is asked:
   * a Cancel sent before it is listed — while a replay's checkpoint is read,
   * or a reload reads what a removal of the loads it replaces would do — is
   * taken, and the load writes nothing ({@link runLoad}). Answered "Operation
   * not found", such a Cancel, or the command line's Ctrl-C, left the load to
   * write all the same.
   */
  private async handleLoad(msg: InboundRequest): Promise<void> {
    const pending = this.registry?.holdUntilStart(msg.id);
    try {
      await this.runLoad(msg, pending);
    } finally {
      pending?.release();
    }
  }

  private async runLoad(msg: InboundRequest, pending: PendingStart | undefined): Promise<void> {
    const parsed = validatePayload(frozenLoadPayloadSchema, msg, 'frozen:load:error', this.deps);
    if (!parsed) return;
    // A replay refused before it started — its checkpoint, its target, the
    // data it holds — is recorded as one a check of its own stopped.
    const source = await this.sourceOf(msg, parsed, 'frozen:load:error', 'load', (code) =>
      recordWriteRun(this.deps, {
        action: 'checkpoint_replay',
        module: 'checkpoint',
        operationId: msg.id,
        orgId: parsed.targetOrgId,
        outcome: 'stopped',
        code,
      }),
    );
    if (!source) return;
    const { config } = source;
    const audited = auditedAs(source);
    const replay = source.replay;
    const productionGuard = this.deps.infraServices?.productionGuard;
    if (!productionGuard) {
      // No run was minted: the request's id stands in, as for a guard refusal.
      recordWriteRun(this.deps, {
        ...audited,
        operationId: msg.id,
        orgId: parsed.targetOrgId,
        outcome: 'stopped',
        code: PRODUCTION_GUARD_MISSING.code,
      });
      sendHandlerError(
        this.deps,
        'frozen:load',
        'frozen:load:error',
        msg,
        new Error(PRODUCTION_GUARD_MISSING.message),
        { code: PRODUCTION_GUARD_MISSING.code },
      );
      return;
    }
    // A reload takes the loads before it back whole, or does not start:
    // nothing purged, nothing inserted. Refused so, it is recorded as a load
    // a check of its own stopped before it started; so is any load while an
    // earlier load of its sas into the org holds a call nothing settled,
    // before the replace is read (`earlierLoadOpenBefore`).
    const replaced =
      (await earlierLoadOpenBefore(
        () => source.mappingStore(new SasPathGuard()),
        this.orgNameOf(parsed.targetOrgId),
        {
          read: (open) =>
            this.readLoadJobs(source.mappingStore(new SasPathGuard()), parsed.targetOrgId, open),
          reload: parsed.reload === true,
        },
      )) ?? (await this.replaceRefusal(parsed, source));
    const notReplaced = replaced && 'error' in replaced ? replaced : undefined;
    /** What the purge takes along that came with the loads' records: said with it. */
    const purgeTakesAlong = replaced && 'cameAlong' in replaced ? replaced.cameAlong : undefined;
    if (notReplaced) {
      const earlierOpen = notReplaced.code === FROZEN_EARLIER_LOAD_OPEN;
      if (earlierOpen || notReplaced.code === REPLACE_LEAVES_RECORDS) {
        recordWriteRun(this.deps, {
          ...audited,
          operationId: msg.id,
          orgId: parsed.targetOrgId,
          outcome: 'stopped',
          code: notReplaced.code,
        });
      }
      sendHandlerError(this.deps, 'frozen:load', 'frozen:load:error', msg, notReplaced.error, {
        code: notReplaced.code,
        retryable: notReplaced.retryable,
        extraPayload: { written: 0, ...leavesSaid(notReplaced) },
      });
      return;
    }

    // The id of the request that started it, as Sync's runs use theirs: the
    // page knows it, and its Cancel reaches the registry's controller below,
    // as Live Operations' does. Minted here, it was an id the page never saw,
    // and the Load tab could not stop the load it started.
    const operationId = msg.id;
    const description = replay
      ? `Replaying checkpoint '${replay.checkpoint?.checkpoint.name ?? ''}'`
      : parsed.pilot
        ? 'Pilot load (one root folder)'
        : 'Loading frozen dataset';
    sendOperationStarted(this.deps, operationId, audited.module, description, {
      action: audited.action,
      orgId: parsed.targetOrgId,
    });
    // Listed in Live Operations while it runs, where Cancel reaches the
    // registry's controller below, as a Sync or a Seed run is.
    this.liveTracker?.register(operationId, audited.module, description);
    /** Whether the load's end was posted: the verification chained after it cannot post another. */
    let ended = false;
    /** Whether the verification chained after it runs: its steps are no step of the load's in Live Operations. */
    let verifying = false;

    // A throwaway `new AbortController()` was handed to BulkDataWriter, so its
    // signal could never fire and the load was never registered —
    // execution:abort answered "Operation not found" and the write continued.
    const abortController = new AbortController();
    let settle: (err?: unknown) => void = () => {};
    const tracked = new Promise<void>((resolve, reject) => {
      settle = (err) => (err === undefined ? resolve() : reject(err));
    });
    // The registry attaches its own handlers; this only prevents an unhandled
    // rejection when no registry has been injected.
    tracked.catch(() => {});
    this.registry?.register(operationId, audited.module, description, tracked, abortController);
    // Cancelled before it was listed: stopped before anything is read or taken for it.
    if (pending?.signal.aborted) abortController.abort();
    /**
     * Stop a load its Cancel reached before its first write — as it read the
     * target, judged its emails, its requests, its storage, or took its
     * checkpoint —: nothing assigned, nothing written, and it ends as a load
     * cancelled before it created or purged a record. Read only at its first
     * write, a load cancelled during its gates went on, and its mute
     * assigned the bypass set to the user it writes as.
     */
    const stopIfCancelled = (): void => {
      if (!abortController.signal.aborted) return;
      throw new FrozenLoadCancelledError(
        {
          perObject: [],
          placeholders: [],
          purge: { deleted: {}, deactivated: {}, failures: [] },
        },
        false,
      );
    };

    // Throttle load progress events to ~10/s (same rationale as forge).
    const throttledProgress = throttleProgress((event: FrozenLoadProgressEvent) => {
      const progressMsg = buildResponse(this.deps, msg, 'frozen:load:progress', { ...event });
      this.deps.broker.postToWebview(progressMsg);
      // The loader counts its progress in phases, not in records: the list
      // shows its share done and its step, and no record count.
      if (!ended && !verifying) {
        this.liveTracker?.updateProgress(operationId, event.progress, 0, 0, event.message);
      }
    }, 100);

    /** The most telling of the guard's decisions, one per DML batch. */
    let guardDecision: GuardDecision | undefined;
    /** Whether a batch went through: a refusal after one no longer stopped a run that wrote nothing. */
    let batchLetThrough = false;
    /** The load is recorded once: the verification chained after it can still fail. */
    let recorded = false;
    /** What the dataset is called in its lineage, once its manifest is read. */
    let datasetLabel: string | undefined;
    /** When the load began, on this machine's clock: the start of its span for another sas's sweep. */
    const startedAt = new Date().toISOString();
    /** The mark of the sas it writes to, once resolved (`sasMarkOf`). */
    let sasMark: string | undefined;
    /** When the target dated its last write, once its mapping keeps it (`lastWriteOfLoad`). */
    let lastWriteAt: string | undefined;
    /** What its gate made of the emails of what still runs, once judged. */
    let emailsJudged: LoadEmails | undefined;
    /** What the target runs as it writes, which it was told to write through, once asked. */
    let automationJudged: FrozenLoadAutomationInfo | undefined;
    /** What its gate made of the API requests it takes of the target, once judged. */
    let apiJudged: FrozenLoadApiRequests | undefined;
    let writers: LoadWriters | undefined;
    const recordLoad = (
      outcome: AuditOutcome,
      written?: LoadWritten,
      carried?: Record<string, number>,
      code?: string,
    ): void => {
      if (recorded) return;
      recorded = true;
      // A load that wrote is a run of the window of another sas's loads into
      // the org: marked with its sas and dated from its start, the sweep of
      // those loads tells it from their own (`otherSasRunsOf`).
      const marked = outcome !== 'stopped' && sasMark !== undefined;
      // What the org said of the emails, and that they went with the accord,
      // as a seed's or a sync's entry says it.
      const emailsSaid = emailsJudged
        ? runEmailsDetailsOf(
            runEmailsSaidOf(
              emailsJudged.run.gate,
              emailsJudged.info.accepted && emailsJudged.info.verdict === 'asks',
            ).emails,
          )
        : {};
      // A replay says what its checkpoint's org was, whether it masked, and
      // the declaration that lifted a refusal on the person's word alone.
      const replaySaid =
        replay?.checkpoint && replay.choices
          ? {
              replayCheckpoint: replay.checkpoint.checkpoint.checkpointId,
              ...replayAuditDetails(replay.checkpoint.checkpoint, replay.choices, replay.target),
              ...replaySinceAudit(replay.changedSince),
              // Into a sandbox marked Staging, on the name the person typed.
              ...(replay.stagingReplay ? { replayIntoStaging: true } : {}),
            }
          : {};
      const details = {
        ...(marked ? { sas: sasMark, startedAt, ...(lastWriteAt ? { lastWriteAt } : {}) } : {}),
        ...emailsSaid,
        ...replaySaid,
        ...(written ? frozenContactPointsAudit(written) : {}),
      };
      recordWriteRun(this.deps, {
        ...audited,
        operationId,
        orgId: parsed.targetOrgId,
        outcome,
        guard: guardDecision,
        objects: written && frozenAuditObjects(written),
        source: { origin: replay ? 'checkpoint' : 'dataset', label: datasetLabel },
        carried,
        ...(code ? { code } : {}),
        ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
        ...(checkpoint?.state === 'taken' ? { checkpointId: checkpoint.checkpointId } : {}),
        ...(Object.keys(details).length > 0 ? { details } : {}),
      });
    };
    /** What the load muted of the target's automation, when it was asked to. */
    let mutedAutomation: MutedAutomation | undefined;
    /** The checkpoint the load took before its lease and its first write, when asked. */
    let taken: RunCheckpointTaken | undefined;
    /** What became of it once the load ended: kept when it wrote, deleted when it wrote none. */
    let checkpoint: RunCheckpointInfo | undefined;
    /** Whether the loader had the load: what it wrote is said only by what it reports. */
    let loadStarted = false;
    /** Whether the loader answered with its report: an error after it is of a load that ran through. */
    let reported = false;
    /** Whether the mute's lease was taken: a load that ends on an error says what it did. */
    let leaseTaken = false;
    /** The sweep asked with a reload, one per load it replaces: see `reloadSweepsOf`. */
    let sweeps: SweepOfALoad[] = [];

    try {
      stopIfCancelled();
      const guard = new SasPathGuard();
      const sasDir = await newSasDir(source.sasDir(guard), this.deps, { replay });
      sasMark = sasMarkOf(sasDir);
      const { dataset, manifest, datasetDir, label } = await source.read(guard);
      datasetLabel = label;

      // The first entry guard before anything is read of the target: an org
      // no load goes into, a production one first, was asked what it runs.
      const orgTier = this.targetTier(parsed.targetOrgId);
      gateLoadTier(
        {
          orgId: parsed.targetOrgId,
          orgName: this.orgNameOf(parsed.targetOrgId),
          orgTier,
          ...(replay?.stagingReplay ? { stagingReplay: true } : {}),
        },
        throttledProgress,
      );
      const orgAccess = this.buildTargetOrgAccess();
      const conn = await getJsforceConnection(
        parsed.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const robustnessConfig = robustnessConfigOf(this.deps);
      // A call a limit of the target's automation refuses goes again smaller, within its gate.
      writers = loadWriters({
        connection: conn,
        orgId: parsed.targetOrgId,
        threshold: robustnessConfig.bulk.threshold,
        bulkManager: bulkManagerOf(this.deps),
        retryConfig: robustnessConfig.retry,
        signal: abortController.signal,
        log: (message) => this.deps.log(message),
      });
      // When no mock detection is configured the guard is explicitly
      // disabled (status surfaces mockDetectionConfigured=false) — the
      // remediation is always a config deploy, never a DML on the source.
      const mockDetector = config.mockDetection
        ? new CustomMetadataCalloutMockDetector(orgAccess, config.mockDetection)
        : { areCalloutsMocked: async (): Promise<boolean> => true };
      const mappingStore = source.mappingStore(guard);
      const targetClock = removalOrg(conn, 'frozen:load');

      const loader = new FrozenDatasetLoader({
        orgAccess,
        writer: createBulkDmlWriter(writers.writer, undefined, writers.unkept),
        // The statuses a reload's purge set to Draft are given back on its
        // way out, whatever stopped it: through the writer above, the cancel
        // that stopped the reload would stop that write too.
        restoringWriter: createBulkDmlWriter(writers.restoring),
        look: writers.look,
        guard: productionGuard,
        mockDetector,
        recordTypeResolver: new TargetRecordTypeIdResolver(orgAccess),
        refusalReads: refusalReadsOf(conn),
        mappingStore,
        config: this.toLoadConfig(config),
        sasGuard: guard,
        // The target's clock, read as the removal of a load reads it: what a
        // reload judges the records of a load the target did not date by.
        serverTime: () => targetClock.serverTime(),
        ingestJobs: targetClock.ingestJobs,
      });

      // Asked to mute, the load reads what the target runs on the objects it
      // writes — it has no gate of its own that does — and plans the mute
      // from it: refused on a production org or for a user who cannot
      // assign, it writes nothing. The lease is taken before the load reads
      // the record types its writes go by, and given back after its last
      // write, or as it ends on anything else. Asked to take a checkpoint
      // first, it reads the same once, for what still runs. A reload's purge
      // deletes before the load inserts: a mute planned from the inserts alone
      // left what fires on those deletes running.
      //
      // Asked with a reload, the sweep of each load it replaces reads what it
      // takes and asks Production Guard first, as a removal's does, before
      // the lease: a person answering holds no permission set assigned. What
      // it deletes is read with the rest, muted with the purge's deletes, and
      // on the command line asked about, refused unaccepted, before anything
      // is written. A stop while it read asks nothing.
      if (parsed.sweep === true && parsed.reload === true && !parsed.pilot) {
        sweeps = await this.reloadSweepsOf({
          conn,
          dates: writers.dates,
          store: mappingStore,
          sweepLate: parsed.sweepLate === true,
          sweepUntied: parsed.sweepUntied === true,
          includeChanged: parsed.includeChanged === true,
          signal: abortController.signal,
          guard: productionGuard,
          operationId,
          leaves: await leftByReloadSweeps(config.undeletableObjects, mappingStore),
          audit: removalAuditOf(source),
          ahead: writers.look.ahead,
        });
        for (const { sweep } of sweeps) await sweep.ask();
      }
      const swept = removalStepsOfLoad(
        [],
        sweeps.flatMap(({ sweep }) => sweep.takes),
      );
      const asker = (swept.delete ?? []).length > 0 ? this.removalAsker : undefined;
      const written = dataset.objects.map((object) => object.objectApiName);
      const purge =
        parsed.reload === true && !parsed.pilot
          ? await this.purgeStepsOf(mappingStore, config)
          : undefined;
      // Read whatever the load is asked: the mute is planned from it, the
      // checkpoint scoped, and the emails of what still runs judged. Read
      // only to mute or take a checkpoint, a load's inserts fired the
      // target's flows with no question about the emails they send. A read
      // that fails asks, as an org that would not say asks.
      const read = await this.targetAutomation
        .read(parsed.targetOrgId, [
          ...new Set([...written, ...(purge?.delete ?? []), ...(swept.delete ?? [])]),
        ])
        .catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
      const purgeWrites = purge ? removalStepsWrites(purge) : undefined;
      const sweptWrites = removalStepsWrites(swept);
      const loadWrites = (object: string, write: ForgeAutomationWrite): boolean =>
        LOAD_WRITES(object, write) ||
        purgeWrites?.(object, write) === true ||
        sweptWrites(object, write);
      const mute =
        parsed.muteAutomation === true
          ? await muteForRun(async () => muteOrgOf(conn), read, {
              ...this.muteLeases,
              writes: loadWrites,
            })
          : undefined;
      mutedAutomation = mute?.muted;
      // The command line's question, on what the sweeps delete: the purge's
      // own deletes it asked about before it sent the reload.
      if (asker && !abortController.signal.aborted) {
        const stop = await asker({ read, steps: swept, mute });
        if (stop) throw new RemovalStopped(stop);
      }
      // What stands in the load's way, before anything is taken for it: the
      // entry guards, and Production Guard's question about the whole load,
      // once. The batches it judges still take that answer, and ask nothing.
      const answer = await loader.gateLoad({
        orgId: parsed.targetOrgId,
        orgName: this.orgNameOf(parsed.targetOrgId),
        orgTier,
        ...(replay?.stagingReplay ? { stagingReplay: true } : {}),
        dataset,
        manifest,
        reload: parsed.reload,
        pilot: parsed.pilot ? {} : undefined,
        onProgress: (event) => throttledProgress(event),
        onGuardDecision: (decision) => {
          guardDecision = strongerDecision(guardDecision, decision);
        },
      });
      // What the target runs as the load inserts its records and updates
      // them, once its guards let it through and before anything is taken
      // for it: named, and without the accord the load is refused, nothing
      // written, as a clone is. Read only for the emails, a flow after save
      // that deleted each opportunity product the load inserted ran unasked,
      // and only the verification saw it.
      const automation = loadAutomationOf({
        read,
        ...(mute?.plan ? { plan: mute.plan } : {}),
        written,
        accepted: parsed.acceptAutomation === true,
        target: this.orgNameOf(parsed.targetOrgId),
        mayMute: parsed.muteAutomation !== true && this.muteOffered,
      });
      automationJudged = automation.info;
      if (automation.stop && automation.info) {
        throw new LoadAutomationStop(
          automation.stop.code,
          automation.stop.message,
          automation.info,
          parsed.targetOrgId,
        );
      }
      // The emails of what still runs as the load writes, once its guards
      // let it through and before anything is taken for it: past what the
      // target has left today, or delivered without the accord, the load is
      // refused, nothing written, as a seed or a sync is.
      const accepted = parsed.acceptEmails === true;
      // What it writes: a pilot, its root folder alone, which its guards
      // have just selected.
      const pilotWritten = writtenOf(dataset, config, parsed.pilot);
      const emails = await this.loadEmailsFor({
        conn,
        orgId: parsed.targetOrgId,
        orgTier,
        read,
        ...(mute?.plan ? { plan: mute.plan } : {}),
        writes: loadWrites,
        dataset: pilotWritten,
        accepted,
        mayMute: parsed.muteAutomation !== true && this.muteOffered,
      });
      emailsJudged = emails;
      if (emails.stop)
        throw new LoadEmailsStop(
          emails.stop.code,
          emails.stop.message,
          emails.info,
          parsed.targetOrgId,
        );
      // The checkpoint of what the load writes, scoped first, reading no
      // record: refused there, the load writes nothing. Its requests are
      // counted with the load's below.
      const scoped =
        parsed.checkpointFirst !== undefined
          ? await this.scopeLoadCheckpoint({
              msg,
              orgId: parsed.targetOrgId,
              written,
              read,
              mute,
              request: parsed.checkpointFirst,
              replay: replay !== undefined,
            })
          : undefined;
      // The API requests of the load against what the target has left today,
      // once its guards and its emails let it through and before anything is
      // taken for it: past them, the load is refused, nothing written and
      // nothing assigned, as a seed, a sync or a clone is. A load read no
      // limit of them, and the lease of its mute was counted nowhere.
      // The data storage the dataset's records take against what the target
      // has left, read from the same `/limits` as its requests: a load read
      // no storage, and one into a Developer Edition ran until the target
      // answered STORAGE_LIMIT_EXCEEDED, its children refused under parents
      // that went in.
      const purged = purge ? await this.purgedOf(mappingStore, config) : undefined;
      // One answer of `/limits` for both gates, whichever the org leaves out.
      const limitsAnswer: Promise<unknown> = Promise.resolve().then(() =>
        conn.request({ method: 'GET', url: '/limits' }),
      );
      limitsAnswer.catch(() => {});
      const limitsOnce: LimitsTransport = { request: () => limitsAnswer };
      // Read for the target: what it says is noted for the next gate of the
      // org, and what runs from this machine wrote to it and it has not
      // counted yet is taken off what it says, as every other gate does.
      const limits = await readDataStorage(limitsOfOrg(limitsOnce, parsed.targetOrgId)).catch(
        (err: unknown) => ({ unread: extractErrorMessage(err) }),
      );
      // A pilot's, of its root folder, as its gate on the API requests counts
      // it: let through, a folder larger than what is left would go on until
      // the target refused it.
      const sent = await this.loadSentOf(conn, pilotWritten);
      const automationBytes = loadAutomationBytes(read, mute?.plan, pilotWritten, loadWrites);
      const overStorage = loadStorageRefusal({
        dataset: pilotWritten,
        storage: limits,
        ...(sent ? { sent } : {}),
        ...(purged ? { purged } : {}),
        automationBytes,
        target: this.orgNameOf(parsed.targetOrgId),
        ...(replay ? { replay: true } : {}),
        ...(parsed.pilot === true ? { pilot: true } : {}),
      });
      if (overStorage) {
        throw new LoadStorageStop(overStorage.message, overStorage.storage, parsed.targetOrgId);
      }
      apiJudged = await this.loadApiCheck({
        conn: limitsOnce,
        dataset: pilotWritten,
        config,
        ...(purged ? { purged } : {}),
        read,
        ...(scoped ? { checkpoint: scoped.estimate } : {}),
        ...(mute?.plan ? { plan: mute.plan } : {}),
        emails,
        orgId: parsed.targetOrgId,
        operation: `frozen:load ${operationId}`,
        ...(replay?.converted ? { replayReads: replay.converted.target.requests } : {}),
      });
      if (apiJudged.refused) {
        throw new LoadBudgetStop(apiJudged.refused.message, apiJudged, parsed.targetOrgId);
      }
      // Its smaller calls take no more than half of what the gate read is left past it.
      writers.limitBy(apiJudged);
      // Its gates read: a Cancel that came meanwhile stops it here, before
      // anything is kept, taken or assigned for it.
      stopIfCancelled();
      // A replay keeps what it was asked once every gate let it through,
      // before anything is taken for it: what lists it, and the folder its
      // mapping goes in, outside the checkpoint's own.
      if (replay?.checkpoint && replay.choices) {
        await this.replayStoresInUse().replays.record(
          replay.checkpoint.checkpoint,
          { organizationId: replay.target.organizationId, name: replay.target.name },
          replay.choices,
        );
      }
      // The checkpoint, taken after the cost its preview said and before the
      // lease and the first write: refused, failed or stopped, the load
      // writes nothing and assigns nothing.
      if (scoped) taken = await this.takeLoadCheckpoint(scoped, abortController.signal);
      // A take that ended whole as the Cancel came: deleted below, nothing assigned.
      stopIfCancelled();
      const held = mute?.prepared ? await mute.prepared.acquire(operationId) : undefined;
      if (held) {
        mutedAutomation = held.outcome;
        leaseTaken = true;
      }
      // A set the lease does not hold leaves running what it was to keep
      // quiet: a sender among it no gate judged refuses the load, unless the
      // emails were accepted, the lease given back first.
      const relit = held ? emails.run.afterLease(held.outcome, accepted) : undefined;
      if (held && relit) {
        mutedAutomation = await held.release();
        throw new LoadEmailsStop(relit.code, relit.message, emails.info, parsed.targetOrgId);
      }
      // What its gate let it write, noted before its first write: until its
      // entry ends it, the storage gates of the same org — a seed's, a
      // clone's, an Autopilot run's — take it off what `/limits` says. Noted
      // only as it ended, a load read as room a run into the same org could
      // take while it wrote.
      noteRunBegun(
        { action: audited.action, orgId: parsed.targetOrgId, operationId, sas: sasMark },
        (loadRecordsBytes(pilotWritten, sent) + Math.max(0, automationBytes)) / (1024 * 1024),
      );
      loadStarted = true;
      const load = (): Promise<FrozenLoadReport> =>
        loader.load({
          orgId: parsed.targetOrgId,
          orgName: this.orgNameOf(parsed.targetOrgId),
          orgTier,
          ...(replay?.stagingReplay ? { stagingReplay: true } : {}),
          dataset,
          manifest,
          sasDir,
          reload: parsed.reload,
          pilot: parsed.pilot ? {} : undefined,
          ...(parsed.writeEncrypted ? { writeEncrypted: true } : {}),
          ...(parsed.maxRecords !== undefined ? { maxRecords: parsed.maxRecords } : {}),
          // A replay links what its links name from its first load, and files
          // its contract under the Organization Id its target answered with.
          ...(replay
            ? {
                linkByKeys: true,
                keysAsHeld: replay.converted?.conversion.linkedAsHeld,
                contractOrgId: organizationKey(replay.target.organizationId),
              }
            : {}),
          onProgress: (event) => throttledProgress(event),
          onGuardDecision: (decision) => {
            guardDecision = strongerDecision(guardDecision, decision);
            if (decision === 'allowed' || decision === 'confirmed') batchLetThrough = true;
          },
          // The controller the registry aborts: the load stops before its next
          // write, where it used to run to its end.
          signal: abortController.signal,
          // Given back after its last write, before it reads what the target
          // gave its records; as it ends, below, whatever it ended on.
          ...(held ? { lease: { giveBack: () => held.release() } } : {}),
          // Under the lease, around the purge: each load's first part before
          // it, its last once the purge's deletes are through. A load whose
          // sweep left what it was to take stays recorded once the purge took
          // its records, as a removal keeps the load it took back: dropped,
          // what its sweep left was tied to no load, and the option its result
          // named took nothing.
          ...(sweeps.length > 0
            ? {
                purgeSweep: {
                  first: async () => {
                    for (const { sweep } of sweeps) await sweep.first();
                  },
                  afterPurge: async () => {
                    for (const { sweep } of sweeps) await sweep.afterRemoval();
                  },
                  stillToSweep: () =>
                    sweeps
                      .filter(({ sweep }) => !sweepTookAll(sweep.result()))
                      .map(({ loadedAt }) => loadedAt),
                },
              }
            : {}),
        });
      const loaded = answer === 'confirmed' ? withGivenAnswer({ approved: true }, load) : load();
      const report = await loaded.finally(async () => {
        if (held) mutedAutomation = await held.release();
      });
      reported = true;
      throttledProgress.flush();
      // What each sweep did, recorded beside the load, and said in its report.
      const swepts = await this.settleReloadSweeps(sweeps);
      /** Whether a sweep left what it was asked to take: the load then ends partial. */
      const sweepLeft = swepts.some((swept) => swept.result.status !== 'success');
      // Kept once the load wrote a record, or may have, whatever it came to;
      // deleted when it wrote none.
      if (taken) checkpoint = await this.settleCheckpoint(taken, wroteOrMayHave(report));
      lastWriteAt = lastWriteOfLoad(
        await mappingStore.recorded().catch(() => undefined),
        startedAt,
      );
      // The post-load verification, read-only, chained before the load's end
      // is said: one that does not pass ends partial a load that wrote all it
      // was to. Said after it, a load whose two opportunity products the
      // platform deleted once written ended a success, exit 0, above
      // "verification: FAILED". Posted after the load's end, as it was.
      // A replay has no manifest to write the verdict into.
      const manifestPath =
        datasetDir !== undefined ? path.join(datasetDir, 'manifest.json') : undefined;
      verifying = true;
      const verified = await this.verifyLoad({
        orgId: parsed.targetOrgId,
        contractPath: report.contractPath,
        ...(manifestPath !== undefined ? { manifestPath } : {}),
        dataset,
        mappingStore,
        config,
        onProgress: throttledProgress,
      });
      const verdict = 'verdict' in verified ? verified.verdict.status : undefined;
      const verification = verdict === 'failed' || verdict === 'partial' ? verdict : undefined;
      // A sweep that left what it was to take ends the load partial, as it
      // ends the removal it is asked with: never a success, in the report,
      // the last run, Live Operations and the command line alike. So does a
      // verification that did not pass, as Forge's verification of a run does.
      const status: FrozenLoadReportInfo['status'] =
        report.status === 'completed' && (sweepLeft || verification !== undefined)
          ? 'partial'
          : report.status;
      const outcome = frozenOutcome(report);
      recordLoad(
        verification !== undefined && outcome === 'success' ? 'partial' : outcome,
        report,
        await frozenCarried(dataset, mappingStore),
      );

      // A replay's last load is read from its mapping, never from the
      // project's: kept here, it would stand for the project's dataset.
      if (datasetDir !== undefined && manifestPath !== undefined) {
        const digest = await frozenDatasetDigest(datasetDir).catch(() => undefined);
        const lastRun: FrozenLastRun = {
          contractPath: report.contractPath,
          datasetDir,
          manifestPath,
          targetOrgId: parsed.targetOrgId,
          status,
          at: new Date().toISOString(),
          ...(digest === undefined ? {} : { datasetDigest: digest }),
        };
        asOneChange(this.deps.configStore, () => this.recordLastRun(lastRun));
      }

      const info = toLoadReportInfo(report);
      // Said only of an object the purge did delete records of: one it never
      // reached took nothing along.
      const tookAlong = Object.fromEntries(
        Object.entries(purgeTakesAlong ?? {}).filter(
          ([objectApiName]) => (info.purge.deleted[objectApiName] ?? 0) > 0,
        ),
      );
      const response = buildResponse(this.deps, msg, 'frozen:load:response', {
        report: {
          ...info,
          ...(Object.keys(tookAlong).length > 0
            ? { purge: { ...info.purge, cameAlong: tookAlong } }
            : {}),
          status,
          ...contactPointsKeptIn(dataset, manifest),
          ...(verification ? { verification } : {}),
          ...(mutedAutomation ? { mutedAutomation } : {}),
          ...(checkpoint ? { checkpoint } : {}),
          ...(swepts.length > 0 ? { sweeps: swepts } : {}),
          ...(emailsJudged && saysSomething(emailsJudged.info)
            ? { emails: emailsJudged.info }
            : {}),
          ...(automationJudged ? { automation: automationJudged } : {}),
          ...(apiJudged ? { apiRequests: apiJudged } : {}),
          ...writers.smallerCallsPart(),
        },
        ...(replay ? replayPart(this.replayInfoOf(replay, linkedOfReport(report, dataset))) : {}),
      });
      this.deps.broker.postToWebview(response);
      sendOperationCompleted(this.deps, operationId, { status });
      ended = true;
      // Records the org refused: listed partial, as the report says.
      if (status !== 'completed') {
        this.liveTracker?.partial(operationId, undefined, loadedRecords(report));
      } else this.liveTracker?.complete(operationId, loadedRecords(report));

      this.postVerification(msg, verified);
      settle();
    } catch (err: unknown) {
      throttledProgress.flush();
      // What the sweeps deleted before the load ended so is recorded all the
      // same, and said beside its error.
      const sweptBefore = await this.settleReloadSweeps(sweeps).catch(() => []);
      const withSweeps = sweptBefore.length > 0 ? { sweeps: sweptBefore } : {};
      // The checkpoint taken first: kept once the load wrote a record before
      // it stopped, or may have, deleted when it wrote none — its lease refused, a cancel
      // before its first write. One whose load threw saying nothing of what
      // it wrote, once the loader had it, is kept: it may be what takes that
      // back.
      if (taken && checkpoint === undefined) {
        const said =
          err instanceof FrozenLoadCancelledError || err instanceof FrozenLoadFailedError
            ? err.written
            : undefined;
        checkpoint = await this.settleCheckpoint(
          taken,
          said ? wroteOrMayHave(said) : loadStarted && !isMuteRefusedError(err),
        );
      }
      const withCheckpoint = checkpoint ? { checkpoint } : {};
      // What the mute did, once its lease was taken: assigned, then taken
      // back as the load ended. Said nowhere, a load refused for its
      // configuration under the lease left the trail an assignment no line
      // named; so did a reload stopped in its sweep, run on the trap org.
      const withMute = leaseTaken && mutedAutomation ? { mutedAutomation } : {};
      if (err instanceof CheckpointFirstStop) {
        // Stopped for the checkpoint asked first, before the lease and the
        // first write: refused or failed, recorded as a load a check of its
        // own stopped before it started; cancelled while it read, ended the
        // way a cancel before the first write ends.
        recordLoad('stopped', undefined, undefined, err.code);
        sendHandlerError(this.deps, 'frozen:load', 'frozen:load:error', msg, err, {
          code: err.code,
          // What the panel says of a stop: before the first write, nothing written.
          ...(err.code === 'LOAD_CANCELLED' ? { extraPayload: { written: 0 } } : {}),
        });
        if (err.code === 'LOAD_CANCELLED') {
          this.registry?.abort(operationId);
          sendOperationCompleted(this.deps, operationId, { aborted: true });
          this.liveTracker?.cancel(operationId);
          settle();
        } else {
          sendOperationFailed(this.deps, operationId, err.message, true);
          this.liveTracker?.fail(operationId, err.message);
          settle(err);
        }
        return;
      }
      if (err instanceof FrozenLoadCancelledError) {
        // Ended the way a cancelled Sync or Seed ends: recorded with what it
        // wrote, aborted in the registry — already, when the cancel came
        // through it — and posted as a completion that says so. The page
        // hears it on the load's error channel, which settles its request.
        // Stopped before it wrote, it is recorded as a run a check of its own
        // stopped before it started, under the code that names why: no
        // decision of Production Guard's, it stays in the trail when those
        // are not kept.
        const outcome = cancelledFrozenOutcome(err.written);
        recordLoad(
          outcome,
          err.written,
          undefined,
          outcome === 'stopped' ? 'LOAD_CANCELLED' : undefined,
        );
        this.registry?.abort(operationId);
        sendOperationCompleted(this.deps, operationId, { aborted: true });
        this.liveTracker?.cancel(operationId, loadedRecords(err.written));
        // With the records it wrote before it stopped, which the panel says
        // in its words: the host's name them object by object, in English.
        sendHandlerError(this.deps, 'frozen:load', 'frozen:load:error', msg, err, {
          code: 'LOAD_CANCELLED',
          extraPayload: {
            written: recordsWritten(err.written),
            ...(err.written.mayHaveBeenWritten
              ? { mayHaveBeenWritten: err.written.mayHaveBeenWritten }
              : {}),
            ...withCheckpoint,
            ...withSweeps,
            ...withMute,
            ...writtenPerObjectPart(err.written),
            ...lockResentPart(err.written),
            ...writers?.smallerCallsPart(),
          },
        });
        settle();
        return;
      }
      // Stopped when the guard refused the first batch it was asked about:
      // nothing was written. After a batch went through, the load failed —
      // recorded with what it wrote, when it says, which its mapping names;
      // the code is the one of what it failed on.
      // A mute refused stops the load before its first write; so does what
      // the command line's question on what a reload's sweep deletes stopped,
      // the gate on the emails, and the one on the API requests.
      const refusedFirst =
        isMuteRefusedError(err) ||
        err instanceof ReplayRefused ||
        err instanceof RemovalStopped ||
        err instanceof LoadEmailsStop ||
        err instanceof LoadAutomationStop ||
        err instanceof LoadBudgetStop ||
        err instanceof LoadStorageStop
          ? err
          : undefined;
      const stopped =
        refusedFirst !== undefined ||
        ((guardDecision === 'refused' || guardDecision === 'declined') && !batchLetThrough);
      const failed = err instanceof FrozenLoadFailedError ? err : undefined;
      const cause = failed ? failed.cause : err;
      const code = refusedFirst?.code ?? this.errorCodeFor(cause, 'LOAD_ERROR');
      // Nothing written: the loader names a failure once it wrote
      // (`FrozenLoadFailedError`), and no batch went through. Such a load is
      // recorded stopped, under its code, as one a check of its own stopped
      // before it started, and its error says it wrote nothing: no run of
      // another sas's window. Run for real, a load its configuration refused
      // ("Nothing was written") counted as one that wrote, and another sas's
      // sweep then refused --sweep-untied for it.
      const wroteNothing = failed === undefined && !reported && !batchLetThrough;
      recordLoad(
        stopped || wroteNothing ? 'stopped' : 'failure',
        failed?.written,
        undefined,
        // The code of a journal the disk refused is what tells the page why the load stopped.
        refusedFirst?.code ??
          (wroteNothing || cause instanceof LoadLineRefusedError ? code : undefined),
      );
      // Production Guard's refusal once batches went through is a failure
      // with records written, which the host's words alone name: the panel's
      // say nothing was changed, and are given only what stopped the load.
      const detail =
        failed && cause instanceof LoadGuardError
          ? { guard: cause.code }
          : this.errorDetailOf(cause);
      const extra = {
        ...detail,
        ...withCheckpoint,
        ...withSweeps,
        ...withMute,
        ...(wroteNothing ? { written: 0 } : {}),
        ...(failed ? writtenPerObjectPart(failed.written) : {}),
        ...(failed ? lockResentPart(failed.written) : {}),
        ...(failed ? writers?.smallerCallsPart() : {}),
      };
      sendHandlerError(this.deps, 'frozen:load', 'frozen:load:error', msg, err, {
        code,
        retryable: cause instanceof TimeoutError,
        extraPayload: Object.keys(extra).length > 0 ? extra : undefined,
      });
      // The load's end, as every write run posts it: with the error alone,
      // the recent operations and the side panel showed a failed load running
      // for the rest of the session.
      if (!ended) {
        sendOperationFailed(this.deps, operationId, extractErrorMessage(err), true);
        this.liveTracker?.fail(
          operationId,
          extractErrorMessage(err),
          failed && loadedRecords(failed.written),
        );
      }
      settle(err);
    }
  }

  /**
   * What the checkpoint of what a load writes is asked of: the objects of its
   * dataset, which it inserts and a reload purges, and the objects what still
   * runs creates as it writes them once the mute's plan holds
   * (`stillRunningOf`). What could not be read creates nothing the scope can
   * name: the checkpoint then holds the dataset's objects. A replay's is
   * asked as a replay's, which names it and its chip in the list.
   */
  private loadCheckpointAsk(input: {
    orgId: string;
    operationId: string;
    written: readonly string[];
    read: ForgeTargetAutomation | { unread: string };
    mute?: Pick<RunMute, 'plan'>;
    request: RunCheckpointRequest;
    replay?: boolean;
  }): BeforeRunAsk {
    const { read } = input;
    return {
      module: input.replay === true ? 'replay' : 'frozen',
      orgId: input.orgId,
      operationId: input.operationId,
      written: [...input.written],
      running:
        'objects' in read ? stillRunningOf(read, input.mute?.plan, LOAD_WRITES) : { firing: [] },
      request: input.request,
    };
  }

  /**
   * What the checkpoint a load asked to take first would hold and cost, and
   * the refusal the load would meet, for its preview: what still runs read
   * for it, the mute planned when asked — nothing assigned — and a plan that
   * cannot be made leaving what the read says runs. Left out, said in the
   * log, when it cannot be scoped: the load says why when it is started.
   */
  private async previewCheckpoint(input: {
    msg: InboundRequest;
    orgId: string;
    written: readonly string[];
    request: RunCheckpointRequest;
    muteAutomation: boolean;
    conn: Parameters<typeof muteOrgOf>[0];
    replay?: boolean;
  }): Promise<RunCheckpointEstimate | undefined> {
    const checkpoints = this.beforeRunCheckpoints;
    if (!checkpoints) return undefined;
    const read = await this.targetAutomation
      .read(input.orgId, input.written)
      .catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
    const mute = input.muteAutomation
      ? await muteForRun(async () => muteOrgOf(input.conn), read, {
          ...this.muteLeases,
          writes: LOAD_WRITES,
        }).catch((err: unknown) => {
          logger.warn(
            `Frozen preview: the mute could not be planned (${extractErrorMessage(err)})`,
          );
          return undefined;
        })
      : undefined;
    const ask = this.loadCheckpointAsk({
      ...input,
      operationId: input.msg.id,
      read,
      ...(mute ? { mute } : {}),
    });
    return checkpoints.scope(ask, {}).catch((err: unknown) => {
      logger.warn(`Frozen preview: ${beforeRunFailedWords(err)}`);
      return undefined;
    });
  }

  /**
   * Scope the checkpoint of what a load writes, reading no record: refused
   * there, the load is refused. The load's own mark alone does not refuse
   * it. What it takes is counted with the load's requests before it is taken
   * ({@link takeLoadCheckpoint}).
   *
   * @throws {CheckpointFirstStop} When it is refused or cannot be scoped:
   *   nothing was written, and nothing taken.
   */
  private async scopeLoadCheckpoint(input: {
    msg: InboundRequest;
    orgId: string;
    written: readonly string[];
    read: ForgeTargetAutomation | { unread: string };
    mute?: Pick<RunMute, 'plan'>;
    request: RunCheckpointRequest;
    replay?: boolean;
  }): Promise<ScopedLoadCheckpoint> {
    const checkpoints = this.beforeRunCheckpoints;
    if (!checkpoints) {
      throw new CheckpointFirstStop(
        CHECKPOINT_REFUSED,
        beforeRunFailedWords(new Error("SandForge's checkpoints are not set up in this window")),
      );
    }
    const ask = this.loadCheckpointAsk({ ...input, operationId: input.msg.id });
    const own: BeforeRunOwn = { operationId: frozenMarkOf(input.msg.id) };
    let estimate: RunCheckpointEstimate;
    try {
      estimate = await checkpoints.scope(ask, own);
    } catch (err: unknown) {
      throw new CheckpointFirstStop(CHECKPOINT_REFUSED, beforeRunFailedWords(err));
    }
    const refused = checkpointScopeStop(estimate);
    if (refused) throw new CheckpointFirstStop(refused.code, refused.message);
    return { checkpoints, ask, own, estimate };
  }

  /**
   * Take the checkpoint a load scoped ({@link scopeLoadCheckpoint}) before
   * its lease and its first write, held to what the scope said it takes,
   * stopped by the load's Cancel.
   *
   * @throws {CheckpointFirstStop} When it is refused, fails or is stopped:
   *   nothing was written, and nothing of the take is kept.
   */
  private async takeLoadCheckpoint(
    scoped: ScopedLoadCheckpoint,
    signal: AbortSignal,
  ): Promise<RunCheckpointTaken> {
    const { checkpoints, ask, own, estimate } = scoped;
    const took = await takeCheckpointFirst(() =>
      checkpoints.take(ask, own, { planned: estimate, signal }),
    );
    if ('stop' in took) {
      throw new CheckpointFirstStop(
        took.stop.code === CHECKPOINT_REFUSED ? CHECKPOINT_REFUSED : 'LOAD_CANCELLED',
        took.stop.message,
      );
    }
    return took.checkpoint;
  }

  /**
   * What becomes of the checkpoint a load took before its first write once it
   * has ended: kept when it wrote a record, deleted when it wrote none. One
   * the checkpoints cannot settle is kept as it was taken, said in the log.
   */
  private async settleCheckpoint(
    taken: RunCheckpointTaken,
    wrote: boolean,
  ): Promise<RunCheckpointInfo> {
    const checkpoints = this.beforeRunCheckpoints;
    if (!checkpoints) return taken;
    try {
      return await checkpoints.settle(taken, wrote);
    } catch (err: unknown) {
      logger.warn(
        `Frozen load: the checkpoint '${taken.name}' taken before it is kept, as it could not be settled (${extractErrorMessage(err)})`,
      );
      return taken;
    }
  }

  /**
   * Keep the pointers of a load: as the last load, and as the last load into
   * its org. The last load of before, recorded when the pointers were kept
   * for the last load alone, is kept for its org first, so that a load into
   * another org does not take its verification away.
   */
  private recordLastRun(run: FrozenLastRun): void {
    // While the load it followed is still the last one: see `orgOfOldVerify`.
    this.moveOldVerify();
    const byOrg = { ...this.lastRuns() };
    const before = this.deps.configStore.get<FrozenLastRun>(LAST_RUN_KEY);
    if (before && byOrg[before.targetOrgId] === undefined) byOrg[before.targetOrgId] = before;
    byOrg[run.targetOrgId] = run;
    this.deps.configStore.set(LAST_RUNS_KEY, byOrg, FROZEN_CATEGORY);
    this.deps.configStore.set(LAST_RUN_KEY, run, FROZEN_CATEGORY);
  }

  /** Keep the verdict of a verification as the last one of its org. */
  private recordLastVerify(orgId: string, verify: FrozenLastVerify): void {
    this.moveOldVerify();
    this.deps.configStore.set(
      LAST_VERIFIES_KEY,
      { ...this.lastVerifies(), [orgId]: verify },
      FROZEN_CATEGORY,
    );
  }

  /** The verdict of the last verification of each org, by its registered id. */
  private lastVerifies(): Record<string, FrozenLastVerify> {
    return this.deps.configStore.get<Record<string, FrozenLastVerify>>(LAST_VERIFIES_KEY) ?? {};
  }

  /**
   * The org the verdict kept for every org at once was of, when that can be
   * told. It names none: it is the last load's when it was measured after
   * that load — every verification is of the last load into its org — and
   * no other org has a load recorded, which it could have been of instead.
   * Until loads were kept per org, that was always so: a verification read
   * the last load's contract alone. Measured before the last load, or when
   * another org has a load it may have been of, it is given to no org rather
   * than shown as the verdict of one it was not of.
   */
  private orgOfOldVerify(verify: FrozenLastVerify): string | undefined {
    const last = this.deps.configStore.get<FrozenLastRun>(LAST_RUN_KEY);
    if (!last || Date.parse(last.at) > Date.parse(verify.measuredAt)) return undefined;
    const others = Object.keys(this.lastRuns()).filter((orgId) => orgId !== last.targetOrgId);
    return others.length === 0 ? last.targetOrgId : undefined;
  }

  /**
   * Move the verdict kept for every org at once to the org it was of, unless
   * that org has one of its own, and drop it: the org it was of is told by
   * the loads recorded, which the next load changes.
   */
  private moveOldVerify(): void {
    const old = this.deps.configStore.get<FrozenLastVerify>(LAST_VERIFY_KEY);
    if (!old) return;
    const orgId = this.orgOfOldVerify(old);
    const byOrg = this.lastVerifies();
    if (orgId !== undefined && byOrg[orgId] === undefined) {
      this.deps.configStore.set(LAST_VERIFIES_KEY, { ...byOrg, [orgId]: old }, FROZEN_CATEGORY);
    }
    this.deps.configStore.delete(LAST_VERIFY_KEY);
  }

  /**
   * The verdict of the last verification of each org, the one kept for every
   * org at once given to the org it was of: read as kept, nothing moved.
   */
  private lastVerifyInfos(): FrozenLastVerifyInfo[] {
    const byOrg = { ...this.lastVerifies() };
    const old = this.deps.configStore.get<FrozenLastVerify>(LAST_VERIFY_KEY);
    const oldOrg = old ? this.orgOfOldVerify(old) : undefined;
    if (old && oldOrg !== undefined && byOrg[oldOrg] === undefined) byOrg[oldOrg] = old;
    return Object.entries(byOrg).map(([orgId, verify]) => ({
      orgId,
      status: verify.status,
      measuredAt: verify.measuredAt,
      ...(verify.notChecked ? { notChecked: true as const } : {}),
    }));
  }

  /** The pointers of the last load into each org, by its registered id. */
  private lastRuns(): Record<string, FrozenLastRun> {
    return this.deps.configStore.get<Record<string, FrozenLastRun>>(LAST_RUNS_KEY) ?? {};
  }

  /**
   * The pointers of the last load into `orgId`: kept per org, or the last
   * load of before when it went to that org.
   */
  private lastRunOf(orgId: string): FrozenLastRun | undefined {
    const own = this.lastRuns()[orgId];
    if (own) return own;
    const last = this.deps.configStore.get<FrozenLastRun>(LAST_RUN_KEY);
    return last?.targetOrgId === orgId ? last : undefined;
  }

  /**
   * The last load into each org, as {@link lastRunOf} finds it: the page
   * offers to verify only an org one went into, the verification's own
   * refusal standing behind it.
   */
  private lastLoadInfos(): FrozenStatusInfo['lastLoads'] {
    const byOrg = { ...this.lastRuns() };
    const last = this.deps.configStore.get<FrozenLastRun>(LAST_RUN_KEY);
    if (last && byOrg[last.targetOrgId] === undefined) byOrg[last.targetOrgId] = last;
    return Object.values(byOrg).map((run) => ({
      status: run.status,
      orgId: run.targetOrgId,
      at: run.at,
    }));
  }

  // ── frozen:load:preview ────────────────────────────────────────────────

  /**
   * What a load into the target with the same options would do, read before
   * anything is written: see {@link FrozenDatasetLoader.planLoad}. It reads
   * the dataset, the sas and the target as the load does before its first
   * write — the entry guards included, so a target the load would refuse is
   * refused here, saying why — and writes nothing: the loader it builds holds
   * a writer that refuses every write. No run is started, nothing goes into
   * the audit trail, and Production Guard, which judges writes, is not asked.
   */
  private async handlePreview(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenLoadPayloadSchema,
      msg,
      'frozen:load:preview:error',
      this.deps,
    );
    if (!parsed) return;
    const source = await this.sourceOf(msg, parsed, 'frozen:load:preview:error', 'preview');
    if (!source) return;
    const { config, replay } = source;
    const replaced = await this.replaceRefusal(parsed, source, parsed.goneFirst);
    const notReplaced = replaced && 'error' in replaced ? replaced : undefined;
    if (notReplaced) {
      sendHandlerError(
        this.deps,
        'frozen:load:preview',
        'frozen:load:preview:error',
        msg,
        notReplaced.error,
        {
          code: notReplaced.code,
          retryable: notReplaced.retryable,
          extraPayload: leavesSaid(notReplaced),
        },
      );
      return;
    }
    try {
      const guard = new SasPathGuard();
      const sasDir = await newSasDir(source.sasDir(guard), this.deps, { replay });
      const { dataset, manifest } = await source.read(guard);
      const orgAccess = this.buildTargetOrgAccess();
      const conn = await getJsforceConnection(
        parsed.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const targetClock = removalOrg(conn, 'frozen:load:preview');
      const runs = loadPreviewRuns({
        objects: dataset.objects.map((object) => object.objectApiName),
        writes: LOAD_WRITES,
        ...(parsed.reload === true && !parsed.pilot
          ? { purge: () => this.purgeStepsOf(source.mappingStore(guard), config) }
          : {}),
        read: (objects) => this.targetAutomation.read(parsed.targetOrgId, objects),
        ...(parsed.muteAutomation === true
          ? {
              mute: (read, writes) =>
                muteForRun(async () => muteOrgOf(conn), read, { ...this.muteLeases, writes }),
            }
          : {}),
      });
      const loader = new FrozenDatasetLoader({
        orgAccess,
        writer: PREVIEW_WRITER,
        guard: this.deps.infraServices?.productionGuard ?? new ProductionGuard(),
        mockDetector: config.mockDetection
          ? new CustomMetadataCalloutMockDetector(orgAccess, config.mockDetection)
          : { areCalloutsMocked: async (): Promise<boolean> => true },
        recordTypeResolver: new TargetRecordTypeIdResolver(orgAccess),
        mappingStore: source.mappingStore(guard),
        config: this.toLoadConfig(config),
        sasGuard: guard,
        serverTime: () => targetClock.serverTime(),
        // What it cannot evaluate, listed beside what it would insert: the
        // target's validation rules, read as Forge's pre-flight and Sync's
        // simulation read them.
        readValidationRules: async (objectApiNames) => {
          const { rulesMetOver } =
            await import('../../modules/autopilot/autopilotValidationRules.js');
          // Each rule with the field it shows its error on by its API name,
          // read back from the label a French org answers; and its formula,
          // retrieved 25 a request, so a rule that refuses only a change of a
          // record is left out of what may refuse an insert, and one the user
          // the load writes as is exempt from, or that its mute lifts, is not
          // listed.
          const lent = async () => (await runs()).mute?.lends;
          return (
            await rulesMetOver(conn, parsed.muteAutomation ? lent : undefined)(objectApiNames)
          ).map(({ reads: _reads, ...rule }) => rule);
        },
      });
      const plan = await loader
        .planLoad({
          orgId: parsed.targetOrgId,
          orgName: this.orgNameOf(parsed.targetOrgId),
          orgTier: this.targetTier(parsed.targetOrgId),
          ...(replay?.stagingReplay ? { stagingReplay: true } : {}),
          dataset,
          manifest,
          sasDir,
          reload: parsed.reload,
          pilot: parsed.pilot ? {} : undefined,
          ...(parsed.writeEncrypted ? { writeEncrypted: true } : {}),
          ...(replay
            ? { linkByKeys: true, keysAsHeld: replay.converted?.conversion.linkedAsHeld }
            : {}),
        })
        .catch(async (err: unknown) => {
          // Required fields the configuration leaves empty leave no plan:
          // what else a load would be refused for reads the dataset and the
          // target, not the plan, and goes beside the gaps. Stopped on them
          // alone, a replay's dry run said its storage and what the org runs
          // only once a configuration covered the field, a run later.
          if (err instanceof LoadConfigError && err.gaps !== undefined) {
            err.refusedBeside = await this.refusedBesideOf({
              conn,
              orgId: parsed.targetOrgId,
              dataset,
              store: source.mappingStore(guard),
              config,
              parsed,
              runs,
              ...(replay ? { replay } : {}),
            }).catch(() => []);
          }
          throw err;
        });
      // Asked for the checkpoint first, the preview says what it would hold
      // and cost, and the refusal a load would meet: Frozen has no question
      // of its own before it writes, and the checkpoint's cost is that of the
      // target's tables, said here before the load is started. Nothing is
      // taken, nothing assigned.
      const checkpoint =
        parsed.checkpointFirst !== undefined
          ? await this.previewCheckpoint({
              msg,
              orgId: parsed.targetOrgId,
              written: dataset.objects.map((object) => object.objectApiName),
              request: parsed.checkpointFirst,
              muteAutomation: parsed.muteAutomation === true,
              conn,
              replay: replay !== undefined,
            })
          : undefined;
      // What the load's question would make of what the target runs as it
      // writes, and its gate of the emails of what still runs, read as it
      // reads them — the mute planned when asked, nothing assigned — and the
      // refusal it would meet: a dry run that let by what its load then
      // refused would have a plan apply what it cannot.
      // So are the API requests it would take of the target, counted as its
      // gate counts them, the checkpoint said above among them.
      const store = source.mappingStore(guard);
      // One answer of `/limits` for the storage and the requests, as the load reads it.
      const limits = limitsReadOnce(conn);
      const { emails, automation, apiRequests, automationBytes } = await this.previewWhatRuns({
        conn,
        limits,
        orgId: parsed.targetOrgId,
        dataset,
        store,
        config,
        parsed,
        runs,
        ...(checkpoint ? { checkpoint } : {}),
        ...(replay?.converted ? { replayReads: replay.converted.target.requests } : {}),
      });
      // The data storage its records take, and what still runs creates under
      // them, with the refusal its load would meet, as the load's gate
      // measures it: a pilot's, of its root folder. A replay says it with
      // what does not go across as it was.
      const storage = await this.previewStorageOf({
        conn: limits,
        org: conn,
        dataset,
        store,
        config,
        parsed,
        ...(automationBytes !== undefined ? { automationBytes } : {}),
        targetOrgId: parsed.targetOrgId,
        replay: replay !== undefined,
      });
      const replayInfo = replay
        ? this.replayInfoOf(
            replay,
            plan.perObject.reduce((sum, object) => sum + object.reusedByKeys, 0),
            storage,
          )
        : undefined;
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:load:preview:response', {
          plan: {
            ...plan,
            ...contactPointsKeptIn(dataset, manifest),
            ...(checkpoint ? { checkpoint } : {}),
            ...(emails ? { emails } : {}),
            ...(automation ? { automation } : {}),
            ...(apiRequests ? { apiRequests } : {}),
            ...(storage && !replay ? { storage } : {}),
          },
          ...replayPart(replayInfo),
        }),
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'frozen:load:preview', 'frozen:load:preview:error', msg, err, {
        code: this.errorCodeFor(err, 'PREVIEW_ERROR'),
        retryable: err instanceof TimeoutError,
        extraPayload: this.errorDetailOf(err),
      });
    }
  }

  /**
   * What a load would be refused for beside the required fields its
   * configuration leaves empty, judged as the preview judges each gate: what
   * the target runs, its emails, its data storage, and its API requests, each
   * under its code, in the order a load meets them, with what its own refusal
   * names beside its words (`errorDetailOf`): the org and what the gate found,
   * for the panel to say each in its language as it says that refusal alone.
   * The page said the fields alone, and the person met the storage a
   * simulation later.
   */
  private async refusedBesideOf(input: {
    conn: LimitsTransport & Parameters<typeof muteOrgOf>[0];
    orgId: string;
    dataset: FrozenDataset;
    store: SasReferenceIdMappingStore;
    config: FrozenProjectConfig;
    parsed: {
      reload?: boolean;
      pilot?: boolean;
      muteAutomation?: boolean;
      acceptEmails?: boolean;
      acceptAutomation?: boolean;
    };
    runs: () => Promise<LoadPreviewRuns>;
    replay?: ReplayLoad;
  }): Promise<RefusedBeside[]> {
    const { replay, ...asked } = input;
    const limits = limitsReadOnce(input.conn);
    const { emails, automation, apiRequests, automationBytes } = await this.previewWhatRuns({
      ...asked,
      limits,
      ...(replay?.converted ? { replayReads: replay.converted.target.requests } : {}),
    });
    const storage = await this.previewStorageOf({
      conn: limits,
      org: input.conn,
      dataset: input.dataset,
      store: input.store,
      config: input.config,
      parsed: input.parsed,
      ...(automationBytes !== undefined ? { automationBytes } : {}),
      targetOrgId: input.orgId,
      replay: replay !== undefined,
    });
    const { orgId } = input;
    const beside: RefusedBeside[] = [];
    for (const stop of [replay?.changedSince?.refusal, replay?.classificationRefused]) {
      if (stop) beside.push({ ...stop, orgId });
    }
    if (automation?.refused) beside.push({ ...automation.refused, orgId, automation });
    if (emails?.refused) beside.push({ ...emails.refused, orgId, emails });
    if (storage?.refusal) {
      beside.push({ ...storage.refusal, orgId, storage: storageFiguresOf(storage) });
    }
    if (apiRequests?.refused) beside.push({ ...apiRequests.refused, orgId, apiRequests });
    return beside;
  }

  /**
   * The data storage a preview says its load would take, as the load's gate
   * measures it ({@link loadStorageOf}): on a reload, what its purge frees
   * first counted; of a pilot, its root folder's, as the gate holds a pilot
   * to it.
   */
  private async previewStorageOf(input: {
    conn: LimitsTransport;
    /**
     * The org itself, which lists its objects: `conn` answers each request
     * with the one `/limits` it read for the storage and the requests.
     */
    org: LimitsTransport;
    dataset: FrozenDataset;
    store: SasReferenceIdMappingStore;
    config: FrozenProjectConfig;
    parsed: { reload?: boolean; pilot?: boolean };
    /** What the target's automation that still runs creates under the records, as the preview read it. */
    automationBytes?: number;
    targetOrgId: string;
    replay: boolean;
  }): Promise<FrozenLoadStorageInfo | undefined> {
    const pilot = input.parsed.pilot === true;
    // What the load writes, a pilot its root folder alone, as its gates count it.
    const written = writtenOf(input.dataset, input.config, input.parsed.pilot);
    const sent = await this.loadSentOf(input.org, written);
    return this.loadStorageOf({
      conn: input.conn,
      dataset: written,
      ...(sent ? { sent } : {}),
      // A pilot purges nothing.
      ...(input.parsed.reload === true && !pilot
        ? { purged: await this.purgedOf(input.store, input.config).catch(() => []) }
        : {}),
      ...(input.automationBytes !== undefined ? { automationBytes: input.automationBytes } : {}),
      targetOrgId: input.targetOrgId,
      replay: input.replay,
      ...(pilot ? { pilot: true } : {}),
    });
  }

  /**
   * What the target runs as a load of the preview would write, the emails of
   * what still runs, and the API requests it would take, judged as the load
   * judges them before its first write, on one read of what the target runs
   * ({@link loadPreviewRuns}); the requests read from the preview's one
   * answer of `/limits`, which its storage reads too. None, said in the log,
   * when they could not be judged.
   */
  private async previewWhatRuns(input: {
    conn: LimitsTransport & Parameters<typeof muteOrgOf>[0];
    /** The preview's `/limits`, read once for its storage and its requests ({@link limitsReadOnce}). */
    limits: LimitsTransport;
    orgId: string;
    dataset: FrozenDataset;
    store: SasReferenceIdMappingStore;
    config: FrozenProjectConfig;
    parsed: {
      reload?: boolean;
      pilot?: boolean;
      muteAutomation?: boolean;
      acceptEmails?: boolean;
      acceptAutomation?: boolean;
    };
    runs: () => Promise<LoadPreviewRuns>;
    /** What the checkpoint asked first would take, as the preview scoped it. */
    checkpoint?: Pick<RunCheckpointEstimate, 'estimate'>;
    /** The requests a replay's reads of the target took: see `loadApiCheck`. */
    replayReads?: number;
  }): Promise<{
    emails?: FrozenLoadEmailsInfo;
    automation?: FrozenLoadAutomationInfo;
    apiRequests?: FrozenLoadApiRequests;
    /** What still runs creates under the records, for the storage the preview says. */
    automationBytes?: number;
  }> {
    const { parsed } = input;
    try {
      const { purge, writes, read, mute } = await input.runs();
      const { info: automation } = loadAutomationOf({
        read,
        ...(mute?.plan ? { plan: mute.plan } : {}),
        written: input.dataset.objects.map((object) => object.objectApiName),
        accepted: parsed.acceptAutomation === true,
        target: this.orgNameOf(input.orgId),
        mayMute: parsed.muteAutomation !== true && this.muteOffered,
      });
      // What the load writes, a pilot its root folder alone, as its gates count it.
      const written = writtenOf(input.dataset, input.config, parsed.pilot);
      const emails = await this.loadEmailsFor({
        conn: input.conn,
        orgId: input.orgId,
        orgTier: this.targetTier(input.orgId),
        read,
        ...(mute?.plan ? { plan: mute.plan } : {}),
        writes,
        dataset: written,
        accepted: parsed.acceptEmails === true,
        mayMute: parsed.muteAutomation !== true && this.muteOffered,
      }).catch((err: unknown) => {
        logger.warn(`Frozen preview: the emails could not be judged (${extractErrorMessage(err)})`);
        return undefined;
      });
      const apiRequests = await this.loadApiCheck({
        conn: input.limits,
        dataset: written,
        config: input.config,
        ...(purge ? { purged: await this.purgedOf(input.store, input.config) } : {}),
        read,
        ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}),
        ...(mute?.plan ? { plan: mute.plan } : {}),
        ...(emails ? { emails } : {}),
        orgId: input.orgId,
        operation: 'frozen:load:preview',
        ...(input.replayReads !== undefined ? { replayReads: input.replayReads } : {}),
      }).catch((err: unknown) => {
        logger.warn(
          `Frozen preview: the API requests could not be judged (${extractErrorMessage(err)})`,
        );
        return undefined;
      });
      return {
        ...(emails && saysSomething(emails.info) ? { emails: emails.info } : {}),
        ...(automation ? { automation } : {}),
        ...(apiRequests ? { apiRequests } : {}),
        // Under the records it writes: a pilot's root folder's alone.
        automationBytes: loadAutomationBytes(read, mute?.plan, written, writes),
      };
    } catch (err: unknown) {
      logger.warn(
        `Frozen preview: what the target runs could not be judged (${extractErrorMessage(err)})`,
      );
      return {};
    }
  }

  // ── frozen:verify ──────────────────────────────────────────────────────

  private async handleVerify(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenVerifyReplayPayloadSchema,
      msg,
      'frozen:verify:error',
      this.deps,
    );
    if (!parsed) return;
    const source = await this.sourceOf(msg, parsed, 'frozen:verify:error', 'checkpoint');
    if (!source) return;
    const { config, replay } = source;
    // The last load into the org asked about: a load into another org since
    // leaves it its contract, its mapping and its dataset. A replay's is
    // read from its own mapping and contract, in the folder of its replays.
    const lastRun = replay ? undefined : this.lastRunOf(parsed.targetOrgId);
    if (!replay && !lastRun) {
      sendHandlerError(
        this.deps,
        'frozen:verify',
        'frozen:verify:error',
        msg,
        new Error(
          'No load into this org is recorded — run a load (frozen:load) into it before verifying.',
        ),
        { code: 'NO_LOAD' },
      );
      return;
    }

    const throttledProgress = throttleProgress((event: FrozenLoadProgressEvent) => {
      const progressMsg = buildResponse(this.deps, msg, 'frozen:load:progress', { ...event });
      this.deps.broker.postToWebview(progressMsg);
    }, 100);

    try {
      const guard = new SasPathGuard();
      const contractPath = lastRun?.contractPath ?? replay?.contractPath ?? '';
      if (replay && !(await pathExists(contractPath))) {
        sendHandlerError(
          this.deps,
          'frozen:verify',
          'frozen:verify:error',
          msg,
          new Error(
            `No replay of this checkpoint into ${replay.target.name} wrote its counting contract on ` +
              'this machine: replay it there, then verify.',
          ),
          { code: 'NO_LOAD' },
        );
        return;
      }
      if (lastRun) {
        const sasDir = guard.assertOutsideRepo(this.resolveSasDir(config));
        // The sas first: the last load's contract is in the sas it wrote to,
        // and still there unless that sas was moved, emptied or replaced. With
        // `sasDir` set to another since, every refusal below described that
        // other sas's mapping — a refresh, a removal, no mapping at all — and a
        // sas moved there rather than copied ended on the contract it took with
        // it, as a file that could not be read. Told by its folder: a load
        // recorded when the sas kept one contract for every org names that one.
        const sasChanged =
          path.dirname(lastRun.contractPath) !==
          path.dirname(countingContractPath(guard, sasDir, parsed.targetOrgId));
        const contractThere = await pathExists(lastRun.contractPath);
        if (sasChanged || !contractThere) {
          const loadSas = path.dirname(lastRun.contractPath);
          let message: string;
          if (!sasChanged) {
            message = `The sas changed since the last load: ${sasDir} no longer holds the counting contract the last load wrote there. Load the dataset again, then verify.`;
          } else if (contractThere) {
            message = `The sas directory changed since the last load: its counting contract is in ${loadSas}, and the mapping read is the one in ${sasDir}. Set sasDir back to the sas the load wrote to, or load the dataset again, then verify.`;
          } else {
            message = `The sas directory changed since the last load: the load wrote to ${loadSas}, which no longer holds its counting contract, and the mapping read is the one in ${sasDir}. Move the sas back to ${loadSas} and set sasDir to it, or load the dataset again, then verify.`;
          }
          // With the folders, for the panel to say the same in its words.
          sendHandlerError(
            this.deps,
            'frozen:verify',
            'frozen:verify:error',
            msg,
            new Error(message),
            {
              code: 'SAS_CHANGED',
              extraPayload: { sasDir, loadSas, sasMoved: sasChanged, contractThere },
            },
          );
          return;
        }
      }
      const mappingStore = source.mappingStore(guard);
      // Verified against a sandbox refreshed since the load, every record
      // would read as missing, and the verdict would blame the load.
      if (await mappingStore.isStale()) {
        sendHandlerError(
          this.deps,
          'frozen:verify',
          'frozen:verify:error',
          msg,
          new Error(
            'The target org was refreshed after the last load: the refresh deleted the records that load wrote. Load the dataset again, then verify.',
          ),
          { code: 'TARGET_REFRESHED' },
        );
        return;
      }
      // Its records went: every one would read as missing, and the verdict
      // would blame the load. A removal that left some took only part of it:
      // said as gone, the load read as removed whole, and loaded again
      // without Reload, the dataset would go in beside what the removal left.
      const last = await mappingStore.recorded();
      const removed = last?.removal;
      if (last && removed) {
        const left = loadRecordsLeft(last).reduce((sum, object) => sum + object.ids.length, 0);
        sendHandlerError(
          this.deps,
          'frozen:verify',
          'frozen:verify:error',
          msg,
          new Error(
            left > 0
              ? `The removal of ${removed.removedAt} deleted part of the records the last load created and left ${left} in the org: a verification would read the ones it deleted as missing. Delete what is left, or reload the dataset, which deletes or finds it again; then verify.`
              : `The records the last load created were deleted on ${removed.removedAt}. Load the dataset again, then verify.`,
          ),
          { code: 'LOAD_REMOVED', extraPayload: { left } },
        );
        return;
      }
      if (!last) {
        sendHandlerError(
          this.deps,
          'frozen:verify',
          'frozen:verify:error',
          msg,
          new Error(
            'The sas holds no mapping of the last load: nothing names the records to verify. Load the dataset again, then verify.',
          ),
          { code: 'NO_LOAD' },
        );
        return;
      }
      // The records the mapping names are counted against the contract of the
      // load that wrote them, or not at all. A load that stopped part way
      // keeps its mapping and writes no contract: verified after it, its
      // records were judged by the contract of the load before, and the
      // verdict was written into the manifest.
      //
      // What to do names the reload and the removal, which the panel and the
      // command line both offer. It said to load the dataset again, and a load
      // that is not a reload writes it again beside what the stopped load
      // wrote, which stays in the org.
      const counting = contractOfLoad(guard, contractPath, last);
      if (counting === undefined) {
        sendHandlerError(
          this.deps,
          'frozen:verify',
          'frozen:verify:error',
          msg,
          new Error(
            'The last load stopped part way — it was cancelled, or failed once it had written — and wrote no counting contract: the one in the sas counts an earlier load, and would judge this one by it. Reload the dataset, which deletes or finds again what the stopped load wrote, or delete what that load created before loading the dataset again; then verify. Loaded again without a reload, the dataset would go in beside what the stopped load wrote.',
          ),
          { code: 'LOAD_STOPPED' },
        );
        return;
      }
      // A dataset extracted again into the load's folder since is not the one
      // it loaded: judged by it, a load was failed for keys it never had, and
      // the verdict went into the new dataset's manifest. Verified by the
      // load's counting contract alone, and said so: so is a load whose
      // dataset an extraction took away without an end.
      const since = lastRun ? await datasetSince(lastRun) : undefined;
      if (since) {
        throttledProgress({ phase: 'verify', status: 'done', progress: 0, message: since.said });
      }
      // A replay's records are told by its checkpoint converted again, as the
      // replay asked: its person accounts' contacts are checked with them.
      const { dataset } = since
        ? { dataset: undefined }
        : lastRun
          ? await readFrozenDataset(lastRun.datasetDir, guard)
          : await source.read(guard);
      await this.runVerification(msg, {
        orgId: parsed.targetOrgId,
        contractPath: counting,
        ...(lastRun && !since ? { manifestPath: lastRun.manifestPath } : {}),
        ...(since ? { datasetNotChecked: notCheckedOf(since, last) } : {}),
        dataset,
        mappingStore,
        config,
        onProgress: throttledProgress,
      });
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'frozen:verify', 'frozen:verify:error', msg, err, {
        code: this.errorCodeFor(err, 'VERIFY_ERROR'),
        extraPayload: this.errorDetailOf(err),
        retryable: err instanceof TimeoutError,
      });
    }
  }

  /** Shared verification runner (chained after load + standalone verify). */
  private async runVerification(
    msg: InboundRequest,
    args: Parameters<FrozenDatasetHandler['verifyLoad']>[0],
  ): Promise<void> {
    this.postVerification(msg, await this.verifyLoad(args));
  }

  /**
   * Verify a load, read-only, and keep the verdict as its org's last: what it
   * found, or what kept it from running. Posts nothing.
   */
  private async verifyLoad(args: {
    orgId: string;
    contractPath: string;
    /** The manifest the verdict is written into: none for a replay. */
    manifestPath?: string;
    /** What the presence keys and person accounts are checked by: none for a dataset extracted since. */
    dataset: FrozenDataset | undefined;
    /** Why they are not, said in the verdict of each check that was not made. */
    datasetNotChecked?: DatasetNotChecked;
    mappingStore: SasReferenceIdMappingStore;
    config: FrozenProjectConfig;
    onProgress: (event: FrozenLoadProgressEvent) => void;
  }): Promise<{ verdict: PostLoadVerdict } | { error: unknown }> {
    try {
      const verifier = new PostLoadVerifier({
        orgAccess: this.buildTargetOrgAccess(),
        sasGuard: new SasPathGuard(),
      });
      const mapping = await args.mappingStore.load();
      const verdict = await verifier.verify({
        orgId: args.orgId,
        contractPath: args.contractPath,
        ...(args.dataset ? { dataset: args.dataset } : {}),
        mapping,
        mandatoryLookups: args.config.mandatoryLookups,
        excludedFields: args.config.excludedFields,
        presenceKeys: args.config.presenceKeys,
        ...(args.datasetNotChecked !== undefined
          ? { datasetNotChecked: args.datasetNotChecked }
          : {}),
        ...(args.manifestPath !== undefined ? { manifestPath: args.manifestPath } : {}),
        author: 'sandforge',
        onProgress: args.onProgress,
      });
      const measured = {
        status: verdict.status,
        measuredAt: verdict.measuredAt,
        ...(checksNotMade(verdict.checks).length > 0 ? { notChecked: true as const } : {}),
      };
      asOneChange(this.deps.configStore, () => this.recordLastVerify(args.orgId, measured));
      return { verdict };
    } catch (err: unknown) {
      return { error: err };
    }
  }

  /** Post what {@link verifyLoad} found, or why it could not run. */
  private postVerification(
    msg: InboundRequest,
    verified: { verdict: PostLoadVerdict } | { error: unknown },
  ): void {
    if ('verdict' in verified) {
      const { verdict } = verified;
      const response = buildResponse(this.deps, msg, 'frozen:verify:result', { verdict });
      this.deps.broker.postToWebview(response);
      return;
    }
    const err = verified.error;
    sendHandlerError(this.deps, 'frozen:verify', 'frozen:verify:error', msg, err, {
      code: this.errorCodeFor(err, 'VERIFY_ERROR'),
      extraPayload: this.errorDetailOf(err),
      retryable: err instanceof TimeoutError,
    });
  }

  // ── frozen:remove ──────────────────────────────────────────────────────

  /**
   * Remove from its target org the records the last load created, as the sas
   * mapping names them — never what the request names: the request says which
   * load, the mapping says what it created, and nothing it linked or reused
   * goes. A removal that left some of them in the org — kept, or refused —
   * is followed by one of what it left. Once the last load's records all
   * went, or when it created none, the load removed is the newest one before
   * it whose records the loads after it left in the org: see
   * {@link loadToRemove}.
   *
   * Refused before anything is read from the org when no load wrote a mapping,
   * when the mapping holds another load than the one confirmed, predates loads
   * keeping what they created, had its records all removed already, holds
   * nothing created, or is being removed now. A sweep asked of a load whose
   * records all went runs alone, as of a Forge run: asked again after a removal
   * whose sweep alone failed, it was refused as nothing to do, what that sweep
   * was to take still in the org. Then Production Guard judges the
   * delete — a production org is refused, a missing guard refuses too — the
   * target is asked whether it is still the org the load wrote to, and Forge's
   * removal runs: children before their parents, what records staying in the
   * org depend on kept, what changed since the load kept unless included. What
   * the target runs as they go is listed by the confirmation, from
   * `frozen:remove:automation`; asked to mute it, the removal reads it again on
   * what it and its sweep delete, and holds the lease from before its first
   * delete to its end. It
   * runs on the registry and in Live Operations, under the id of the request,
   * where Cancel — Live Operations' or the removal card's — stops it before
   * its next call to the org. The audit trail records it whatever the outcome;
   * the mapping forgets the records that went, keeps what the removal left on
   * the others for the next one, and is marked once records went, so the
   * removal is not offered again once none is left.
   */
  private async handleRemove(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenRemovePayloadSchema,
      msg,
      'frozen:remove:error',
      this.deps,
    );
    if (!parsed) return;
    const source = await this.sourceOf(msg, parsed, 'frozen:remove:error', 'mapping');
    if (!source) return;
    const refuse = (message: string, code: string): void => this.refuseRemove(msg, message, code);

    let store: SasReferenceIdMappingStore;
    let recorded: RecordedLoad[];
    let load: RecordedLoad | undefined;
    try {
      store = source.mappingStore(new SasPathGuard());
      recorded = await store.loadsToTakeBack();
      load = loadAsked(recorded, parsed.loadedAt);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'frozen:remove', 'frozen:remove:error', msg, err, {
        code: this.errorCodeFor(err, 'REMOVE_ERROR'),
      });
      return;
    }
    const refused = removalRefusalOf(load, parsed);
    const sweepAlone = parsed.sweep === true && sweepsAlone(refused?.code, load);
    if ((refused && !sweepAlone) || !load) {
      const said = await refusedForItsJobs(refused, load, {
        guarded: (orgId) => this.removalGuardRefusals(orgId, 0).length > 0,
        read: (of) => this.readLoadJobs(store, of.orgId, openCallsOfLoad(of)),
      });
      if (said) refuse(said.message, said.code);
      return;
    }
    // What an earlier removal left, when one did: a removal that ended
    // partial marked the load, and the next one was refused as done already
    // while the status still counted the records it left.
    const plan = loadRecordsLeft(load);
    const claim = store.filePath;
    if (this.removing.has(claim)) {
      refuse('The records of this load are being deleted already.', 'DUPLICATE');
      return;
    }
    // Claimed before Production Guard is consulted: its confirmation waits on
    // a person, and a second click meanwhile would ask, and remove, twice.
    this.removing.add(claim);
    // Held as long, under the id the removal will run under: the card offers
    // Cancel as soon as it asks, and a cancel sent while the guard asked was
    // refused as a removal not found — which then ran once confirmed.
    const pending = this.registry?.holdUntilStart(msg.id);
    try {
      await this.removeLoad(msg, {
        store,
        load,
        plan,
        includeChanged: parsed.includeChanged === true,
        sweep: parsed.sweep === true,
        sweepLate: parsed.sweep === true && parsed.sweepLate === true,
        sweepUntied: parsed.sweep === true && parsed.sweepUntied === true,
        alongside: parsed.sweep === true ? loadsSweptWith(recorded, load) : [],
        muteAutomation: parsed.muteAutomation === true,
        pending,
        audit: removalAuditOf(source),
      });
    } finally {
      this.removing.delete(claim);
      pending?.release();
    }
  }

  // ── frozen:remove:automation ───────────────────────────────────────────

  /**
   * What the target runs as a removal of the load takes its records back, for
   * the confirmation to list before the user types the org's name, and for the
   * command line's `--preview`: on the objects each step of the removal writes,
   * and those a sweep ticked with it deletes, which the page names as its list
   * reads them. Refused, before the org is read, as the removal is. Read only.
   *
   * A removal deletes, and the target runs what fires on a delete: a Frozen
   * removal read nothing of it, and its flows ran with no question and no way
   * to keep them quiet, where Forge's, Sync's and Seed's list them and offer the
   * box that mutes them. So does a reload's purge, asked with `reload`: read
   * for what every load before it left, and what names one load does not refuse it.
   */
  private async handleRemoveAutomation(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenRemoveAutomationPayloadSchema,
      msg,
      'frozen:remove:automation:error',
      this.deps,
    );
    if (!parsed) return;
    const source = await this.sourceOf(msg, parsed, 'frozen:remove:automation:error', 'mapping');
    if (!source) return;
    const { config } = source;
    try {
      const store = source.mappingStore(new SasPathGuard());
      let steps: ForgeRemovalSteps;
      /** The purge's own steps, said apart from what the reload's sweep deletes. */
      let purge: ForgeRemovalSteps | undefined;
      if (parsed.reload === true) {
        // What a sweep asked with the reload takes is deleted around the
        // purge, and fires as much.
        steps = await this.purgeStepsOf(store, config, parsed.sweptObjects ?? []);
        if ((parsed.sweptObjects ?? []).length > 0) purge = await this.purgeStepsOf(store, config);
      } else {
        const load = loadAsked(await store.loadsToTakeBack(), parsed.loadedAt);
        const refused = removalRefusalOf(load, parsed);
        // What a sweep alone deletes fires as much as what goes with a removal.
        const sweepAlone = parsed.sweptObjects !== undefined && sweepsAlone(refused?.code, load);
        if ((refused && !sweepAlone) || !load) {
          if (refused) {
            sendHandlerError(
              this.deps,
              'frozen:remove:automation',
              'frozen:remove:automation:error',
              msg,
              new Error(refused.message),
              { code: refused.code },
            );
          }
          return;
        }
        steps = removalStepsOfLoad(loadRecordsLeft(load), parsed.sweptObjects ?? [], load);
      }
      const reader = this.targetAutomation;
      const automation = await new TimeoutManager(SWEEP_AUTOMATION_TIMEOUT_MS).withTimeout(
        'frozen:remove:automation',
        () => reader.read(parsed.targetOrgId, steps.delete ?? []),
      );
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:remove:automation:response', {
          loadedAt: parsed.loadedAt,
          automation,
          steps,
          ...(purge ? { purge } : {}),
        }),
      );
    } catch (err: unknown) {
      sendHandlerError(
        this.deps,
        'frozen:remove:automation',
        'frozen:remove:automation:error',
        msg,
        err,
        {
          code:
            err instanceof TimeoutError ? 'TIMEOUT' : this.errorCodeFor(err, 'AUTOMATION_ERROR'),
          retryable: true,
        },
      );
    }
  }

  /**
   * What a reload's purge writes, step by step: what every load recorded into
   * the org left for a removal. What the configuration has it deactivate is no
   * delete. What the reload finds again by its keys it does not delete either,
   * which is known only once it has read the target: said here, it is said of
   * an object the purge may spare. A target refreshed since took those records
   * with it, and leaves a sweep nothing to take.
   *
   * @param swept - The objects a sweep asked with the reload deletes records of.
   */
  private async purgeStepsOf(
    store: SasReferenceIdMappingStore,
    config: FrozenProjectConfig,
    swept: readonly string[] = [],
  ): Promise<ForgeRemovalSteps> {
    if (await store.isStale()) return removalStepsOfLoad([], []);
    const deactivated = config.undeletableObjects ?? {};
    const left = (await store.recordedLoads())
      .flatMap((load) => loadRecordsLeft(load))
      .filter(({ objectApiName }) => !Object.hasOwn(deactivated, objectApiName));
    return removalStepsOfLoad(left, swept);
  }

  // ── frozen:remove:preview ──────────────────────────────────────────────

  /**
   * What a removal of the load would do, read as {@link handleRemove} reads
   * it before its first write, and nothing written, to the org or to the sas:
   * refused first, before the org is read, as the removal is — no load
   * recorded, another load since the one named, one recorded before loads
   * kept what they created, none of its records left to take — then Forge's
   * removal, stopped before its first write (`RunRemovalOptions.previewOnly`),
   * per object. Nothing is asked: Production Guard is not consulted for a
   * confirmation, and what it would refuse is said among the refusals, with a
   * target refreshed since the load, which a removal refuses too. No run is
   * started, and nothing goes into the audit trail. Asked with its sweep, what
   * that sweep takes holds none of the load's records, as in the removal.
   */
  private async handleRemovePreview(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenRemovePreviewPayloadSchema,
      msg,
      'frozen:remove:preview:error',
      this.deps,
    );
    if (!parsed) return;
    const source = await this.sourceOf(msg, parsed, 'frozen:remove:preview:error', 'mapping');
    if (!source) return;
    const fail = (err: unknown, code: string, retryable = false): void =>
      sendHandlerError(
        this.deps,
        'frozen:remove:preview',
        'frozen:remove:preview:error',
        msg,
        err,
        {
          code,
          retryable,
        },
      );
    try {
      const store = source.mappingStore(new SasPathGuard());
      const load = loadAsked(await store.loadsToTakeBack(), parsed.loadedAt);
      const refused = removalRefusalOf(load, parsed);
      // Its records all taken back, the removal's sweep goes alone, as the removal has it.
      const sweepAlone = parsed.sweep === true && refused?.code === 'ALREADY_REMOVED';
      if ((refused && !sweepAlone) || !load) {
        if (refused) fail(new Error(refused.message), refused.code);
        return;
      }
      const planned = loadRecordsLeft(load).reduce((sum, object) => sum + object.ids.length, 0);
      const refusals = this.removalGuardRefusals(load.orgId, planned);
      let preview: Omit<FrozenRemovalPreview, 'refusals'>;
      if (await store.isStale()) {
        // Its records went with the refresh: a removal reads none of them.
        refusals.push({
          code: 'TARGET_REFRESHED',
          message:
            'The target org was refreshed after the load: the refresh deleted the records it created, and a removal deletes nothing.',
        });
        preview = { ...this.unreadPreviewOf(load, parsed.includeChanged === true), planned };
      } else {
        const conn = await getJsforceConnection(
          load.orgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        );
        const sweep = parsed.sweep
          ? await this.sweepAhead(conn, load, store, parsed, removalAuditOf(source).sasMark)
          : undefined;
        preview = await this.previewRemovalOf(
          conn,
          load,
          store,
          parsed.includeChanged === true,
          sweep,
        );
      }
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:remove:preview:response', {
          preview: {
            ...preview,
            refusals: refusals.map(({ message }) => message),
            refusalCodes: refusals.map(({ code }) => code),
          },
        }),
      );
    } catch (err: unknown) {
      fail(err, this.errorCodeFor(err, 'REMOVE_PREVIEW_ERROR'), true);
    }
  }

  /**
   * What Production Guard would refuse a removal of `planned` records of the
   * load for, asked without a confirmation, under the code the removal is
   * refused with: nothing for a sandbox or a Developer Edition org, the
   * delete of a production org refused, and without the guard, everything.
   * A delete it would ask about, of a production org whose override lets it
   * through, is declined where the question is answered no without anyone
   * asked — a command line's —, as the removal then ends `GUARD_DECLINED`:
   * the preview said nothing of it.
   */
  private removalGuardRefusals(
    orgId: string,
    planned: number,
  ): Array<{ code: string; message: string }> {
    const productionGuard = this.deps.infraServices?.productionGuard;
    if (!productionGuard) return [{ ...PRODUCTION_GUARD_MISSING }];
    const orgTier = this.targetTier(orgId);
    const check = productionGuard.check({
      orgId,
      orgTier,
      operation: 'delete',
      objectName: 'the records a Frozen load created',
      recordCount: planned,
      module: 'frozen',
    });
    if (!check.allowed) {
      return [
        {
          code: 'GUARD_BLOCKED',
          message: `Operation blocked by Production Guard: ${check.blockedReason ?? check.impactSummary}`,
        },
      ];
    }
    const declined = productionGuard.declinedWithoutAsking(check, orgTier);
    return declined === undefined
      ? []
      : [
          {
            code: 'GUARD_DECLINED',
            message:
              `Production Guard asks before this delete, and its question is answered no: ` +
              `${declined} (${check.impactSummary}). Nothing would be deleted.`,
          },
        ];
  }

  /**
   * What a removal of `load` would do, read before its first write and
   * nothing written: Forge's removal of the records the mapping says the load
   * created and no removal took yet, stopped before its first write, dated as
   * the removal dates the load (`removalSpanOf`), what hangs from them read as
   * it reads it. With what it would leave of the load's calls no answer came for.
   *
   * @param sweep - The sweep asked with the removal, once it read what it takes.
   */
  private async previewRemovalOf(
    conn: Awaited<ReturnType<typeof getJsforceConnection>>,
    load: RecordedLoad,
    store: SasReferenceIdMappingStore,
    includeChanged: boolean,
    sweep?: SweepParts,
  ): Promise<Omit<FrozenRemovalPreview, 'refusals'>> {
    const plan = loadRecordsLeft(load);
    const outcome = await removeRunRecords(
      this.removalReadsIn(datesIn(load.orgId), removalOrg(conn, 'frozen:remove:preview')),
      plan,
      {
        ...removalSpanOf(load),
        includeChanged,
        ...(sweep ? { automationMade: sweep.wouldTake } : {}),
        previewOnly: true,
        previewHeld: true,
        sayTakenUnderKept: true,
      },
    );
    if (!outcome.preview) throw new Error('The removal preview stopped before it was through.');
    const runGoes = takenByRemoval(plan, outcome);
    const calls = await removalCallsAhead({
      store,
      load,
      removal: removalOrg(conn, 'frozen:remove:preview'),
      parts: sweep,
      runGoes,
      bulkThreshold: robustnessConfigOf(this.deps).bulk.threshold,
    });
    return {
      ...this.unreadPreviewOf(load, includeChanged),
      planned: plan.reduce((sum, object) => sum + object.ids.length, 0),
      objects: previewedObjects(outcome.preview.objects),
      userNames: outcome.preview.userNames,
      ...calls.said,
      ...(calls.left ? { leavesCallOpen: true as const } : {}),
      ...(sweep ? { sweepEnd: sweepEndWith(sweep, runGoes) } : {}),
    };
  }

  /** The sweep asked with the load's removal, once it has read what it would take; nothing deleted. */
  private async sweepAhead(
    conn: Awaited<ReturnType<typeof getJsforceConnection>>,
    load: RecordedLoad,
    store: SasReferenceIdMappingStore,
    asked: { includeChanged?: boolean; sweepLate?: boolean; sweepUntied?: boolean },
    sasMark: string | undefined,
  ): Promise<SweepParts> {
    const org = this.removalReadsIn(
      datesIn(load.orgId),
      sweepOrgOf(conn, 'frozen:remove:preview sweep'),
    );
    const sweptWith = new Set(
      [load, ...loadsSweptWith(await store.recordedLoads(), load)].map(({ endedAt }) => endedAt),
    );
    const parts = sweepParts(
      org,
      await this.sweepInputOfLoad(org, load, undefined, store, sweptWith, sasMark),
      {
        includeChanged: asked.includeChanged === true,
        removalSpans: load.removalSpans ?? [],
        sweepLate: asked.sweepLate === true,
        sweepUntied: asked.sweepUntied === true,
      },
    );
    await parts.ask();
    return parts;
  }

  /** A preview of the load's removal with nothing read of the org: its load, and what stays. */
  private unreadPreviewOf(
    load: RecordedLoad,
    includeChanged: boolean,
  ): Omit<FrozenRemovalPreview, 'refusals'> {
    const keptByThePlatform = loadRecordsKept(load);
    return {
      loadedAt: load.endedAt,
      includeChanged,
      planned: 0,
      objects: [],
      userNames: {},
      ...(load.removal ? { leftBy: load.removal.removedAt } : {}),
      ...(keptByThePlatform.length > 0 ? { keptByThePlatform } : {}),
    };
  }

  /**
   * Why a reload, which replaces the loads before it, may not start, or
   * undefined when it may: a removal of them would leave records in the org —
   * kept as changed since the load, of an object the user may not delete, out
   * of the user's sight, unread — or one of them was recorded before loads
   * kept what they created: loaded again beside what they leave, the dataset
   * would stand in the target twice, and the reload's purge would delete what
   * someone changed since, which the removal keeps. Read with the removal's
   * own preview of each load whose records are still to take, before
   * anything is written. The panel's Reload is asked as the command line's
   * is: it sent a reload alone, which purged without a word the records
   * someone had changed since the load. A load that is no reload, a pilot,
   * which purges nothing, and a target refreshed since its loads, which took
   * their records, are not asked.
   *
   * The preview reads what hangs from their records too, as the removal reads
   * it (`previewHeld`): a record that stays under one of them — made by hand
   * since the load, older and moved under it — holds it, as it holds it from a
   * removal. Read without it, the purge deleted an account of the load and
   * the contact made by hand under it went with it, unsaid, the reload a
   * success. A record of another load the reload replaces goes with the
   * record it hangs from, as the purge takes it too; what the target's
   * automation likely made for a load holds nothing when the reload sweeps
   * it, as the sweep takes it first.
   *
   * What the purge's deletes take along that the loads did not write, come
   * with their records as they wrote — a contact a trigger made with an
   * account of a load —, is read by the same preview, and said back per
   * object purged (`cameAlong`): the purge took it along unsaid.
   *
   * @param goneFirst - Asked of a preview alone: the records taken back
   *   before the reload runs, which hold nothing then — what an environment's
   *   apply takes back before it reloads. A reload that runs reads what is
   *   still there.
   * @returns The refusal, under {@link REPLACE_LEAVES_RECORDS}; or the failure
   *   of the reads that would tell, which refuses the request too; else what
   *   the purge takes along that came with the loads' records, when it takes any.
   */
  private async replaceRefusal(
    request: { targetOrgId: string; reload?: boolean; pilot?: boolean; sweep?: boolean },
    source: Pick<LoadSource, 'mappingStore' | 'config'>,
    goneFirst: readonly string[] = [],
  ): Promise<
    | { error: unknown; code: string; retryable: boolean; leaves?: FrozenLoadLeaves[] }
    | { cameAlong: NonNullable<FrozenLoadReportInfo['purge']['cameAlong']> }
    | undefined
  > {
    if (request.reload !== true || request.pilot === true) return undefined;
    let refusal: string | undefined;
    let leaves: FrozenLoadLeaves[] | undefined;
    const cameAlong: NonNullable<FrozenLoadReportInfo['purge']['cameAlong']> = {};
    try {
      const store = source.mappingStore(new SasPathGuard());
      const loads = await store.recordedLoads();
      if (loads.length === 0 || (await store.isStale())) return undefined;
      if (loads.some((load) => !load.created)) {
        refusal =
          'A load recorded before loads kept what they created is in this sas: which of its records it created cannot be told, and a reload leaves in place those it may have linked, so it would not replace that load whole, and no removal deletes it. Refresh the sandbox to start again from its copy, or find the records the loading user created that day and delete them yourself, then load without reloading. Nothing was written.';
      } else {
        const conn = await getJsforceConnection(
          request.targetOrgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        );
        const replaced = loads.filter((load) => loadRecordsLeft(load).length > 0);
        const records = replaced.flatMap((load) => loadRecordsLeft(load));
        const gone = new Set(goneFirst.map((id) => id.slice(0, 15)));
        const goingKeys = new Set([
          ...records.flatMap((object) => object.ids.map((id) => id.slice(0, 15))),
          ...gone,
        ]);
        // What the purge deactivates, or an earlier one did, stays, and what it hangs from with it.
        const declared = source.config.undeletableObjects ?? {};
        const { inPlace, stillActive } = await deactivatedInPlace(
          deactivatedHoldReads(this.buildTargetOrgAccess(), request.targetOrgId),
          records,
          declared,
          gone,
        );
        /** The preview of a removal of `load`, as `asked`. */
        const previewOf = async (load: RecordedLoad, asked: Partial<RunRemovalOptions>) => {
          const { preview, previewMadeByAutomation: madeByAutomation } = await removeRunRecords(
            this.removalReadsIn(datesIn(load.orgId), removalOrg(conn, 'frozen:load:replace')),
            loadRecordsLeft(load),
            {
              ...removalSpanOf(load),
              includeChanged: false,
              previewOnly: true,
              previewHeld: true,
              ...asked,
            },
          );
          if (!preview) throw new Error('The removal preview stopped before it was through.');
          return { objects: preview.objects, ...(madeByAutomation ? { madeByAutomation } : {}) };
        };
        const previews: Array<RemovalPreviewed & { objects: RemovalPreviewObject[] }> = [];
        for (const load of replaced) {
          const preview = await previewOf(load, {
            keptInPlace: inPlace,
            goesWithParent: (row) =>
              typeof row.Id === 'string' && goingKeys.has(row.Id.slice(0, 15)),
          });
          previews.push(preview);
          for (const { objectApiName, cameAlong: came } of preview.objects) {
            if (!came) continue;
            const was = cameAlong[objectApiName];
            cameAlong[objectApiName] = {
              count: (was?.count ?? 0) + came.count,
              objects: [...new Set([...(was?.objects ?? []), ...came.objects])],
            };
          }
        }
        refusal = leavesRecordsRefusal(previews, request.sweep === true, declared, stillActive);
        if (refusal !== undefined) {
          // The removal it sends to takes one load, and deactivates nothing.
          const asRemoved = replaced.length === 1 && inPlace.size + gone.size === 0;
          leaves = await leavesOfLoads(
            replaced,
            (load, { includeChanged, sweptFirst }) =>
              previewOf(load, {
                includeChanged,
                ...(sweptFirst ? { automationMade: sweptFirst } : {}),
              }),
            asRemoved ? previews : [],
          );
        }
      }
    } catch (err: unknown) {
      return { error: err, code: this.errorCodeFor(err, 'LOAD_ERROR'), retryable: true };
    }
    if (refusal !== undefined) {
      const error = new Error(refusal);
      return { error, code: REPLACE_LEAVES_RECORDS, retryable: false, leaves };
    }
    return Object.keys(cameAlong).length > 0 ? { cameAlong } : undefined;
  }

  /** The Bulk API jobs among the calls open of loads into `orgId`, read back by their ids. */
  private async readLoadJobs(
    store: SasReferenceIdMappingStore,
    orgId: string,
    open: readonly StoppedCall[],
  ): Promise<LoadJobRead[]> {
    if (!open.some(({ call }) => call.job !== undefined)) return [];
    const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
    return readLoadJobs(store, open, jsforceBulk(conn));
  }

  /** Answer a `frozen:remove` that removes nothing, on its error channel. */
  private refuseRemove(msg: InboundRequest, message: string, code: string): void {
    sendHandlerError(this.deps, 'frozen:remove', 'frozen:remove:error', msg, new Error(message), {
      code,
    });
  }

  /**
   * The removal of {@link handleRemove} once the request is known to name a
   * load whose records can be removed: Production Guard, the target's
   * identity, then the removal itself.
   */
  private async removeLoad(
    msg: InboundRequest,
    args: {
      store: SasReferenceIdMappingStore;
      load: RecordedLoad;
      plan: ForgeRunObjectRecords[];
      includeChanged: boolean;
      /** Sweep what the target's automation made for the load, around its records: see `sweepOfRemoval`. */
      sweep: boolean;
      /** With the sweep, take too what it lists as made late, or tied to nothing of the load. */
      sweepLate?: boolean;
      sweepUntied?: boolean;
      /**
       * With the sweep, the other loads it sweeps around the load's records,
       * each as its removal would: see `loadsSweptWith`.
       */
      alongside: readonly RecordedLoad[];
      /** Mute what it fires, what its sweep deletes included, through the target's own bypass. */
      muteAutomation: boolean;
      /** The hold a cancel of the removal before it started reaches. */
      pending?: PendingStart;
      /** What its entries say of the load: a Frozen load's unless told. */
      audit?: RemovalAudit;
    },
  ): Promise<void> {
    const { store, plan, includeChanged, sweep, pending } = args;
    let load = args.load;
    const audit: RemovalAudit = args.audit ?? { module: 'frozen' };
    const orgId = load.orgId;
    const total = plan.reduce((sum, object) => sum + object.ids.length, 0);
    const refuse = (message: string, code: string): void => this.refuseRemove(msg, message, code);

    // Production Guard judges the delete before anything is read, as on every
    // write path; without it nothing is deleted.
    const productionGuard = this.deps.infraServices?.productionGuard;
    if (!productionGuard) {
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: audit.module,
        operationId: msg.id,
        orgId,
        outcome: 'stopped',
        code: PRODUCTION_GUARD_MISSING.code,
      });
      refuse(PRODUCTION_GUARD_MISSING.message, PRODUCTION_GUARD_MISSING.code);
      return;
    }
    // A sweep alone deletes none of the load's records: Production Guard
    // judges its deletes once it has found them.
    const { check, decision } =
      total > 0
        ? await consultProductionGuard(productionGuard, {
            orgId,
            // The tier the load took the org for: a Developer Edition org it may
            // load into is one it may take its records back from, as for Forge.
            orgTier: this.targetTier(orgId),
            operation: 'delete',
            objectName: plan.map((o) => o.objectApiName).join(', '),
            recordCount: total,
            module: 'frozen',
          })
        : { check: undefined, decision: 'allowed' as const };
    if (check && (decision === 'refused' || decision === 'declined')) {
      // No removal started: recorded under the id of the request, which a removal runs under.
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: audit.module,
        operationId: msg.id,
        orgId,
        outcome: 'stopped',
        guard: decision,
      });
      if (decision === 'refused') {
        refuse(
          `Operation blocked by Production Guard: ${check.blockedReason ?? check.impactSummary}`,
          'GUARD_BLOCKED',
        );
      } else {
        sendHandlerError(
          this.deps,
          'frozen:remove',
          'frozen:remove:error',
          msg,
          new Error('Operation cancelled by user (confirmation declined).'),
          { code: 'GUARD_DECLINED', retryable: true },
        );
      }
      return;
    }
    /**
     * Whether the card's Cancel came before the removal started — while the
     * guard asked, or the target was read — in which case it does not start:
     * recorded as stopped, under the code of a run cancelled before it
     * started, and answered as a removal cancelled before it deleted anything.
     */
    const cancelledBeforeStart = (): boolean => {
      if (!pending?.signal.aborted) return false;
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: audit.module,
        operationId: msg.id,
        orgId,
        outcome: 'stopped',
        guard: decision,
        code: ABORTED_BEFORE_START,
      });
      const result: FrozenRemovalResult = {
        status: 'cancelled',
        includeChanged,
        objects: [],
        finishedAt: new Date().toISOString(),
      };
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:remove:response', { result, operationId: msg.id }),
      );
      return true;
    };
    if (cancelledBeforeStart()) return;

    // Asked once the guard let the delete go: a production org it refused
    // must not have been read. A refreshed sandbox took the load's records
    // with it.
    let stale: boolean;
    try {
      stale = await store.isStale();
    } catch (err: unknown) {
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: audit.module,
        operationId: msg.id,
        orgId,
        outcome: 'failure',
        guard: decision,
      });
      sendHandlerError(this.deps, 'frozen:remove', 'frozen:remove:error', msg, err, {
        code: this.errorCodeFor(err, 'REMOVE_ERROR'),
        retryable: true,
      });
      return;
    }
    if (stale) {
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: audit.module,
        operationId: msg.id,
        orgId,
        outcome: 'stopped',
        guard: decision,
        code: 'TARGET_REFRESHED',
      });
      refuse(
        'The target org was refreshed after the load: the refresh deleted the records it created, and nothing more is deleted.',
        'TARGET_REFRESHED',
      );
      return;
    }
    // A Bulk API job of the load no answer came for: what it created joins the
    // load, which is more than the removal confirmed was to take.
    const jobs = await this.readLoadJobs(store, orgId, openCallsOfLoad(load)).catch(() => []);
    if (recordsJoined(jobs) > 0) {
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: audit.module,
        operationId: msg.id,
        orgId,
        outcome: 'stopped',
        guard: decision,
        code: LOAD_JOB_ENDED,
      });
      refuse(jobEndedWords(jobs), LOAD_JOB_ENDED);
      return;
    }
    if (jobs.some((job) => job.answered)) {
      load = await loadOnceItsJobsAnswered(store, load);
    }
    if (cancelledBeforeStart()) return;

    // The id of the request that started it, as a load runs under its own:
    // the removal card knows it, and its Cancel reaches the registry's
    // controller below as Live Operations' does. Minted here, it was an id
    // the card never saw, and only Live Operations could stop the removal.
    const operationId = msg.id;
    const description =
      total > 0
        ? `Deleting ${total} record(s) a Frozen load created`
        : "Deleting what the target's automation made for a Frozen load";
    const abortController = new AbortController();
    let settle: (err?: unknown) => void = () => {};
    const tracked = new Promise<void>((resolve, reject) => {
      settle = (err) => (err === undefined ? resolve() : reject(err));
    });
    // The registry attaches its own handlers; this only prevents an unhandled
    // rejection when no registry has been injected.
    tracked.catch(() => {});
    sendOperationStarted(this.deps, operationId, 'frozen', description, {
      action: 'cleanup_delete',
      orgId,
    });
    this.registry?.register(operationId, 'frozen', description, tracked, abortController);
    this.liveTracker?.register(operationId, 'frozen', description, total);
    /** What the removal failed on, so the registry lists it as failed. */
    let runError: unknown;
    /** The sweep asked with the removal, in its parts around the load's records. */
    let sweeping: RemovalSweep | undefined;
    /** The sweeps of the other loads it sweeps with it, in the same parts: see `loadsSweptWith`. */
    const alongside: SweepOfALoad[] = [];
    /** What the removal muted of the target's automation, when it was asked to. */
    let mutedAutomation: MutedAutomation | undefined;

    try {
      const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
      const sweptWith = new Set([load, ...args.alongside].map((swept) => swept.endedAt));
      const among = new SweepsInOneGo();
      // Made by the removal in its parts: the first once it has read the
      // load's records — a child the sweep deletes under one of them restamps
      // that record when a roll-up counts it, which read afterwards was a
      // change since the load —, what goes with them holding none of them
      // back, and the last once they are gone.
      const dates = datesIn(orgId);
      sweeping = sweep
        ? await this.sweepOfRemoval({
            conn,
            dates,
            load,
            store,
            includeChanged,
            sweepLate: args.sweepLate === true,
            sweepUntied: args.sweepUntied === true,
            audit,
            signal: abortController.signal,
            guard: productionGuard,
            operationId,
            // A sweep alone has no entry of the removal's to name its mute.
            muted: () => (total === 0 ? mutedAutomation : undefined),
            sweptWith,
            among,
          })
        : undefined;
      // Each load kept for what a reload's sweep left of it is swept with this
      // one, in the same parts, as the reload sweeps every load it replaces:
      // run for real, the removal swept the last load's window alone, and the
      // tasks the reloads' sweeps had left stayed until deleted by hand.
      for (const [index, other] of (sweeping ? args.alongside : []).entries()) {
        alongside.push({
          loadedAt: other.endedAt,
          org: removalOrg(conn, 'frozen:remove'),
          sweep: await this.sweepOfRemoval({
            conn,
            dates,
            load: other,
            store,
            includeChanged,
            sweepLate: args.sweepLate === true,
            sweepUntied: args.sweepUntied === true,
            audit,
            signal: abortController.signal,
            guard: productionGuard,
            // One entry per load swept, apart in the audit trail.
            operationId: `${operationId}-${index + 2}`,
            muted: () => undefined,
            sweptWith,
            among,
          }),
        });
      }
      const sweepParts = sweeping;
      const sweeps = [...(sweeping ? [sweeping] : []), ...alongside.map(({ sweep }) => sweep)];
      /** Each sweep's part in turn: whether any deleted anything. */
      const inTurn = async (part: (sweep: RemovalSweep) => Promise<boolean>): Promise<boolean> => {
        let wrote = false;
        for (const one of sweeps) if (await part(one)) wrote = true;
        return wrote;
      };
      // The sweep reads what it takes and asks Production Guard here, before
      // the lease: a person answering holds no permission set assigned. It
      // deletes at its turn, once the removal has read the load's records.
      for (const one of sweeps) await one.ask();
      // Asked to mute, or on the command line, the removal reads what its
      // deletes fire, what the sweep deletes among them, plans the mute from
      // it, and takes the lease before its first delete; it is given back as
      // the removal ends, whatever it ended on. Refused, nothing goes. The
      // panel's confirmation listed what fires before the org's name was typed:
      // what a mute silences is read here, on what the sweep really takes. A
      // stop while the sweep read asks nothing: the removal stops at its next
      // call. A sweep alone that found nothing to take fires nothing.
      let removalMute: RunMute | undefined;
      const asker = this.removalAsker;
      const steps = removalStepsOfLoad(
        plan,
        sweeps.flatMap((one) => one.takes),
        load,
      );
      if (
        (args.muteAutomation || asker) &&
        !abortController.signal.aborted &&
        (steps.delete ?? []).length > 0
      ) {
        const reader = this.targetAutomation;
        const read = await new TimeoutManager(SWEEP_AUTOMATION_TIMEOUT_MS)
          .withTimeout('frozen:remove automation', () => reader.read(orgId, steps.delete ?? []))
          .catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
        if (args.muteAutomation) {
          removalMute = await muteForRun(async () => muteOrgOf(conn), read, {
            ...this.muteLeases,
            writes: removalStepsWrites(steps),
          });
        }
        const stop = await asker?.({ read, steps, mute: removalMute });
        if (stop) throw new RemovalStopped(stop);
      }
      mutedAutomation = removalMute?.muted;
      let held: HeldMute | undefined;
      // The lease, taken right before the first delete, once every question
      // is answered: the removal asks what to do of the records its user may
      // not delete after reading them, and a lease taken before it kept the
      // sets assigned while the question stayed open, for nothing once it was
      // answered no. A stop before then assigns nothing.
      const takeLease = async (): Promise<void> => {
        const prepared = removalMute?.prepared;
        if (!prepared || abortController.signal.aborted) return;
        held = await prepared.acquire(operationId);
        mutedAutomation = held.outcome;
      };
      const org = this.removalReadsIn(dates, removalOrg(conn, 'frozen:remove'));
      // Nothing of the load to remove: the sweep alone, and no record of it goes.
      const sweepAlone = async (): Promise<RunRemovalOutcome> => {
        await takeLease();
        await inTurn((one) => one.first());
        await inTurn((one) => one.afterRemoval());
        return NOTHING_REMOVED;
      };
      const outcome = await (
        total === 0
          ? sweepAlone()
          : removeRunRecords(org, plan, {
              ...removalSpanOf(load),
              ...(sweepParts
                ? {
                    // The removal's sizes and smaller calls, which every
                    // sweep spends with it.
                    sweep: (splitting) => inTurn((one) => one.first(splitting)),
                    afterRemoval: (splitting) => inTurn((one) => one.afterRemoval(splitting)),
                    // The other loads' records all went: what their sweeps
                    // take holds none of this one's back.
                    automationMade: sweepParts.automationMade,
                  }
                : {}),
              onUndeletable: undeletableAsker(this.deps, orgId, 'frozen:remove'),
              beforeFirstWrite: takeLease,
              includeChanged,
              sayTakenUnderKept: true,
              signal: abortController.signal,
              onProgress: (settled, of, objectApiName) => {
                const percent = Math.min(100, Math.round((settled / Math.max(of, 1)) * 100));
                sendOperationProgress(this.deps, operationId, percent, settled, of, objectApiName);
                // A removal cancelled from Live Operations finishes its call to the
                // org; the registry has recorded the stop and hears no more of it.
                if (!abortController.signal.aborted) {
                  this.registry?.updateProgress(operationId, percent);
                }
                this.liveTracker?.updateProgress(operationId, percent, settled, of, objectApiName);
              },
            })
      ).finally(async () => {
        if (held) mutedAutomation = await held.release();
      });
      // What the sweep did, in all its parts, recorded beside the removal.
      const sweepResult = await sweeping?.settle();
      // The load's calls no answer came for, each settled once that sweep left nothing of it there.
      const removal = removalOrg(conn, 'frozen:remove');
      const calls = await removalCallsOf({
        store,
        load,
        removal,
        sweeping,
        sweep: sweepResult,
        bulkThreshold: robustnessConfigOf(this.deps).bulk.threshold,
      });
      const otherLoadSweeps = await this.settleReloadSweeps(alongside);
      // A removal after one that marked the load takes what that one left:
      // the result and the audit trail say so, with when it ended.
      const leftBy = load.removal?.removedAt;
      // What the load created that the platform does not delete was never
      // sent: said as kept, never counted as refused. Sent, the business
      // hours of a load were refused, and the removal ended partial.
      const keptByThePlatform = loadRecordsKept(load);
      // The sweep has its own entry in the audit trail: this one says what
      // became of the load's records.
      const ownStatus = removalStatus(outcome.objects, outcome.cancelled);
      const result: FrozenRemovalResult = {
        status: loadRemovalStatus(
          ownStatus,
          [sweepResult, ...otherLoadSweeps.map((swept) => swept.result)],
          calls.left,
        ),
        includeChanged,
        objects: outcome.objects,
        finishedAt: new Date().toISOString(),
        ...(leftBy ? { leftBy } : {}),
        ...(sweepResult ? { sweep: sweepResult } : {}),
        ...(otherLoadSweeps.length > 0 ? { otherLoadSweeps } : {}),
        ...(await automationNames(removal, [...outcome.objects, ...(sweepResult?.objects ?? [])])),
        ...(keptByThePlatform.length > 0 ? { keptByThePlatform } : {}),
        ...(mutedAutomation ? { mutedAutomation } : {}),
        ...calls.said,
      };

      // A sweep alone removed none of the load's records: its own entry says what it did.
      if (total > 0) {
        recordWriteRun(this.deps, {
          action: 'cleanup_delete',
          module: audit.module,
          operationId,
          orgId,
          outcome: removalAuditOutcome({ status: loadRemovalStatus(ownStatus, [], calls.left) }),
          guard: decision,
          objects: removalAuditObjects(result.objects),
          ...(leftBy ? { leftBy } : {}),
          ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
        });
      }

      // The mapping forgets what went, keeps what the removal left on the
      // rest and when it ran, which the next removal reads as its doing, and
      // is marked once records went, cancelled or not, adding to what the
      // removals before it took. A removal that left records in the org —
      // kept, refused, or not reached before a cancel — is offered again for
      // those; so is one that took nothing.
      const mark = removalMark(result, total, load.removal);
      // Without its sweep, the dates of the records it took kept for a sweep after it.
      if (!sweeping) await keepLoadDates(load, removal, store, abortController.signal);
      if (
        outcome.gone.length > 0 ||
        Object.keys(outcome.stamps).length > 0 ||
        outcome.span ||
        mark
      ) {
        const kept = await store.recordRemoval(load.endedAt, {
          gone: outcome.gone,
          stamps: outcome.stamps,
          ...(outcome.span ? { span: outcome.span } : {}),
          ...(mark ? { mark } : {}),
        });
        if (!kept) {
          this.deps.log(
            '[WARN] frozen:remove: a load wrote its own mapping during the removal; the removal is not recorded in it',
          );
        }
      }
      // The loads before it that a sweep took all it found of go, once they
      // name none of their records, as a reload lets them go; the others stay
      // for the next sweep.
      const took = [
        ...(sweepResult && sweepTookAll(sweepResult) ? [load.endedAt] : []),
        ...otherLoadSweeps
          .filter((swept) => sweepTookAll(swept.result))
          .map((swept) => swept.loadedAt),
      ];
      await store.letSweptGo(took).catch(() => false);

      const response = buildResponse(this.deps, msg, 'frozen:remove:response', {
        result,
        operationId,
      });
      this.deps.broker.postToWebview(response);
      // A sweep alone ends as the sweep did, or as the first of the others'
      // that left what it was to take.
      const sweptLeft = [sweepResult, ...otherLoadSweeps.map((swept) => swept.result)].find(
        (swept) => swept !== undefined && swept.status !== 'success',
      );
      const failed =
        result.status === 'failure'
          ? 'No record this load created could be deleted.'
          : total === 0 && sweptLeft
            ? (sweptLeft.refusal ?? 'The sweep left records in the org.')
            : undefined;
      if (
        result.status === 'cancelled' ||
        sweepResult?.status === 'cancelled' ||
        otherLoadSweeps.some((swept) => swept.result.status === 'cancelled')
      ) {
        sendOperationCompleted(this.deps, operationId, { aborted: true });
        this.liveTracker?.cancel(operationId);
      } else {
        sendOperationCompleted(this.deps, operationId, {
          status: failed && total === 0 ? 'failure' : result.status,
        });
        if (failed) {
          runError = new Error(failed);
          this.liveTracker?.fail(operationId, failed);
        } else if (result.status === 'partial') {
          this.liveTracker?.partial(operationId);
        } else {
          this.liveTracker?.complete(operationId);
        }
      }
    } catch (error: unknown) {
      runError = error;
      // What the sweep deleted before the removal threw is recorded all the same.
      await sweeping?.settle().catch(() => undefined);
      for (const { sweep: other } of alongside) await other.settle().catch(() => undefined);
      // A mute refused, a lease that could not be taken, or what the command
      // line's question stopped: before the first delete.
      const stopped =
        isMuteRefusedError(error) || error instanceof RemovalStopped ? error : undefined;
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: audit.module,
        operationId,
        orgId,
        outcome: stopped ? 'stopped' : 'failure',
        guard: decision,
        ...(stopped ? { code: stopped.code } : {}),
      });
      sendHandlerError(this.deps, 'frozen:remove', 'frozen:remove:error', msg, error, {
        code: stopped?.code ?? 'REMOVE_ERROR',
        retryable: true,
      });
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
      this.liveTracker?.fail(operationId, extractErrorMessage(error));
    } finally {
      settle(runError);
    }
  }

  /**
   * The sweep asked with a reload: one per load it replaces, as a removal of
   * that load makes it ({@link sweepOfRemoval}), in its parts around the
   * purge, each recorded in the audit trail beside the load. The purge took
   * what the loads before it created and left what the target's automation
   * made for them: run for real three times on the trap org, the tasks its
   * flow opens on each contact went from 30 to 60 to 90, and the removal that
   * followed swept the window of the last load alone. None of a target a
   * refresh took the loads' records from, nor of a load that does not say
   * what it created, which a reload refuses.
   */
  private async reloadSweepsOf(
    context: {
      conn: Parameters<typeof removalOrg>[0];
      dates: MovedDates;
      store: SasReferenceIdMappingStore;
      signal: AbortSignal;
      guard: ProductionGuard;
      operationId: string;
      /** What they leave whatever is asked: see `leftByReloadSweeps`. */
      leaves: SweepInput['leaves'];
      /** What the sweeps' entries say of the loads: a Frozen load's unless told. */
      audit?: RemovalAudit;
      /** What the purge they go around keeps of what someone changed of its records. */
      ahead: ChangesAhead;
    } & ReloadSweepAsked,
  ): Promise<SweepOfALoad[]> {
    if (await context.store.isStale()) return [];
    const loads = (await context.store.recordedLoads()).filter((load) => load.created);
    // Every load it replaces is swept in the same go: none is another run of the others'.
    const sweptWith = new Set(loads.map((load) => load.endedAt));
    const asked: ReloadSweepAsked = {
      includeChanged: context.includeChanged,
      sweepLate: context.sweepLate,
      sweepUntied: context.sweepUntied,
    };
    const judged = (result: ForgeSweepResult): ForgeSweepResult => reloadSweepJudged(result, asked);
    const sweeps: SweepOfALoad[] = [];
    const among = new SweepsInOneGo(context.ahead);
    for (const [index, load] of loads.entries()) {
      sweeps.push({
        loadedAt: load.endedAt,
        org: removalOrg(context.conn, 'frozen:load sweep'),
        judged,
        sweep: await this.sweepOfRemoval({
          conn: context.conn,
          dates: context.dates,
          load,
          store: context.store,
          // The reload is refused when a removal would keep records of the
          // loads changed since; what their sweep finds changed since it
          // keeps, and says, unless asked to take it, as a removal is.
          includeChanged: context.includeChanged,
          sweepLate: context.sweepLate,
          sweepUntied: context.sweepUntied,
          signal: context.signal,
          guard: context.guard,
          // One entry per load swept, apart in the audit trail.
          operationId: index === 0 ? context.operationId : `${context.operationId}-${index + 1}`,
          // The load's own entry names its mute.
          muted: () => undefined,
          sweptWith,
          among,
          leaves: context.leaves,
          judged,
          ...(context.audit ? { audit: context.audit } : {}),
        }),
      });
    }
    return sweeps;
  }

  /**
   * What each sweep asked with a reload did, per load it replaced: recorded
   * once in the audit trail beside the load, whatever the load ended on, and
   * what it found made for its load kept for the next one while the mapping
   * still records that load.
   */
  private async settleReloadSweeps(
    sweeps: ReadonlyArray<SweepOfALoad>,
  ): Promise<FrozenReloadSweep[]> {
    const settled: FrozenReloadSweep[] = [];
    for (const { loadedAt, sweep, judged, org } of sweeps) {
      const result = await sweep.settle();
      const named = await automationNames(org, result.objects);
      settled.push({ loadedAt, result: judged ? judged(result) : result, ...named });
    }
    return settled;
  }

  /**
   * The sweep of a load's removal, in its parts around the load's records
   * (`removalSweepOf`): what the target's automation made for the load, as
   * its user, tied to what the load created, that its mapping does not hold
   * — what came late or is tied to nothing only when asked too — judged by
   * Production Guard as a delete before its first one, recorded in the audit
   * trail beside the removal as a `cleanup_delete` with a `sweep` detail,
   * whatever it ended on.
   *
   * Its first part runs before the load's records go, where Forge swept
   * after a run's: a record the automation hung under one of the load's
   * would otherwise hold it back as a record that stays. Run for real, a
   * removal kept eight appointments and seven work orders for the feed items
   * the target's automation created under them during the load.
   */
  private sweepOfRemoval(context: {
    conn: Parameters<typeof removalOrg>[0];
    dates: MovedDates;
    load: RecordedLoad;
    store: SasReferenceIdMappingStore;
    includeChanged: boolean;
    sweepLate: boolean;
    sweepUntied: boolean;
    signal: AbortSignal;
    guard: ProductionGuard;
    operationId: string;
    /** What a sweep alone muted, which no entry of the removal's records. */
    muted: () => MutedAutomation | undefined;
    /** The loads swept in the same go, by when each wrote its last record: see `tiesOfLoad`. */
    sweptWith: ReadonlySet<string>;
    /** Those sweeps, each told what the others found: see `SweepsInOneGo`. */
    among: SweepsInOneGo;
    /** What it leaves whatever is asked: a reload's (`leftByReloadSweeps`). */
    leaves?: SweepInput['leaves'];
    /** How the run it is asked with judges what it did: a reload's (`reloadSweepJudged`). */
    judged?: (result: ForgeSweepResult) => ForgeSweepResult;
    /** What its entry says of the load: a Frozen load's unless told. */
    audit?: RemovalAudit;
  }): Promise<RemovalSweep> {
    const { conn, load } = context;
    const org = sweepOrgOf(conn, 'frozen:remove sweep', context.signal);
    return removalSweepOf({
      input: async () => ({
        ...(await this.sweepInputOfLoad(
          removalOrg(conn, 'frozen:remove sweep'),
          load,
          context.signal,
          context.store,
          context.sweptWith,
          context.audit?.sasMark,
          true,
        )),
        leaves: context.leaves,
      }),
      org: this.removalReadsIn(context.dates, org),
      options: {
        includeChanged: context.includeChanged,
        removalSpans: load.removalSpans,
        sweepLate: context.sweepLate,
        sweepUntied: context.sweepUntied,
        among: context.among,
      },
      guard: context.guard,
      guardOf: {
        orgId: load.orgId,
        orgTier: this.targetTier(load.orgId),
        operation: 'delete',
        module: 'frozen',
      },
      onGuardDecision: (swept, guard) => {
        const result = context.judged ? context.judged(swept) : swept;
        const details = sweepAuditDetails(result, '');
        delete details.forgeId;
        const muted = context.muted();
        recordWriteRun(this.deps, {
          action: 'cleanup_delete',
          module: context.audit?.module ?? 'frozen',
          operationId: `${context.operationId}-sweep`,
          orgId: load.orgId,
          outcome: result.status === 'refused' ? 'stopped' : result.status,
          ...(guard ? { guard } : {}),
          ...(result.status === 'refused' ? { code: sweepRefusalCode(guard) } : {}),
          objects: sweepAuditObjects(result),
          details: { ...details, loadedAt: load.endedAt },
          ...(muted ? { muted: auditMutedOf(muted) } : {}),
        });
      },
      keepMade: async (...found) => {
        await context.store.recordMade(load.endedAt, ...found);
      },
    });
  }

  /**
   * What a sweep of a load's removal is told of the load, from its mapping:
   * when the target dated its writes, what it created, every record the
   * mapping holds — created, linked or reused, never swept — and what the
   * target's automation creates as the load's objects are written, read now.
   *
   * A load the target did not date as it ended — killed part way, its
   * records read back from its journal, or whose dates could not all be read
   * then — is dated by the records it created, read back now from the org and
   * its recycle bin, and by the call it was killed during (`loadWindowOf`),
   * the dates kept by a removal or a reload that sweeps (`keeps`). The sweep
   * refused it: "The target did not date this run's writes", the trap's flow
   * having opened a task on each contact of a load killed under it.
   */
  private async sweepInputOfLoad(
    org: Pick<RemovalOrg, 'query' | 'queryDeleted' | 'serverTime'>,
    load: RecordedLoad,
    signal?: AbortSignal,
    store?: Pick<SasReferenceIdMappingStore, 'loadsToTakeBack' | 'recordWindow'>,
    sweptWith: ReadonlySet<string> = new Set(),
    /** The mark of the sas the load wrote to: the project's unless given. */
    sasMark: string | undefined = this.sasMarkInUse(),
    keeps = false,
  ): Promise<SweepInput> {
    const created = loadCreatedRecords(load);
    const reader = this.targetAutomation;
    let automation: ForgeTargetAutomation | { error: string };
    try {
      automation = await new TimeoutManager(SWEEP_AUTOMATION_TIMEOUT_MS).withTimeout(
        'frozen:remove sweep automation',
        () =>
          reader.read(
            load.orgId,
            created.map((object) => object.objectApiName),
          ),
      );
    } catch (err: unknown) {
      automation = { error: extractErrorMessage(err) };
    }
    const keepIn = keeps ? store : undefined;
    const writtenBetween = await loadWindowOf(load, { org, created, signal, keepIn });
    // The sweep takes only what is tied to the load's records.
    const { ties, sweptAlong } = await this.tiesOfLoad(
      load,
      writtenBetween,
      store,
      sweptWith,
      sasMark,
    );
    const remap = new Set(
      [...load.mapping.values(), ...sweptAlong].map((recordId) => recordId.slice(0, 15)),
    );
    return withoutPlatformCopies(
      {
        writtenBetween,
        created,
        remap,
        automation: sweepAutomationOf(automation),
        ...(load.runUserId ? { runUserId: load.runUserId } : {}),
        ...calledOf(load),
        readWhoChanged: true,
        ties,
        ...(signal ? { signal } : {}),
      },
      org,
    );
  }

  /** Where the runs of the other modules on an org are read from, for a sweep to be told of them. */
  setOtherModuleRuns(runs: OtherModuleRuns): void {
    this.otherModuleRuns = runs;
  }

  /** The Frozen loads the audit trail records into an org, whichever sas they wrote to. */
  private auditedLoadsInto(orgId: string): MarkedLoad[] {
    try {
      return auditedLoadsOf(
        new AuditTrailStore(this.deps.configStore).list({ orgId, limit: AUDIT_TRAIL_LIMIT })
          .entries,
      );
    } catch {
      return [];
    }
  }

  /** The mark of the sas the saved configuration names, its loads' (`sasMarkOf`). */
  private sasMarkInUse(): string | undefined {
    const config = this.loadConfig();
    return config ? sasMarkOf(this.resolveSasDir(config)) : undefined;
  }

  /**
   * What ties a record to the load beside its records (`SweepTies`): the
   * records of the other loads this sas recorded into the same org in its
   * window, when its first removal began, and what earlier sweeps found made
   * for it. What the load's mute kept quiet its mapping does not keep.
   *
   * A load swept in the same go (`sweptWith`) — one a reload replaces with it,
   * or one a removal sweeps beside the load it removes — is no other run: what
   * is tied to nothing in its window its own sweep takes, asked the same. Its
   * records are never swept all the same, as the load's mapping's are not
   * (`sweptAlong`). On the trap org, the reload that had replaced a load two
   * minutes later counted as another run of this machine in that load's
   * window, though their writes stood a minute apart: `--sweep-untied` was
   * refused of it at that reload and at every one after, and its thirty tasks
   * were deleted by hand.
   */
  private async tiesOfLoad(
    load: RecordedLoad,
    writtenBetween: SweepInput['writtenBetween'],
    store: Pick<SasReferenceIdMappingStore, 'loadsToTakeBack'> | undefined,
    sweptWith: ReadonlySet<string>,
    sasMark: string | undefined,
  ): Promise<{ ties: SweepTies; sweptAlong: string[] }> {
    const others: LocalRun[] = [];
    const sweptAlong: string[] = [];
    const recorded = (await store?.loadsToTakeBack().catch(() => [])) ?? [];
    for (const other of recorded) {
      if (other.endedAt === load.endedAt || other.orgId !== load.orgId) continue;
      const ids = loadCreatedRecords(other).flatMap((object) => object.ids);
      if (sweptWith.has(other.endedAt)) {
        sweptAlong.push(...ids);
        continue;
      }
      const first = Date.parse(other.writtenBetween?.first ?? other.startedAt ?? other.endedAt);
      const last = Date.parse(other.writtenBetween?.last ?? other.endedAt);
      const unanswered = openCallsOfLoad(other).map(({ call }) => unansweredWrite(call));
      others.push({
        ids,
        from: first,
        to: Number.isFinite(last) ? last : first,
        ...(unanswered.length > 0 ? { action: 'frozen_load', unanswered } : {}),
      });
    }
    // The runs of the other modules on the org, and a run writing to it now.
    const calls = openCallsOfLoad(load).flatMap(({ call }) =>
      call.job === undefined ? [unansweredWrite(call)] : [],
    );
    const reach = writtenWithCalls(writtenBetween, calls);
    others.push(...(await this.otherModuleRuns(load.orgId, reach).catch(() => [runNotRead()])));
    // The loads another sas wrote into the org, which this sas's mapping
    // does not know: the audit trail records them with the sas they wrote to.
    others.push(
      ...otherSasRunsOf([...this.auditedLoadsInto(load.orgId), ...notedLoadsInto(load.orgId)], {
        sasMark,
        own: recorded.filter((other) => other.orgId === load.orgId),
      }),
    );
    const began = removalBeganOf(load.removalSpans);
    return {
      ties: {
        otherRuns: otherRunsInSweep(writtenBetween, others, calls),
        ...(began ? { removalBegan: began } : {}),
        ...(load.madeEarlier ? { madeEarlier: load.madeEarlier } : {}),
        ...(load.lateEarlier ? { lateEarlier: load.lateEarlier } : {}),
        ...(load.countedEarlier ? { countedEarlier: load.countedEarlier } : {}),
      },
      sweptAlong,
    };
  }

  /**
   * Read what a sweep asked with the removal of a load would take, for the
   * removal's confirmation to list before the user types the org's name — and
   * for the command line's `--sweep-list`: per object, what the load's user
   * created during the load that its mapping does not hold, a few of each by
   * name, what could not be looked at, and why a sweep would be refused. The
   * load is named, never records. Read only.
   */
  private async handleRemoveSweep(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      frozenRemoveSweepPayloadSchema,
      msg,
      'frozen:remove:sweep:error',
      this.deps,
    );
    if (!parsed) return;
    const source = await this.sourceOf(msg, parsed, 'frozen:remove:sweep:error', 'mapping');
    if (!source) return;
    const refuse = (message: string, code: string): void =>
      sendHandlerError(
        this.deps,
        'frozen:remove:sweep',
        'frozen:remove:sweep:error',
        msg,
        new Error(message),
        { code },
      );
    try {
      const store = source.mappingStore(new SasPathGuard());
      if (parsed.reload === true) {
        const leaves = await leftByReloadSweeps(source.config.undeletableObjects, store);
        await this.listReloadSweeps(msg, store, parsed, removalAuditOf(source).sasMark, leaves);
        return;
      }
      const recorded = await store.loadsToTakeBack();
      const load = loadAsked(recorded, parsed.loadedAt);
      if (!load) {
        refuse(
          'No load into this org was recorded in this sas: there is nothing to sweep.',
          'NO_LOAD',
        );
        return;
      }
      if (load.orgId !== parsed.targetOrgId || load.endedAt !== parsed.loadedAt) {
        refuse(
          'Another load was recorded since this one was shown: check what a removal deletes now.',
          'LOAD_CHANGED',
        );
        return;
      }
      // What the removal's sweep takes for each other load it sweeps with
      // this one, listed as that load's own (`loadsSweptWith`).
      const alongside = loadsSweptWith(recorded, load);
      const { own, ...beside } = await new TimeoutManager(SWEEP_LIST_TIMEOUT_MS).withTimeout(
        'frozen:remove:sweep',
        async () => {
          const conn = await getJsforceConnection(
            load.orgId,
            this.deps.orgRegistry,
            this.deps.orgManager,
          );
          const { sasMark } = removalAuditOf(source);
          const org = this.removalReadsIn(
            datesIn(load.orgId),
            sweepOrgOf(conn, 'frozen:remove:sweep'),
          );
          const loads = [load, ...alongside];
          const { take } = parsed;
          const asked: SweepParts[] = [];
          const [own, ...others] = await this.listedOf(org, loads, store, sasMark, undefined, {
            take,
            told: (parts) => void asked.push(parts),
          });
          // The load's own sweep, the first asked, settles its calls or leaves them named.
          const left = asked[0]
            ? await loadCallsAhead({
                store,
                load,
                removal: removalOrg(conn, 'frozen:remove:sweep'),
                parts: asked[0],
                bulkThreshold: robustnessConfigOf(this.deps).bulk.threshold,
              })
            : undefined;
          return {
            own,
            ...(others.length > 0 ? { otherLoads: others } : {}),
            ...(left ? { leavesCallOpen: true as const } : {}),
          };
        },
      );
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:remove:sweep:response', {
          ...own,
          ...beside,
        }),
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'frozen:remove:sweep', 'frozen:remove:sweep:error', msg, err, {
        code: err instanceof TimeoutError ? 'TIMEOUT' : this.errorCodeFor(err, 'SWEEP_ERROR'),
        retryable: true,
      });
    }
  }

  /**
   * Settle a call of a load at the person's word, deleting nothing
   * ({@link settleLoadCallAtWord}): its window read as the removal's sweep
   * lists it. Not while a removal of the sas runs, which writes the same file.
   */
  private async handleAcceptCall(msg: InboundRequest): Promise<void> {
    const type = 'frozen:remove:accept-call';
    const parsed = validatePayload(
      frozenRemoveAcceptCallPayloadSchema,
      msg,
      'frozen:remove:accept-call:error',
      this.deps,
    );
    if (!parsed) return;
    const source = await this.sourceOf(msg, parsed, 'frozen:remove:accept-call:error', 'mapping');
    if (!source) return;
    const refuse = (err: unknown, code: string): void =>
      sendHandlerError(this.deps, type, 'frozen:remove:accept-call:error', msg, err, { code });
    let claim: string | undefined;
    try {
      const store = source.mappingStore(new SasPathGuard());
      if (this.removing.has(store.filePath)) {
        const said = new Error('The records of this load are being deleted now.');
        return refuse(said, 'REMOVAL_RUNNING');
      }
      claim = store.filePath;
      this.removing.add(claim);
      const { orgRegistry, orgManager } = this.deps;
      const answered = await answerCallWord(store, parsed, {
        bulkThreshold: robustnessConfigOf(this.deps).bulk.threshold,
        connect: (orgId) => getJsforceConnection(orgId, orgRegistry, orgManager),
        jobsOf: jsforceBulk,
        look: async (conn, load) => {
          const org = this.removalReadsIn(datesIn(load.orgId), sweepOrgOf(conn, type));
          const { sasMark } = removalAuditOf(source);
          return (await this.listedOf(org, [load], store, sasMark))[0]?.listing;
        },
      });
      if ('code' in answered) return refuse(new Error(answered.message), answered.code);
      this.deps.log(`${type}: ${answered.call.said}`);
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'frozen:remove:accept-call:response', answered),
      );
    } catch (err: unknown) {
      refuse(err, this.errorCodeFor(err, 'ACCEPT_CALL_ERROR'));
    } finally {
      if (claim) this.removing.delete(claim);
    }
  }

  /**
   * What the sweep asked with a reload would take, per load it replaces —
   * each listed as the sweep of that load's removal lists it — for the
   * reload's confirmation and its dry run to say before anything is
   * written; read only. Refused, as a removal's list is, when the load shown
   * is not among them any more: another load was recorded since.
   */
  private async listReloadSweeps(
    msg: InboundRequest,
    store: SasReferenceIdMappingStore,
    request: { targetOrgId: string; loadedAt: string },
    /** The mark of the sas the loads wrote to: the project's unless given. */
    sasMark?: string,
    leaves?: SweepInput['leaves'],
  ): Promise<void> {
    // A target refreshed since took the loads' records with it, and leaves a
    // sweep nothing to take: said as such, not as another load recorded since,
    // which the command line now reads before a reload and stopped it on.
    // A load that does not say what it created is swept by no reload, which
    // refuses it in its own words.
    const recorded = (await store.isStale()) ? undefined : await store.recordedLoads();
    const loads = (recorded ?? []).filter((load) => load.created);
    if (recorded && !recorded.some((load) => load.endedAt === request.loadedAt)) {
      sendHandlerError(
        this.deps,
        'frozen:remove:sweep',
        'frozen:remove:sweep:error',
        msg,
        new Error(
          'Another load was recorded since this one was shown: check what a reload replaces now.',
        ),
        { code: 'LOAD_CHANGED' },
      );
      return;
    }
    const listed = await new TimeoutManager(SWEEP_LIST_TIMEOUT_MS).withTimeout(
      'frozen:remove:sweep',
      async () => {
        if (loads.length === 0) return [];
        const conn = await getJsforceConnection(
          request.targetOrgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        );
        const org = this.removalReadsIn(
          datesIn(request.targetOrgId),
          sweepOrgOf(conn, 'frozen:remove:sweep'),
        );
        return this.listedOf(org, loads, store, sasMark, leaves);
      },
    );
    this.deps.broker.postToWebview(
      buildResponse(this.deps, msg, 'frozen:remove:sweep:response', {
        loadedAt: request.loadedAt,
        reload: true,
        loads: listed,
      }),
    );
  }

  /** What the sweeps of `loads`, made in one go, would take, each listed as its load's; read only. */
  private async listedOf(
    org: ReturnType<typeof sweepOrgOf>,
    loads: readonly RecordedLoad[],
    store: SasReferenceIdMappingStore,
    sasMark: string | undefined,
    leaves?: SweepInput['leaves'],
    /** What they would be asked to take, and who is told how each would go. */
    asked: { take?: SweepTake; told?: (parts: SweepParts) => void } = {},
  ): Promise<FrozenReloadSweepListing[]> {
    const sweptWith = new Set(loads.map((load) => load.endedAt));
    const sweeps: Array<{ input: SweepInput } & Pick<RecordedLoad, 'removalSpans'>> = [];
    for (const load of loads) {
      const input = await this.sweepInputOfLoad(org, load, undefined, store, sweptWith, sasMark);
      sweeps.push({ input: { ...input, leaves }, removalSpans: load.removalSpans });
    }
    const listings = await listSweeps(org, sweeps, asked.take, asked.told);
    const { threshold } = robustnessConfigOf(this.deps).bulk;
    return loads.map((load, at) => listedLoad(load, listings[at], threshold));
  }

  /**
   * Say, once, that the first extraction made the salt, where it is kept and
   * how a teammate gets it: kept for good, it is what every later extraction
   * pseudonymizes with, and nobody had been asked.
   */
  private sayTheSaltWasMade(fingerprint: string): void {
    sendNotification(
      this.deps,
      'info',
      'Frozen dataset salt',
      `This first extraction made the salt every pseudonym is drawn with (fingerprint ` +
        `${fingerprint}) and keeps it in VS Code's secret storage: every later extraction ` +
        'pseudonymizes the same records the same way. A teammate who extracts this dataset ' +
        'needs the same salt: copy it with "SandForge: Copy Frozen Dataset Salt" and give it ' +
        'to them as you would a password; they set it with "SandForge: Use a Frozen Dataset ' +
        'Salt". Whoever holds it can tell which source value a pseudonym was drawn from.',
      { autoDismissMs: null, code: 'FROZEN_SALT_CREATED' },
    );
  }

  // ── frozen:status ──────────────────────────────────────────────────────

  private async handleStatus(msg: InboundRequest): Promise<void> {
    const config = this.loadConfig();
    const sasDir = this.resolveSasDir(config);
    const datasetDir = this.resolveDatasetDir(config);

    let salt: FrozenStatusInfo['salt'] = { present: false };
    try {
      const kept = await this.saltKeeper.read();
      if (kept) {
        salt = {
          present: true,
          fingerprint: new DeterministicPseudonymizer(kept.salt).saltFingerprint,
          source: kept.source,
        };
      }
    } catch {
      salt = { present: false };
    }

    const guard = new SasPathGuard();
    let selection: FrozenStatusInfo['selection'] = null;
    try {
      if (await pathExists(path.join(sasDir, SELECTION_FILE_NAME))) {
        const persisted = await readSelectionFromSas(sasDir, guard);
        selection = {
          selectedAt: persisted.selectedAt,
          rootCount: persisted.roots.length,
          total: persisted.volumetry.total,
          budgetMax: persisted.volumetry.budgetMax,
        };
      }
    } catch {
      selection = null;
    }

    const manifest = await manifestInfoAt(datasetDir, guard);
    const lastRun = this.deps.configStore.get<FrozenLastRun>(LAST_RUN_KEY);

    // Read as written: the page is told what a removal would take, and which
    // load stopped before its end, without anything being asked of the org.
    // It shows the load of the target it has selected.
    const { loadRecords, loadsCutShort, since } = await loadsOfStatus(
      sasDir,
      guard,
      robustnessConfigOf(this.deps).bulk.threshold,
      stoppedByFile(this.deps.configStore),
      orgsOfSasKeys(sasDir, orgsNowOf(this.deps), guard),
    );

    const status: FrozenStatusInfo = {
      configured: config !== null,
      sasDir,
      datasetDir,
      salt,
      mockDetectionConfigured: config?.mockDetection !== undefined,
      selection,
      manifest,
      lastLoad: lastRun
        ? { status: lastRun.status, orgId: lastRun.targetOrgId, at: lastRun.at }
        : null,
      lastLoads: this.lastLoadInfos(),
      lastVerifies: this.lastVerifyInfos().map((verify) => ({
        ...verify,
        ...since(verify.orgId, verify.measuredAt),
      })),
      ...(loadRecords.length > 0 ? { loadRecords } : {}),
      ...(loadsCutShort.length > 0 ? { loadsCutShort } : {}),
      rules: await this.rulesFileInfo(config),
    };
    const response = buildResponse(this.deps, msg, 'frozen:status:response', { status });
    this.deps.broker.postToWebview(response);
  }
}
