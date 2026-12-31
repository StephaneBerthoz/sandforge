import type {
  AuditFit,
  AuditOutcome,
  AuditRunContext,
  EarlierCopies,
  ForgeConfig,
  ForgeEmailLimit,
  ForgeEmailsPerInsert,
  ForgeExecutionResult,
  ForgeBulkJobPastMute,
  ForgeGraph,
  ForgeRemovalPlan,
  ForgeRemovalLeftCount,
  ForgeRemovalSpan,
  ForgeTemplate,
  ForgeUndoMark,
  ForgeUndoObjectResult,
  ForgeUndoResult,
  ForgeRunObjectRecords,
  ForgeRunWriting,
  ForgeTargetAutomation,
  ForgeRehearsal,
  ForgeRehearsalProgress,
  ForgeRelationFilled,
  ForgeWrittenBetween,
  ForgeWholeOrgDryRun,
  ForgeResumedChoices,
  ForgeSamplingProgress,
  ForgeRunGateCode,
  WholeOrgSample,
  WholeOrgSampleResult,
  WholeOrgSampleBudget,
  ComplianceFrameworkType,
  GuardDecision,
  MaskingVerification,
  MutedAutomation,
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunCheckpointTaken,
  RunNotice,
  RunRemovalRefusalFacts,
  StillRunning,
} from '@sandforge/shared';
import {
  auditMutedOf,
  FORGE_MAX_RECORDS_PER_OBJECT_BOUND,
  FORGE_ROOTS_DEFAULT,
  FORGE_ROOTS_MAX,
  emailsPerInsertOf,
  fileCopyRefusal,
  forgeAnonymizationRulesSchema,
  forgeConfigSchema,
  forgeFileCopyOptionSchema,
  forgeGraphSchema,
  forgeLineOfRuns,
  forgeRemovalPlanCountsLeft,
  forgeRemovalPlanHasLeft,
  forgeRemovalPlanLeft,
  forgeRemovalPlanOf,
  forgeRemovedInItsLine,
  forgeRunCountsCreated,
  forgeRunCountsLeft,
  forgeRunCreatedRecords,
  forgeRunInLine,
  forgeRunRecordsLeft,
  forgeRunRowsUnanswered,
  forgeTemplateSchema,
  forgeWentOnSince,
  idMapCsv,
  idMapCsvLines,
  idMapRows,
  type IdMapRow,
  isRecordScoped,
  keptOwnersByName,
  leftOutByTheUser,
  localDay,
  removalStepsWrites,
  removalTookAll,
  runsInItsLine,
  guardTierOf,
  stillRunningOf,
  wholeOrgConfigIssue,
  wholeOrgSampleFilesIssue,
  orgDisplayName,
} from '@sandforge/shared';
import { dirname } from 'node:path';
import * as z from 'zod';
import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import {
  buildResponse,
  connectionToldOf,
  sendHandlerError,
  sendOperationStarted,
  sendOperationProgress,
  sendOperationCompleted,
  sendOperationFailed,
  ABORTED_BEFORE_START,
  PRODUCTION_GUARD_MISSING,
  undeletableAsker,
} from './HandlerTypes.js';
import {
  organizationIdNowOf,
  organizationIdsNowOf,
  orgReplacedSince,
  wroteToAnotherOrg,
} from './organizationIdNow.js';
import {
  acceptUnreadJobsSchema,
  checkpointFirstPayloadSchema,
  sweptObjectsSchema,
  validatePayload,
} from '../validatePayload.js';
import { logger } from '../../logger.js';
import { DmlOperationTracker } from '../../core/common/DmlOperationTracker.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { RequestTally, tallied } from '../../core/connection/requestTally.js';
import { countingDiscovery, discoveryRequestsOf } from '../../modules/forge/discoveryRequests.js';
import {
  isMuteRefusedError,
  muteForRun,
  muteLeaseRequests,
  muteOrgOf,
  type HeldMute,
  type MuteOrg,
  type MuteLeaseOptions,
  type RunMute,
} from '../../modules/forge/AutomationMuteLease.js';
import {
  questionWaitsForTheRows,
  surelyWrittenOf,
  type AskedOfTheRun,
} from '../../modules/forge/firingAtTheRows.js';
import { automationQuestionOf, firingAsked } from '../../modules/forge/automationQuestion.js';
import {
  automationPastTheGraph,
  judgedAtTheRows,
  type PastTheGraph,
} from '../../modules/forge/firingPastTheGraph.js';
import type { RunWrites } from '../../modules/forge/writesOfTheRows.js';
import { queryWithFieldsFallback } from '../../core/common/soqlQueryHelper.js';
import { sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { checkApiLimits } from '../../core/common/sforceLimitParser.js';
import { throttle } from '../../core/common/throttle.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import { TimeoutManager, TimeoutError } from '../../core/engine/TimeoutManager.js';
import { SchemaCache } from '../../core/metadata/SchemaCache.js';
import {
  dropImportedTemplates,
  importedTemplatesFor,
  isTemplateEntry,
} from '../../core/config/importedForgeTemplates.js';
import type { ForgeOrchestrator, ForgeRunOptions } from '../../modules/forge/ForgeOrchestrator.js';
import type { PendingStart } from '../../core/engine/BackgroundOperationRegistry.js';
import { ordersOfTheRun, type ForgePlanGenerator } from '../../modules/forge/ForgePlanGenerator.js';
import type { ForgeComplianceService } from '../../modules/forge/ForgeComplianceService.js';
import type { ForgeMetadataDiff } from '../../modules/forge/ForgeMetadataDiff.js';
import { windowOfEntry } from '../../modules/forge/partWindow.js';
import { reviewComparison } from '../../modules/forge/reviewOrgReads.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import type { TargetGapReader } from '../../modules/forge/TargetGapReader.js';
import { allowanceAnswerOf } from '../../modules/forge/ruledRows.js';
import type { ForgeTemplateStore } from '../../modules/forge/ForgeTemplateStore.js';
import type { ForgeRemovalPlanStore } from '../../modules/forge/ForgeRemovalPlanStore.js';
import type { ForgeRehearser } from '../../modules/forge/rehearsal/ForgeRehearser.js';
import { pastMuteNotes, type LostBulkJobs } from '../../modules/forge/lostBulkJobs.js';
import { wholeOrgHistoryEntry } from '../../modules/forge/wholeOrgHistory.js';
import {
  WholeOrgDryRunStop,
  carriedOf,
  isWholeOrgDryRunStop,
  nothingToClone,
  wholeOrgConfirmationOf,
  type WholeOrgRun,
} from '../../modules/forge/wholeOrgRun.js';
import { recordCountsOf } from '../../modules/forge/WholeOrgDiscovery.js';
import {
  RehearsalCancelledError,
  RehearsalNotRolledBackError,
} from '../../modules/forge/rehearsal/rehearse.js';
import { queryAllPages } from '../../modules/forge/queryAllPages.js';
import { ACTIVE_USERS_SOQL, activeUsersOf } from '../../modules/forge/orgUsers.js';
import { recordPageUrl } from '../../modules/forge/recordPageUrl.js';
import { ExternalBrowserAdapter } from '../../adapters/browser/ExternalBrowserAdapter.js';
import { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { historyKept } from '../../modules/forge/historyKept.js';
import { partialSummaryOf } from '../../modules/forge/interruptedRun.js';
import {
  ForgeJournalRefusedError,
  JournalUnwrittenError,
  journalRefusedNote,
} from '../../modules/forge/forgeAborted.js';
import {
  RECORD_TYPES_SOQL,
  RecordTypeMapper,
  namespaceMismatchWarning,
  namespaceMismatches,
  parseRecordTypeRows,
  type RecordTypeMapping,
} from '../../modules/sync/RecordTypeMapper.js';
import {
  consultProductionGuard,
  strongerDecision,
} from '../../core/precheck/consultProductionGuard.js';
import {
  RELATED_RECORDS_ALSO_WRITTEN,
  largeVolumeThreshold,
} from '../../core/precheck/ProductionGuard.js';
import type {
  AutomationConfirmation,
  OperationRequest,
  ProductionGuard,
  SafetyTier,
  WriteConfirmation,
} from '../../core/precheck/ProductionGuard.js';
import {
  CHECKPOINT_REFUSED,
  DEFAULT_CONFIRM_ABOVE_RECORDS,
  ForgeRunGateError,
  confirmationStorageOf,
  confirmationSimulatedOf,
  countedEmailChecksOf,
  emailsUncountedOf,
  filesRefusalStop,
  formatMB,
  forgeVolumeCaseKey,
  insertsOf,
  isForgeRunGateError,
  LastSimulations,
  objectsAboveReadCeiling,
  objectsUpdatedAfterInsert,
  overEmailOf,
  forgeWriteBudgetOf,
  automationReadRequests,
  missingParentsOf,
  pricesForLinesOf,
  rolesMayBeOf,
  unreadEmailOf,
  READ_CEILING_PER_OBJECT,
  readApiBudget,
  limitsOfOrg,
  readDataStorage,
  readEmailLimits,
  automationBytesOf,
  rowBytesOf,
  storageCheckOf,
  storageRefusal,
  storageStopOf,
  takeCheckpointFirst,
  writePlanOf,
  readBoundStopOf,
  sampleGateErrorOf,
  sampleGateStopOf,
  sampleStorageUnreadStopOf,
  wholeOrgDryRunOf,
  wholeOrgFilesOf,
  wholeOrgWritePlanOf,
  type ApiBudget,
  type DataStorage,
  type EmailLimit,
  type LimitsTransport,
  type SimulatedWrite,
  type WholeOrgDryRun,
  type WritePlan,
} from '../../modules/forge/ForgeRunGate.js';
import {
  DELIVERABILITY_TIMEOUT_MS,
  emailsJudgeOf,
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
  runEmailsOf,
  type DeliverabilityRead,
  type RunEmails,
} from '../../modules/forge/targetDeliverability.js';
import { noteRunBegun, recordWriteRun, type WriteRun } from '../../modules/audit/auditTrail.js';
import {
  RUN_CANCELLED,
  auditTalliesOf,
  cancelledRunOutcome,
  unkeptRunOutcome,
  contactPointsAudit,
  forgeAuditObjects,
  forgeCarried,
} from '../../modules/forge/forgeAudit.js';
import { ForgeRunAudit, RecentTrials, forgeCaseKey } from '../../modules/forge/forgeRunAudit.js';
import { leftOfOtherPart } from '../../modules/forge/leftOfOtherPart.js';
import {
  NOTHING_REMOVED,
  isRunRecords,
  objectsIn,
  objectsRemovedOf,
  recordsIn,
  removalOrg,
  removeRunRecords,
  runSpanOf,
  setBackToDraftOf,
  type RunLaterPart,
  type RunPartAlongside,
  type RunRecords,
  type RunRemovalOutcome,
  type UndatedRun,
} from '../../modules/forge/ForgeRunRemoval.js';
import { datesIn, type MovedDates } from '../../modules/forge/movedDates.js';
import { automationNames } from '../../modules/forge/changedWhileWriting.js';
import { callsLeftOpen } from '../../modules/forge/callsLeftOpen.js';
import { datedByItsCalls } from '../../modules/forge/datedByItsCalls.js';
import type { RunsDuring } from '../../modules/forge/runsBesideCalls.js';
import { clonesOn } from './clonesOn.js';
import { rewoundRunsIn, type RewindsKept } from './rewoundRuns.js';
import { runsDuringCalls } from './runsDuringCalls.js';
import {
  listSweep,
  sweepAuditDetails,
  sweepAuditObjects,
  sweepAutomationOf,
  sweepMarkOf,
  type SweepInput,
  type SweepTies,
} from '../../modules/forge/ForgeRunSweep.js';
import { IDENTITY_REQUESTS } from '../../core/precheck/orgKindLive.js';
import { readRunUser } from '../../modules/sync/runUser.js';
import { settleUnreadJobs } from '../../modules/sync/settledJobs.js';
import { DUPLICATE_SET_OBJECT } from '../../modules/forge/duplicateRecordSets.js';
import {
  otherRunsInSweep,
  removalBeganOf,
  removalSweepOf,
  sweepOrgOf,
  sweepRefusalCode,
  withoutPlatformCopies,
  type LocalRun,
  type OtherModuleRuns,
  type RemovalSweep,
} from './removalSweep.js';
import { forgeRanWith, type ForgeRanWith } from './forgeRanWith.js';
import { forgeRunKey } from './forgeRunKey.js';
import { FORGE_SENT_TWICE_MESSAGE } from './sentTwice.js';
import { earlierClonesOf } from './forgeSecondClone.js';
import { runLogMeta } from './forgeRunLogMeta.js';
import { callsWaitedFor, heldByItsCalls } from './forgeCallsUnderway.js';
import { cloneReactionRun } from './keptReactionRun.js';
import type { ReactionRead, ReactionRunOf } from './RunReactionHandler.js';
import { answerUndoBeside, forgeRemovalPlanCreated } from './undoBeside.js';
import {
  removalAuditObjects,
  removalAuditOutcome,
  removalMark,
  removalMarkSettled,
  removalStatus,
  removalStatusWithSweep,
  spansOf,
} from '../../modules/forge/removalOutcome.js';
import { forgeRunResult, valuesToVerify } from '../../modules/forge/runResult.js';
import { leftBeforeTheRetry } from '../../modules/forge/runRetried.js';
import {
  runToRetry,
  targetUnreadForRetry,
  withoutRowsSettled,
  type LostCallsLookedFor,
  type RunToRetry,
} from '../../modules/forge/runToRetry.js';
import {
  RERUN_INSTEAD,
  RESUMABLE_ENDS,
  runToResume,
  type ForgeRunPartEndStatus,
  type ResumableHead,
  type ResumeRefusalCode,
} from '../../modules/forge/runToResume.js';
import {
  lookupsLeftEmptyByTheRun,
  RunVerifier,
  verificationTotals,
  verifiedOrg,
  refusedOtherThanByFilter,
  rowsCreated,
  writtenWithoutByObject,
  type SourceOrg,
} from '../../modules/forge/RunVerifier.js';
import {
  anonymizedFieldsOfGraph,
  anonymizedOfRun,
  cloneMaskingAuditDetails,
  objectsNoNodeKnows,
  verifyCloneMasking,
} from '../../modules/forge/forgeMaskingVerify.js';
import { fieldsNoNodeNamed, notAnonymizedMessage } from '../../modules/forge/fieldsNoNodeNamed.js';
import { nodesToDescribe } from '../../modules/forge/GraphDiscoveryService.js';
import { auditOutcomeOf } from '../../modules/dataops/maskingVerification.js';
import type {
  ExecutionSummary,
  ForgeProgressEvent,
  ForgeSampleStream,
  ForgeWriteBoundary,
  ForgeWriteGateAnswer,
} from '../../modules/forge/ForgeExecutor.js';
import { automationRoomOf, type RoomPerRecord } from '../../modules/forge/fitBudget.js';
import { holdsReachedAlone, planFingerprintsOf } from '../../modules/forge/sample/planSetup.js';
import {
  SamplePlan,
  SamplePlanError,
  SamplePlanSweepError,
  adoptSamplePlan,
  copySamplePlan,
  dryRunPlanDirOf,
  giveBackSamplePlan,
  lastDryRunPlan,
  runPlanDirOf,
  sweepSamplePlans,
} from '../../modules/forge/sample/samplePlanStore.js';
import {
  sampleBudgetPreviewOf,
  sampleBudgetTermsOf,
} from '../../modules/forge/sample/sampleBudget.js';
import {
  forgeRunWriting,
  lockForgeRun,
  type ForgeRunLockHolder,
} from '../../modules/forge/ForgeRunLock.js';
import { leftWithoutCreating, resultWroteSome, wroteSome } from '../../modules/forge/wroteSome.js';
import {
  rootsCapOf,
  rootsQueryOf,
  rootsQueryRefusedStop,
  rootsStatement,
  rootsStorageStop,
} from '../../modules/forge/stages/QueryRoots.js';
import { lookupsOwedIn } from '../../modules/forge/stages/lookupsOwed.js';
import {
  RootPlanSweepError,
  dryRunRootPlanPathOf,
  rootPlanKeptUnder,
  sweepRootPlans,
  type RootPlanSwept,
} from '../../modules/forge/roots/rootPlanStore.js';
import { ownerMapRefusalOf } from '../../modules/forge/ownerMapRefusal.js';
import {
  beforeRunFailedWords,
  beforeRunProgressWords,
  type BeforeRunAsk,
  type BeforeRunCheckpoints,
  type BeforeRunOwn,
} from '../../modules/checkpoint/beforeRunCheckpoint.js';
import {
  ForgeRunJournal,
  HISTORY_IDS_BOUND,
  type ForgeRunResumeHead,
} from '../../modules/forge/ForgeRunJournal.js';
import { saySetupUnread } from '../../modules/forge/journalUnread.js';
import type { JournalDatesTarget } from '../../modules/forge/journalDates.js';
import {
  heldBy,
  journalBusyOf,
  takenUpWhileHeld,
  type JournalAct,
  type JournalBusy,
} from '../../modules/forge/journalBusy.js';
import { laterPartsReader } from '../../modules/forge/laterPartsOfRun.js';
import type { ForgeRunStore, StoredRoots } from '../../modules/forge/ForgeRunStore.js';
import { CallsOut } from '../../modules/sync/callsOut.js';
import {
  callsBesideOf,
  inFlightLines,
  inFlightTargetOf,
  tookSome,
  uncertainWithRuns,
  unnamedUncertainRows,
  unreachableAfter,
  type InFlightJobUnderway,
  type InFlightReconciliation,
  type InFlightTarget,
} from '../../modules/forge/ForgeInFlight.js';
import { callsLookedForNotices } from '../../modules/forge/callsLookedForNotices.js';
import { CALL_UNDERWAY } from '../../core/common/callStillRunning.js';
import * as takingUp from '../../modules/forge/anonymizationTakenUp.js';
import { ObjectsMetByARun } from '../../modules/forge/objectsMet.js';
import {
  JOB_UNDERWAY,
  jobsHeldFacts,
  jobsStillWriting,
  removalWaitsForJobs,
} from '../../modules/forge/jobsUnderway.js';
import {
  entryWithRowsFound,
  heardInEntry,
  interruptedRunOf,
  planWithRowsFound,
  toldItsEndAgain,
} from '../../modules/forge/journalEntry.js';
import {
  relationsAuditObjects,
  removalStatusWithRelations,
} from '../../modules/forge/relationsGivenBack.js';
import {
  givesRelationsBack,
  relationsFilledIn,
  relationsToEmptyOf,
  removalJudgedAs,
  removalStepsOf,
  removalWords,
  type RunThatFilled,
} from '../../modules/forge/relationsOfRemoval.js';
import { withCallsFound } from '../../modules/forge/withCallsFound.js';
import { forgeRunFingerprint, sameRunSetup } from '../../modules/forge/runFingerprint.js';
import { ForgeStops, MAX_DISCOVERIES } from '../../modules/forge/ForgeStops.js';
import { neverClonedRootKind, neverClonedRootWords } from '../../modules/forge/neverClonedRoot.js';
import { otherPartsHold } from '../../modules/forge/otherPartsHold.js';
import { previewPersonalFields } from '../../modules/forge/previewPersonalFields.js';
import { assertRecordThere, discoveryErrorAnswer } from '../../modules/forge/recordNotThere.js';
import type { DiscoveryStop, LiveDiscovery } from '../../modules/forge/ForgeStops.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { listForgeRunEnded, listForgeRunStopped } from './forgeRunListed.js';
import { answerRunPause, runPausePayloadSchema, type RunPauseAction } from './runPause.js';

/** Strict Salesforce record/org ID format. */
const SF_ID_RE = /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/;
/** Permissive org-id schema (accepts UUIDs as well as 18-char SF IDs). */
const orgIdSchema = z.string().min(1).max(128);

/** Zod payload schemas for every webview→extension forge:* message. */
const previewPayloadSchema = z.object({
  recordId: z.string().regex(SF_ID_RE, 'Invalid Salesforce record ID'),
  orgId: orgIdSchema,
});
/**
 * A run's config as the Forge panel's messages carry it: one walked from a
 * root — a record, a query, a template or an AI draft — or the clone of the
 * whole org, `inputMode: 'org'` with the depth `all` and nothing that walks
 * from a root, held to `wholeOrgConfigIssue` and refused in its words. The
 * mode or the depth of a whole org given with anything else is refused at
 * the parse, before anything is read: an org without ALL would walk from no
 * root, ALL from a record would be discovered as the whole org. So is a
 * sample (`sample`) given with a config walked from a root, which would say
 * a sample its run never draws.
 *
 * Of a sample, the panel names neither a plan nor a bound on its records
 * (`panelSampleIssue`): those are the command line's.
 */
const forgeRunConfigSchema = forgeConfigSchema.superRefine((config, ctx) => {
  if (config.inputMode !== 'org' && config.depth !== 'all' && config.sample === undefined) return;
  const issue = wholeOrgConfigIssue(config);
  if (issue !== undefined) ctx.addIssue({ code: 'custom', message: issue, path: ['inputMode'] });
  const panel = panelSampleIssue(config.sample);
  if (panel !== undefined)
    ctx.addIssue({ code: 'custom', message: panel.message, path: panel.path });
});

/**
 * Why the panel's sample of the whole org is refused, or nothing:
 *
 * - a plan named by its path (`plan`), the command line's `--fit-plan`: the
 *   run takes up the plan of its last simulation of itself, from the
 *   extension's own storage, and a path from the page would have the
 *   extension open and write whatever folder it names;
 * - a bound on its records (`maxTotal`), the command line's `--max-total`:
 *   the panel asks past `sandforge.safety.confirmAboveRecords` instead, and
 *   its storage, simulated, says what it takes.
 */
function panelSampleIssue(
  sample: ForgeConfig['sample'],
): { message: string; path: string[] } | undefined {
  if (sample?.plan !== undefined) {
    return {
      message:
        'The panel names no plan of a sample: a run takes up the plan of its last simulation ' +
        'of itself. plan must be left out',
      path: ['sample', 'plan'],
    };
  }
  if (sample?.maxTotal !== undefined) {
    return {
      message:
        'The panel bounds a sample by the data storage it may take, not by its records ' +
        '(the command line’s --max-total). maxTotal must be left out',
      path: ['sample', 'maxTotal'],
    };
  }
  return undefined;
}
const discoverPayloadSchema = z.object({ config: forgeRunConfigSchema });
const executePayloadSchema = z
  .object({
    graph: forgeGraphSchema,
    config: forgeRunConfigSchema,
    // The method Review holds per PII category. The fields travel on the
    // graph's nodes; a category left out takes its default method.
    anonymizationRules: forgeAnonymizationRulesSchema.optional(),
    // Copy the files of the records the run clones, as Review set it; absent,
    // no file is read. Never part of the config: a template or a past run does
    // not bring back the acceptance a run that anonymizes needs.
    files: forgeFileCopyOptionSchema.optional(),
    // The run this one retries, by its id in the history, which holds what it
    // wrote; absent for a run started from Review.
    retryOf: z.string().min(1).max(200).optional(),
    // Started by Clone directly, with no stop on Review: the audit trail says so.
    reviewSkipped: z.boolean().optional(),
    // Mute the target's automation for the run, through its own bypass.
    muteAutomation: z.boolean().optional(),
    // Take a checkpoint of what the run writes before its first write. Never
    // kept with what a resume takes the run up with: the same run takes none again.
    checkpointFirst: checkpointFirstPayloadSchema.optional(),
  })
  .superRefine((payload, ctx) => {
    // A sample copies no file yet: which files it would copy, and what they
    // would take of the target's file storage, is not drawn.
    const issue = wholeOrgSampleFilesIssue(payload.config, payload.files);
    if (issue !== undefined) ctx.addIssue({ code: 'custom', message: issue, path: ['files'] });
  });

/**
 * The guard's verdict on a run it asks no one about: refused, or allowed. A
 * simulation writes nothing, and no confirmation is put for it.
 */
function verdictWithoutConfirmation(
  guard: ProductionGuard,
  request: Parameters<ProductionGuard['check']>[0],
): { check: ReturnType<ProductionGuard['check']>; decision: GuardDecision } {
  const check = guard.check(request);
  return { check, decision: check.allowed ? 'allowed' : 'refused' };
}

/** Why a run that copies files was stopped before it started, as the audit trail records it. */
const FILES_NOT_ACCEPTED = 'FILES_NOT_ACCEPTED';

/**
 * Why a run was refused before anything was read: its graph is the one the
 * history keeps of a clone of the whole org, without the relations between
 * its objects (`ForgeGraph.withoutEdges`), which a run orders its parents
 * and maps its lookups by.
 */
const GRAPH_WITHOUT_EDGES = 'GRAPH_WITHOUT_EDGES';
const GRAPH_WITHOUT_EDGES_MESSAGE =
  'This graph is the one the history keeps of a clone of the whole org, without the relations ' +
  'between its objects, and cannot be run as it is. Discover the org again from the Forge ' +
  'panel. Nothing was read or written.';

/**
 * Why a clone of the whole org started by Clone directly was refused before
 * anything was read: Review holds what it leaves out and the personal fields
 * it copies as they are, and a copy of a whole org, often a production's, is
 * not started without them seen.
 */
const WHOLE_ORG_DIRECT = 'WHOLE_ORG_DIRECT';
const WHOLE_ORG_DIRECT_MESSAGE =
  'A clone of the whole org is not started by Clone directly: Review lists what it leaves out ' +
  'and the personal fields it copies as they are. Open Review and execute it from there. ' +
  'Nothing was read or written.';

/**
 * Why a rehearsal of a clone of the whole org was refused: a rehearsal holds
 * every row it prepares, which no memory takes for a whole org. Its dry run,
 * stopped at its gate, and its confirmation, always asked, say what it writes.
 */
const WHOLE_ORG_REHEARSAL = 'WHOLE_ORG_REHEARSAL';
const WHOLE_ORG_REHEARSAL_MESSAGE =
  'A clone of the whole org is not rehearsed: a rehearsal holds every row it prepares. Simulate ' +
  'it, which stops at its gate, and its confirmation lists what it writes. Nothing was read or ' +
  'sent.';

/**
 * What a clone of the whole org is told when its journal cannot be opened:
 * the ids it maps, the lookups its second pass sets and where it would be
 * taken up all live there, and held in memory instead they would not fit.
 */
const WHOLE_ORG_JOURNAL_MESSAGE =
  'A clone of the whole org keeps its journal on disk, and this window has none to open. Nothing ' +
  'was written.';

/** Why a run that keeps its journal on disk was refused: the journal could not be opened. */
const JOURNAL_UNAVAILABLE = 'JOURNAL_UNAVAILABLE';

/**
 * Why a resume was refused: the target could not be read for the insert
 * calls the run had under way, which taken up without them it writes twice.
 */
const RESUME_TARGET_UNREAD = 'RESUME_TARGET_UNREAD';

/**
 * A run refused before its first write under a code of its own, which the
 * page says in the user's language: a journal that could not be opened, a
 * target that could not be read before a resume. Sent as EXECUTE_ERROR, the
 * page showed a failure's English and nothing to do about it.
 */
class ForgeRunRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** The run at work it is refused for, for the page to name it. */
    readonly writing?: ForgeRunWriting,
  ) {
    super(message);
    this.name = 'ForgeRunRefusal';
  }
}

/**
 * Why a run's journal could not be opened, as the disk said it, and what
 * lifts it: a disk full is not lifted as a folder the user may not write in.
 */
function journalFailureWords(err: unknown): { reason: string; lift: string } {
  const code =
    err !== null && typeof err === 'object' && 'code' in err ? String(err.code) : undefined;
  const lift =
    code === 'ENOSPC' || code === 'EDQUOT'
      ? 'Free some space on that disk'
      : code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
        ? 'Let your user write in that folder'
        : 'Free some space on that disk, or let your user write in that folder';
  return { reason: extractErrorMessage(err), lift };
}

/**
 * The target a reconciliation reads, which keeps in `said` the first error
 * the org gave it since it last answered a query: a reconciliation reads the
 * journal on disk too, and the two failures are not lifted alike.
 */
function sayingWhatFailed(target: InFlightTarget, said: { err?: unknown }): InFlightTarget {
  const noted = <T>(read: Promise<T>): Promise<T> =>
    read.catch((err: unknown) => {
      said.err ??= err;
      throw err;
    });
  const { serverTime, readJob } = target;
  return {
    ...target,
    queryPages: (soql) =>
      (async function* pages(): AsyncGenerator<Record<string, unknown>[]> {
        try {
          yield* target.queryPages(soql);
          said.err = undefined;
        } catch (err: unknown) {
          said.err ??= err;
          throw err;
        }
      })(),
    userId: () => noted(target.userId()),
    ...(serverTime ? { serverTime: () => noted(serverTime.call(target)) } : {}),
    ...(readJob ? { readJob: (jobId: string) => noted(readJob.call(target, jobId)) } : {}),
  };
}

/**
 * What still takes back the records of a run its history cannot name: the
 * checkpoint taken before it, or the emptying of its objects, which takes
 * every record of them.
 */
const RECORDS_TAKEN_BACK_BY =
  'A checkpoint taken before the run rewinds the org (Checkpoints → Rewind…); without one, ' +
  'DataOps → Emptying → Empty objects deletes every record of its objects.';

/** Why a reader of a run's ids was refused: they were kept in its journal, which is gone. */
const JOURNAL_GONE = 'JOURNAL_GONE';
const JOURNAL_GONE_MESSAGE =
  "The ids of this run's records were kept in its journal, which is gone: they can no longer " +
  `be deleted, verified, retried against or exported from here. ${RECORDS_TAKEN_BACK_BY}`;

/** Why a run named by the page was refused: its history no longer holds it. */
const RUN_NOT_IN_HISTORY = 'RUN_NOT_IN_HISTORY';

/** What a removal refused names, for the page to say it in its language. */
type ForgeUndoRefusalFacts = RunRemovalRefusalFacts & {
  writing?: ForgeRunWriting;
  unreadJobs?: string[];
};

/** The code of a verification of the values of a run that did not anonymize. */
export const NOT_ANONYMIZED = 'NOT_ANONYMIZED';

/** Where a verification of a run's values is held for its attestation: see `DataOpsVerifyHandler.keep`. */
export interface MaskingsHeld {
  keep(verification: MaskingVerification, orgId: string): void;
}

/** Why a run's records were refused a removal or a verification: one is under way. */
const REMOVAL_RUNNING = 'REMOVAL_RUNNING';
/**
 * Why a run's records were refused a removal, or the run a resume, or a run
 * its start: a run still writes its journal — a part of it this window runs,
 * or a run of another process that holds the journal's lock. The command
 * line's removal is refused under the same code.
 */
const RUN_WRITING = 'RUN_WRITING';

/** What a run recorded without the org it wrote to is answered, under `NOT_RECORDED`. */
const ORG_NOT_KEPT = 'This run was recorded before Forge kept the org it wrote to.';
const VERIFY_RUNNING = 'VERIFY_RUNNING';

/**
 * What a run is told of the org it wrote to, no longer registered: the same
 * org added again is registered under its Salesforce org id, as before; a
 * sandbox refreshed since is another org.
 */
const RUN_ORG_UNREGISTERED_MESSAGE =
  'The org this run wrote to is no longer registered. Add the same org again on Organizations, ' +
  'then try again; a sandbox refreshed since is another org, and holds nothing this run wrote.';

// The run, by its entry in the history; what it was started with is in its
// journal. A page that shows the run sends what it holds of it, which must be
// the same.
const resumeRunPayloadSchema = z
  .object({
    forgeId: z.string().min(1).max(200),
    graph: forgeGraphSchema.optional(),
    config: forgeRunConfigSchema.optional(),
    // Mute the target's automation for the part resumed, as for a run.
    muteAutomation: z.boolean().optional(),
  })
  .strict();

/** The method a run holds per PII category, as Review sends it. */
type ForgeAnonymizationRules = z.infer<typeof forgeAnonymizationRulesSchema>;

/** A run taken up where it stopped: the part it resumes, its journal, what it was started with. */
interface ForgeResumeOf {
  /** The entry of the part it resumes, in the history. */
  forgeId: string;
  journalId: string;
  head: ResumableHead;
  /** How the part it resumes ended: what the journal says again of a part that wrote nothing. */
  end: { status: ForgeRunPartEndStatus; forgeId: string };
  /**
   * What the run was started with, as the journal keeps it: what
   * `forge:execute` would carry, its config as the run held it.
   */
  startedWith: Omit<z.infer<typeof executePayloadSchema>, 'config'> & { config: ForgeConfig };
}

/** What the page is told of a run aborted before the executor had it. */
const ABORTED_BEFORE_START_MESSAGE =
  'Forge execution was aborted before it started. Nothing was written.';

/** Why a run was stopped before it started: another one had the executor. */
const FORGE_RUNNING = 'FORGE_RUNNING';

/** Why a stop was refused: it named nothing, and several operations were under way. */
const FORGE_STOP_AMBIGUOUS = 'FORGE_STOP_AMBIGUOUS';

/** How a discovery that was stopped answers its page, by why: the code and what it says. */
const DISCOVERY_STOPPED_ANSWERS: Record<DiscoveryStop, { code: string; message: string }> = {
  stopped: {
    code: 'DISCOVERY_STOPPED',
    message: 'The discovery was stopped before it finished. Discover again to see the graph.',
  },
  superseded: {
    code: 'DISCOVERY_SUPERSEDED',
    message:
      `The discovery was stopped to make way for a newer one: ${MAX_DISCOVERIES} discoveries at ` +
      'most are walked at once in this window. Discover again to see the graph.',
  },
};

// The request of the operation to stop, as the page sent it; absent, the one
// operation under way.
const abortPayloadSchema = z
  .object({ requestId: z.string().min(1).max(200).optional() })
  .optional();

const saveTemplatePayloadSchema = z.object({ template: forgeTemplateSchema });
// The entry is named, never its records: what is removed is what this
// extension's own history says the run created.
const undoPayloadSchema = z.object({
  forgeId: z.string().min(1).max(200),
  includeChanged: z.boolean().optional(),
  sweep: z.boolean().optional(),
  // Every record the run created: an undo brought back what a removal found gone.
  again: z.boolean().optional(),
  // Mute the target's automation for the removal, through its own bypass.
  muteAutomation: z.boolean().optional(),
  // With the sweep, take too what it lists as made late, or tied to nothing of the run.
  sweepLate: z.boolean().optional(),
  sweepUntied: z.boolean().optional(),
  acceptUnreadJobs: acceptUnreadJobsSchema.optional(),
});
// The run alone: what its removal deletes is read from the history, as the
// removal reads it — every record it created, `again`.
const undoAutomationPayloadSchema = z.object({
  forgeId: z.string().min(1).max(200),
  again: z.boolean().optional(),
  // As the sweep's list reads them: its objects, for this read alone.
  sweptObjects: sweptObjectsSchema.optional(),
});
// The run alone, as for its removal: what a sweep looks at is read from the history.
const undoSweepPayloadSchema = z.object({ forgeId: z.string().min(1).max(200) });
// The run and the record, never an address: the page opened is built here,
// from the org the run's entry names, for a record it says the run created.
const openRecordPayloadSchema = z
  .object({
    forgeId: z.string().min(1).max(200),
    recordId: z.string().regex(SF_ID_RE, 'Invalid Salesforce record ID'),
  })
  .strict();
// The run, never its records: what is read back is what the run's entry in
// the history says it created, from the org that entry names.
const verifyPayloadSchema = z.object({ forgeId: z.string().min(1).max(200) }).strict();
// The run, never its records: the Id map saved is what its journal holds.
const exportIdsPayloadSchema = z.object({ forgeId: z.string().min(1).max(200) }).strict();

/** Rows of the Id map written to its file at a time. */
const ID_MAP_ROWS_PER_WRITE = 5_000;
const deleteTemplatePayloadSchema = z.object({ templateId: z.string().min(1).max(200) });
const planRequestPayloadSchema = z.object({
  graph: forgeGraphSchema,
  config: forgeRunConfigSchema,
  files: z.boolean().optional(),
});
// The objects of a run: as many as a graph holds.
const classificationRequestPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  objects: z
    .array(
      z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_]*$/)
        .max(80),
    )
    .max(2_000),
});
const complianceRequestPayloadSchema = z.object({
  framework: z.string().min(1).max(50),
  graph: forgeGraphSchema,
  config: forgeRunConfigSchema,
  // The method Review holds per PII category, as the run is sent it: the
  // report describes what the run would write.
  anonymizationRules: forgeAnonymizationRulesSchema.optional(),
});
const metadataDiffRequestPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
  // Tightened from .max(500) to .max(100). 100 SObjects per diff
  // is already past any realistic UI use case; 500 enabled API-limit DoS
  // (500 source describes + 500 target describes = 1000 calls per request).
  objectApiNames: z
    .array(
      z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_]*$/)
        .max(80),
    )
    .max(100),
});
// What `forge:execute` is sent, but the files and a retry: a rehearsal judges
// the rows a run creates, and copies no file.
const rehearseRequestPayloadSchema = z.object({
  graph: forgeGraphSchema,
  config: forgeRunConfigSchema,
  anonymizationRules: forgeAnonymizationRulesSchema.optional(),
});
// The graph, not a list of objects: the objects a run writes are told from it
// as the run tells them, the catalog it adds past the graph included.
const automationRequestPayloadSchema = z.object({
  targetOrgId: orgIdSchema,
  graph: forgeGraphSchema,
});
// The config gives both orgs, and the fields the run leaves out or renames,
// which tell what it writes.
const gapsRequestPayloadSchema = z.object({
  graph: forgeGraphSchema,
  config: forgeRunConfigSchema,
});
const usersRequestPayloadSchema = z.object({ orgId: orgIdSchema });
// The objects a clone of the whole org copies, as many as its graph holds.
const targetRecordsRequestPayloadSchema = z.object({
  targetOrgId: orgIdSchema,
  objectApiNames: z.array(z.string().min(1).max(255)).max(5_000),
});
// What Review says of a sample of the whole org before it is simulated: of a
// clone of the whole org alone, whether it copies every record yet or not.
const sampleBudgetPayloadSchema = z
  .object({
    graph: forgeGraphSchema,
    config: forgeRunConfigSchema,
    muteAutomation: z.boolean().optional(),
  })
  .refine((payload) => payload.config.inputMode === 'org', {
    message: 'A sample is drawn from a clone of the whole org alone (inputMode org, depth all)',
    path: ['config', 'inputMode'],
  });
// The query as the SOQL tab holds it, as long as a config takes one, and the
// most it may choose: what it chooses is read by the run's own statement,
// never by the text sent.
const previewRootsPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  soqlQuery: z.string().min(1).max(20_000),
  maxRoots: z.number().int().min(1).max(FORGE_ROOTS_MAX).optional(),
});

/**
 * How the page says the ways out of a draw refused (`SAMPLE_DRAW_INVALID`,
 * `SAMPLE_DRAW_EMPTY`), and of a sample whose target would not say its
 * storage (`SAMPLE_STORAGE_UNREAD`) or whose drawing read more records than
 * it holds (`SAMPLE_TOO_LARGE`): the drawing words them in the command
 * line's flags, which the page has none of. It sets the MB a sample may take
 * under Sample settings and chooses the roots under Which roots, on Review,
 * leaves an object out there and filters its records in Review → Controls;
 * what the source or the options said is kept as it was written. Each
 * pattern is one the drawing writes (`sampleDrawOptions.ts`,
 * `sampleReader.ts`, `sampleDrawing.ts`, `sampleClosure.ts`, the gate's
 * `sampleStorageUnreadStopOf`, the executor's `SampleTooLargeError`), the
 * whole sentences first.
 */
const PAGE_DRAW_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /Give the most it may take \(--fit-within <MB>\) or the most records \(--max-total <n>\)/g,
    'Set the MB it may take under Sample settings, on Review,',
  ],
  [
    /Lower the bound \(--fit-within or --max-total\), or leave objects out \(--exclude-object\) or narrow them \(--filter\)\./g,
    'Let it take fewer MB under Sample settings, or leave objects out on Review or narrow ' +
      'them by their filter in Review → Controls.',
  ],
  [
    / Or draw among fewer roots: a window of dates \(--fit-window\) or a filter on the roots of the large objects \(--fit-where\)\./g,
    ' Or draw among fewer roots, under Which roots: a window of dates, or a filter on the ' +
      'roots of the large objects.',
  ],
  // The condition offered on the object above, its object named before it.
  [/ instead: --fit-where "[^"=]+=([^"]*)"/g, ' instead, under Which roots: $1'],
  [/ \(--fit-(?:window|where|strata)\b[^)]*\)/g, ' (under Which roots)'],
  [/ \(--exclude-object\)/g, ' (left out on Review)'],
  [
    /--filter leaves records of it out of the copy\./g,
    'Its filter, in Review → Controls, leaves records of it out of the copy.',
  ],
];

/**
 * The ways out of a query that chooses more records than a run takes
 * (`ROOTS_EXCEEDED`), as the page sets them: the most a run takes is its
 * setting, which the command line's --max-roots stands for. Told "raise
 * --max-roots (the sandforge.forge.maxRoots setting)", the page had no flag.
 */
const PAGE_ROOTS_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /raise --max-roots \(the sandforge\.forge\.maxRoots setting\)/g,
    'raise the sandforge.forge.maxRoots setting',
  ],
  [/raise --max-roots/g, 'raise the sandforge.forge.maxRoots setting'],
];

/** The codes of a draw refused, whose words the page shows as they are written. */
const DRAW_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'SAMPLE_DRAW_INVALID',
  'SAMPLE_DRAW_EMPTY',
] as const satisfies ReadonlyArray<ForgeRunGateCode>);

/**
 * The codes whose words the page is told with their ways out where it sets
 * them (`PAGE_DRAW_WORDS`): a draw refused, and a sample its target's storage
 * or its size stopped before anything was written.
 */
const PAGE_WORDED_CODES: ReadonlySet<string> = new Set([
  ...DRAW_REFUSAL_CODES,
  ...([
    'SAMPLE_STORAGE_UNREAD',
    'SAMPLE_TOO_LARGE',
  ] as const satisfies ReadonlyArray<ForgeRunGateCode>),
]);

/**
 * `refusal` as the page is told it: of a draw refused, or of a sample its
 * target's storage or its size stopped, its message with its ways out where
 * the page sets them (`PAGE_DRAW_WORDS`), its stop the same; any other as it
 * is.
 */
function drawRefusalForThePage(refusal: ForgeRunGateError): ForgeRunGateError {
  if (refusal.code === 'ROOTS_EXCEEDED') {
    return new ForgeRunGateError(
      refusal.code,
      PAGE_ROOTS_WORDS.reduce(
        (text, [pattern, words]) => text.replace(pattern, words),
        refusal.message,
      ),
    );
  }
  if (!PAGE_WORDED_CODES.has(refusal.code)) return refusal;
  const message = PAGE_DRAW_WORDS.reduce(
    (text, [pattern, words]) => text.replace(pattern, words),
    refusal.message,
  );
  return new ForgeRunGateError(refusal.code, message, undefined, undefined, undefined, {
    ...(refusal.sample ? { sample: refusal.sample } : {}),
  });
}

/**
 * Why a sample of the whole org was refused before anything was read: its
 * plan is kept on disk, in the extension's storage, and this window has none.
 */
const SAMPLE_PLAN_UNKEPT_MESSAGE =
  'A sample of the whole org keeps its plan on disk, in the extension’s storage, which this ' +
  'window has none of. Nothing was read or written.';

/**
 * What a run of a sample of the whole org is handed to draw its plan or take
 * one up (`stream`), the fingerprint of the setup it is drawn for, and why it
 * draws its own when a simulation's plan was at hand (`drawnAgain`): see
 * `ForgeHandler.sampleOf`.
 */
interface SampleOfTheRun {
  stream: ForgeSampleStream;
  fingerprint: string;
  drawnAgain?: WholeOrgSample['plan']['drawnAgain'];
  /** Of a retry, that it takes up the plan of the run it retries. */
  ofTheRunRetried?: true;
  /**
   * Where the simulation's plan the run took up was: put back there when the
   * run writes nothing with it (`giveBackSamplePlan`).
   */
  adoptedFrom?: string;
}

/** The cases whose last sampled simulation the handler keeps the setup of. */
const SAMPLE_SIMULATIONS_KEPT = 16;

/** What a run's entry in the audit trail keeps of its fit, when it copied a sample. */
function auditFitOf(audit: Pick<ForgeRunAudit, 'fit'>): { fit?: AuditFit } {
  const fit = audit.fit();
  return fit ? { fit } : {};
}

/** What a run has found an object to hold, as its progress events say it. */
type CountsSoFar = Pick<ForgeProgressEvent, 'recordCount' | 'fieldCount' | 'createableFieldCount'>;

/**
 * The executor's progress events, each with what its object has turned out to
 * hold so far in the run: the records of every write of it added up, and its
 * fields as last described. An event of an object no write has named yet
 * goes as it came.
 *
 * The executor names an object's records on the first event of each write of
 * it alone, and an object can be written more than once — the emails that
 * waited for their task after the others, the standard prices before the
 * custom ones. The page's events are throttled, and the throttle keeps the
 * last of those that come within its interval: a write's first event followed
 * at once by its first batch never reached the page, and its records were
 * lost from the node card, which added up what each event named. Carried on
 * every event of the object, the count reaches the page with whichever event
 * does, and the page takes it as it comes.
 */
function countsSoFar(): (event: ForgeProgressEvent) => ForgeProgressEvent {
  const found = new Map<string, CountsSoFar>();
  return (event) => {
    const before = found.get(event.objectName) ?? {};
    const counts: CountsSoFar = {
      ...before,
      ...(typeof event.recordCount === 'number'
        ? { recordCount: (before.recordCount ?? 0) + event.recordCount }
        : {}),
      ...(typeof event.fieldCount === 'number' ? { fieldCount: event.fieldCount } : {}),
      ...(typeof event.createableFieldCount === 'number'
        ? { createableFieldCount: event.createableFieldCount }
        : {}),
    };
    found.set(event.objectName, counts);
    return { ...event, ...counts };
  };
}

/**
 * Local alias for the shared payload validator (bridge/validatePayload.ts).
 * Kept as a one-line wrapper so the call sites below stay readable.
 */
function parsePayload<T>(
  schema: z.ZodType<T>,
  msg: InboundRequest,
  responseType: string,
  deps: HandlerDeps,
): T | null {
  return validatePayload(schema, msg, responseType, deps);
}

/**
 * The lock a run holds on its journal while it writes it, read and taken by
 * the path of the journal: the file a run of any process holds — the command
 * line's, the MCP server's, another window's (`ForgeRunLock.ts`) —, which
 * keeps a removal, a resume and a second run off a journal still being
 * written. See {@link ForgeHandler.setJournalLocks}.
 */
export interface ForgeJournalLocks {
  /** Who holds the lock of the journal at `path`, alive; none when nobody does. */
  holder(path: string): ForgeRunLockHolder | undefined;
  /**
   * Take the lock of the journal at `path` for a run of this window about to
   * write it; one whose holder is alive is said, and nothing is taken.
   */
  take(
    path: string,
    run: { journalId: string; target?: string; resumes?: boolean; removes?: boolean },
  ): { release(): void } | { busy: ForgeRunLockHolder };
}

/** The lock files beside the journals, as the command line takes and reads them, a run of a window taking them as `editor`. */
const RUN_JOURNAL_LOCKS: ForgeJournalLocks = {
  holder: (path) => forgeRunWriting(path),
  take: (path, run) => {
    const taken = lockForgeRun(path, { ...run, ranFrom: 'editor' });
    return 'busy' in taken ? taken : { release: () => taken.lock.release() };
  },
};

/**
 * The requests sent for a run besides its executor's, both orgs alike, as its
 * result counts them (`requests`), and of them those its target was sent
 * (`target`): what its write gate prices with its writes. Without `target`,
 * none is told apart.
 */
interface RunLookups {
  requests: number;
  target?: number;
}

/** Count `requests` sent the target of a run for it, besides its executor's. */
function sentTheTarget(lookup: RunLookups, requests = 1): void {
  lookup.requests += requests;
  if (lookup.target !== undefined) lookup.target += requests;
}

/** Optional v2 services injected alongside the ForgeOrchestrator. */
export interface ForgeServices {
  /** Optional plan generator for wave-based planning. */
  planGenerator?: ForgePlanGenerator;
  /** Optional compliance service for PII reports. */
  complianceService?: ForgeComplianceService;
  /** Optional metadata diff service for schema comparison. */
  metadataDiff?: ForgeMetadataDiff;
  /** What rehearses a run: its rows created in the target, every write rolled back. */
  rehearser?: ForgeRehearser;
  /** What reads the automation the target runs on the objects a run writes. */
  targetAutomation?: TargetAutomationReader;
  /** What reads from the target's metadata what will refuse or surprise a run. */
  targetGaps?: TargetGapReader;
  /**
   * Workspace-file template store. Present only when a folder is open — a
   * folderless window has no `.sandforge/` to write into and falls back to
   * ConfigStore.
   */
  templateStore?: ForgeTemplateStore;
  /**
   * The removal plans of past runs, kept apart from the history so a run the
   * history dropped stays removable. Without it, a run is removable while the
   * history lists it.
   */
  removalPlans?: ForgeRemovalPlanStore;
  /** What the runs that write have created, read and owe, kept as they go. */
  runJournal?: ForgeRunJournal;
  /**
   * How many requests to Salesforce the executor's deps have sent so far —
   * what a run counts its calls by (`ForgeExecutorDeps.requestsSent`). Read
   * as the run goes, so its progress can say the calls it has made; without
   * it the progress says none, as the result does.
   */
  requestsSent?: () => number;
  /**
   * Of those requests, how many went to `orgId`: what a run's write gate
   * prices of what the executor sent its target before it, the source's
   * reads apart. Without it the gate prices none of them.
   */
  requestsSentTo?: (orgId: string) => number;
  /**
   * What a run that mutes the target's automation reads and assigns in the
   * target (`AutomationMuteLease`): the org's connection, unless told.
   */
  muteOrg?: (orgId: string) => Promise<MuteOrg>;
  /** Where and how the mute leases are kept: the home directory's, unless told. */
  muteLeases?: MuteLeaseOptions;
  /**
   * The Bulk API jobs the runs closed and could not read back, the org
   * writing them perhaps still (`LostBulkJobs`), each readable again by its
   * id through its target's connection.
   */
  lostBulkJobs?: LostBulkJobs;
  /**
   * The lock a run holds on its journal while it writes it, which the command
   * line, the MCP server and every window read (see `setJournalLocks`).
   */
  journalLocks?: ForgeJournalLocks;
}

/**
 * The checkpoint a run took before its first write that the run `forgeId`
 * of `history` is a part of — itself, the run it retries or resumes, and so
 * on — or undefined when none of them took one that is kept. A retry and a
 * resume are the same run: a checkpoint taken in their place would hold the
 * records the run already wrote, and a rewind to it would keep them.
 */
function checkpointOfTheLine(
  forgeId: string,
  history: readonly ForgeExecutionResult[],
): RunCheckpointTaken | undefined {
  const from = history.find((e) => e.forgeId === forgeId);
  for (const run of forgeLineOfRuns(from, history)) {
    if (run?.checkpoint?.state === 'taken') return run.checkpoint;
  }
  return undefined;
}

/** The checkpoint a run asked for at its write gate, and what the gate tells of it. */
interface WriteGateCheckpoint {
  /** What the checkpoint is asked of, but the objects the run writes, which the gate knows. */
  ask: Omit<BeforeRunAsk, 'written'>;
  /** The run's own mark, which alone does not refuse the take. */
  own: BeforeRunOwn;
  /** The run's Stop: it stops the take between two reads, keeping nothing. */
  signal: AbortSignal;
  /** Told, on a simulation, what it would hold and cost, and the refusal it would meet. */
  onEstimate: (estimate: RunCheckpointEstimate) => void;
  /** Told once it is taken, before the lease and the first write. */
  onTaken: (taken: RunCheckpointTaken) => void;
  /** The take's progress, as a share done: the run says it takes the checkpoint first. */
  onProgress?: (percentage: number) => void;
}

/** Message types handled by ForgeHandler. */
const FORGE_TYPES = new Set([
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
]);

/** Timeout for plan generation in milliseconds. */
const PLAN_TIMEOUT_MS = 30_000;

/** Timeout for reading what a query chooses before Discover, in milliseconds: a page or two of ids. */
const ROOTS_PREVIEW_TIMEOUT_MS = 60_000;

/**
 * Timeout for reading how the source org classifies a run's fields, in
 * milliseconds: one Tooling request for up to ten objects, a clone of the whole org's
 * hundreds of them included.
 */
const CLASSIFICATION_TIMEOUT_MS = 180_000;
/** Past the time the read itself starts no more objects in: what its last queries may take. */
const TEXTS_LIKE_NAMES_TIMEOUT_MS = 90_000;

/** Timeout for compliance report generation in milliseconds. */
const COMPLIANCE_TIMEOUT_MS = 30_000;

/** Timeout for metadata diff comparison in milliseconds. */
const METADATA_DIFF_TIMEOUT_MS = 60_000;

/** Timeout for reading the target's automation, in milliseconds. */
const AUTOMATION_TIMEOUT_MS = 60_000;

/** Timeout for listing what a sweep would take, in milliseconds: the automation read, then one read per object. */
const SWEEP_LIST_TIMEOUT_MS = 120_000;

/** Why a sweep is refused for a run the history dropped. */
const SWEEP_NEEDS_HISTORY =
  'The history no longer holds this run: what its id map holds cannot be told from what the ' +
  'target’s automation created, and the sweep deletes nothing. Delete its records without it.';

/** Timeout for reading the target's gaps from its metadata, in milliseconds. */
const GAPS_TIMEOUT_MS = 60_000;

/**
 * How long a read of the target's automation Review asked for stands for the
 * run its Execute starts, in milliseconds. Past it, a flow switched on in the
 * meantime would go unsaid: the run reads again.
 */
const AUTOMATION_REUSE_MS = 10 * 60_000;

/** The reads of the target's automation kept for the runs Execute starts. */
const AUTOMATION_READS_KEPT = 8;

/** The discoveries whose requests are kept for the runs of their graphs. */
const DISCOVERIES_KEPT = 8;

/**
 * What the target runs on the objects a run writes, read before it — Review's
 * read reused, or its own — or why it could not be read.
 */
type TargetAutomationRead =
  | { automation: ForgeTargetAutomation; reused: boolean }
  | { unread: string };

/** Timeout for reading the target's data storage before the first write, in milliseconds. */
const LIMITS_TIMEOUT_MS = 30_000;

/** Timeout for reading both orgs' record types before a run, in milliseconds. */
const RECORD_TYPES_TIMEOUT_MS = 30_000;

/** ConfigStore key of the templates of the windows with no folder open. */
const TEMPLATES_KEY = 'forge:templates';

/** The templates a window holds, as it lists them. */
interface HeldTemplates {
  templates: ForgeTemplate[];
  /** Why the templates an import left for the workspace are not among them: the file refused them. */
  importNotMerged?: string;
}

/** ConfigStore key for persisted forge execution history. */
const HISTORY_KEY = 'forge:history';

/** What the removals of a run left on it, as its history entry and its kept plan both hold it. */
type RemovalState = Pick<
  ForgeRemovalPlan,
  'undo' | 'removalStamps' | 'removalSpans' | 'removalLeft' | 'sweep'
>;

/**
 * A run whose records a removal takes, from its history entry or from the
 * plan kept of it once the history dropped it.
 */
/**
 * Whether what a run's last removal kept or had refused may be the sets the
 * target's duplicate rules made of its records, which no plan names: the run
 * kept the user it wrote as, the sets' last modifier, and the removal left
 * something. Asked with the records changed since, a removal of such a run
 * with none of its own records left reads them again (`handleUndo`).
 */
function setsMayBeLeft(run: Pick<ForgeExecutionResult, 'runUserId' | 'undo'>): boolean {
  return run.runUserId !== undefined && run.undo !== undefined && !removalTookAll(run.undo);
}

type RunToRemove = Pick<ForgeRemovalPlan, 'forgeId' | 'targetOrgId' | 'writtenBetween'> &
  UndatedRun &
  RemovalState &
  RunThatFilled & {
    /** Rows a call of the run may have written under ids it never learned. */
    unreachable: number;
    /** Of what the target holds of them, what another run may have written: see `ForgeUndoResult`. */
    callsBeside?: ForgeUndoResult['callsBeside'];
    /** Why some were never looked for in the target: see `ForgeUndoResult.notLookedFor`. */
    notLookedFor?: ForgeUndoResult['notLookedFor'];
    /** What looking for the calls it had under way found: see `ForgeUndoResult.notices`. */
    callsFound?: RunNotice[];
    /**
     * The part of the journal that holds the run's ids, when its entry keeps
     * none: what a removal leaves is kept beside it, and counted on the entry.
     */
    inJournal?: { journalId: string; part: number };
    /** The run's journal, and its part, which date a run its entry does not (`datedByItsJournal`). */
    journalId?: string;
    journalPart?: number;
    /** The user the run wrote as, where its entry kept it (`ForgeExecutionResult.runUserId`). */
    runUserId?: string;
    /** Every record it created, counted, whatever its removals took; absent where only what they left is known. */
    created?: ForgeRemovalLeftCount[];
  };

/** Another part of the run a removal takes one part of, as {@link ForgeHandler} reads it. */
interface OtherPart {
  forgeId: string;
  /** The journal it was written through, when it kept one. */
  journalId?: string;
  /** The part of the journal its ids are in, when its entry keeps none. */
  inJournal?: { journalId: string; part: number };
  /** Its records, its span, its stamps, and its later parts, as its own removal reads them. */
  alongside: RunPartAlongside;
  /** What its earlier removals took, when one ran. */
  undo?: ForgeUndoMark;
  /** The objects of its records left. */
  objects: string[];
  /** How many of its records are left. */
  records: number;
}

/** The run's other parts, and what lets their journals go once the removal is through. */
interface OtherParts {
  parts: OtherPart[];
  /**
   * When the removals of every part of the run on its org ran, each once, as
   * each removal reads its own: what one part's removal had the org create —
   * the tracked change its deletes wrote on another part's opportunity — is
   * that removal's doing for the next one too.
   */
  spans: ForgeRemovalSpan[];
  /** The parts that took up the run removed: see `laterPartsReader`. */
  laterParts: RunLaterPart[];
  close: () => void;
}

/**
 * Of what a removal kept for records that stay, what the run's other parts no
 * removal was asked for yet hold: each such part whose records left are of
 * objects among the holders, with those objects (`heldByOtherParts`). The
 * lines the platform copied onto a quote of that part count as its own, as
 * its removal takes them (`objectsRemovedOf`).
 */
function heldByOtherPartsOf(
  objects: readonly ForgeUndoObjectResult[],
  parts: readonly OtherPart[],
): NonNullable<ForgeUndoResult['heldByOtherParts']> {
  const holders = [...new Set(objects.flatMap((o) => (o.keptDependents > 0 ? o.heldBy : [])))];
  return parts.flatMap((part) => {
    if (part.undo) return [];
    const others = [
      ...objects.map((o) => o.objectApiName),
      ...parts.flatMap((other) => (other === part ? [] : other.objects)),
    ];
    const takes = objectsRemovedOf(part.objects, others);
    const held = holders.filter((object) => takes.includes(object));
    return held.length > 0 ? [{ forgeId: part.forgeId, objects: held }] : [];
  });
}

/**
 * The Bulk API jobs a resume found the org had not ended, as its question
 * says them (`WriteConfirmation.jobsUnderway`): each job, its state and what it
 * processed, and, for one still open, the minutes left of its hour of grace,
 * rounded up, as the reconciliation read them.
 */
function jobsUnderwayOf(
  jobs: readonly InFlightJobUnderway[],
): NonNullable<WriteConfirmation['jobsUnderway']> {
  return jobs.map((job) => ({
    objectApiName: job.objectApiName,
    jobId: job.jobId,
    rows: job.rows,
    ...(job.state !== undefined ? { state: job.state } : {}),
    ...(job.processed !== undefined ? { processed: job.processed } : {}),
    ...(job.graceLeftMs !== undefined
      ? { minutesLeft: Math.max(1, Math.ceil(job.graceLeftMs / 60_000)) }
      : {}),
  }));
}

/**
 * Why a removal looked in the target for none of some rows a call of the run
 * may have written, said with them rather than counted silently: the insert
 * calls its journal still holds open, of a run an earlier removal marked —
 * looked for before the first removal only — and the rows no call the journal
 * holds names, which went by upsert in a journal kept before upsert calls
 * were: a run's journal keeps them now, and they are looked for by their
 * external id. Nothing of a run whose journal was not read.
 */
function notLookedForOf(
  mayHaveBeenWritten: ForgeExecutionResult['mayHaveBeenWritten'],
  looked: { reconciled?: InFlightReconciliation; callsNotLookedFor?: number; journalRead?: true },
): ForgeUndoResult['notLookedFor'] {
  if (!looked.journalRead) return undefined;
  const calls = looked.callsNotLookedFor ?? 0;
  // With calls still open, which of the rows they sent is not known.
  const lookedFor = looked.reconciled?.lookedFor ?? new Set<string>();
  const upserted =
    calls > 0
      ? 0
      : (mayHaveBeenWritten ?? []).reduce(
          (sum, { sourceIds }) => sum + sourceIds.filter((id) => !lookedFor.has(id)).length,
          0,
        );
  if (calls === 0 && upserted === 0) return undefined;
  return {
    ...(calls > 0 ? { callsAfterRemoval: calls } : {}),
    ...(upserted > 0 ? { notJournaled: upserted } : {}),
  };
}

/** ConfigStore category for all forge data. */
const FORGE_CATEGORY = 'forge';

/**
 * What Production Guard is told a run will write: the objects of the graph
 * the run takes, and the most records of them it can write — an unknown
 * number when one of them was never counted and nothing caps it.
 *
 * A starter template's graph skips discovery and holds each count at a
 * placeholder zero, and the guard was given the graph's total and its first
 * node: a production confirmation read "INSERT 0 Account record(s)" of a run
 * that writes every object of the template, and a graph whose first node the
 * user had left out was named after that node alone, with its records.
 *
 * A node's count is discovery's `COUNT()` of its whole table, and the guard
 * was told the sum of them as what the run writes. A clone of one record
 * reads the few rows of each table its record reaches — 272 records, of an
 * opportunity cloned between two sandboxes, from tables discovery counted
 * 4 315 rows in — and no run reads more of an object than the cap on each
 * (`maxRecordsPerObject`), which the sum ignored. Each table now counts for
 * no more than the cap, and a clone of one record is said to write at most
 * the total, as is a capped run of objects nobody counted. The run also
 * writes objects the graph does not hold — the catalog, order items, the
 * parents its records name — which no count before the run can bound: the
 * guard says so after the count.
 */
function guardedWrites(
  graph: ForgeGraph,
  config: Pick<
    ForgeConfig,
    'inputMode' | 'recordId' | 'soqlQuery' | 'queryScope' | 'maxRecordsPerObject'
  >,
): Pick<OperationRequest, 'objectName' | 'recordCount' | 'alsoWrites'> {
  const written = graph.nodes.filter((node) => node.included);
  const objectName = written.map((node) => node.objectApiName).join(', ') || 'ForgeData';
  const alsoWrites = RELATED_RECORDS_ALSO_WRITTEN;
  // A clone of the whole org copies every row whatever cap a config carried
  // over (`forgeExecuteOptions`): none bounds what it writes.
  const cap = config.inputMode === 'org' ? undefined : config.maxRecordsPerObject;
  // Record-scoped: a record, or the records a query chooses, read with what
  // they reach alone, where discovery counted whole tables.
  let atMost = isRecordScoped(config);
  let records = 0;
  for (const node of written) {
    if (node.recordCountUnknown === true) {
      if (cap === undefined) return { objectName, recordCount: 'unknown', alsoWrites };
      records += cap;
      atMost = true;
    } else {
      records += cap === undefined ? node.recordCount : Math.min(node.recordCount, cap);
    }
  }
  return { objectName, recordCount: atMost ? { atMost: records } : records, alsoWrites };
}

/**
 * The result a clone of the whole org's dry run answers with: what it would
 * insert, counted, and nothing written. A run its gate would refuse is not
 * a dry run that went well: it ends as a failure, as the command line's
 * exits 1, the refusals in the dry run beside it.
 */
function wholeOrgDryRunResultOf(
  graph: ForgeGraph,
  startedAt: number,
  dry: WholeOrgDryRun,
): ForgeExecutionResult {
  return {
    forgeId: `forge-${Date.now()}`,
    status: dry.wouldBeRefused.length > 0 ? 'failure' : 'success',
    graph,
    duration: Date.now() - startedAt,
    timestamp: new Date().toISOString(),
    idRemapCount: 0,
    createdCount: 0,
    dryRun: true,
    wouldInsertCount: dry.totalRows,
  };
}

/**
 * What tells one read of the target's automation from another: the org, and
 * the objects and required lookups of the graph it was read for, which say
 * the objects the run writes (`objectsTheRunWrites`). An object the user left
 * out counts as written, as Review reads it: the run reads the same, and
 * says nothing of what fires on an object it leaves out.
 */
function automationKey(targetOrgId: string, graph: Pick<ForgeGraph, 'nodes' | 'edges'>): string {
  const nodes = graph.nodes
    .map((node) => `${node.objectApiName}:${node.included || node.leftOutByUser === true ? 1 : 0}`)
    .sort();
  const edges = graph.edges
    .map((edge) => `${edge.sourceObject}>${edge.targetObject}:${edge.required === true ? 1 : 0}`)
    .sort();
  return JSON.stringify([targetOrgId, nodes, edges]);
}

/**
 * What tells the graph one discovery answered from another's, for a run of it
 * to price what that discovery sent (`discoverySent`): both orgs, and the
 * objects it found, whichever of them Review then leaves out.
 */
function discoveryKey(
  orgs: Pick<ForgeConfig, 'sourceOrgId' | 'targetOrgId'>,
  graph: Pick<ForgeGraph, 'nodes'>,
): string {
  const objects = (graph.nodes ?? []).map((node) => node.objectApiName).sort();
  return JSON.stringify([orgs.sourceOrgId, orgs.targetOrgId, objects]);
}

/** What the target runs, without the objects the user left out. */
function withoutObjects(
  automation: ForgeTargetAutomation,
  leftOut: ReadonlySet<string>,
): ForgeTargetAutomation {
  if (leftOut.size === 0) return automation;
  return {
    ...automation,
    objectsRead: automation.objectsRead.filter((name) => !leftOut.has(name)),
    objects: automation.objects.filter((object) => !leftOut.has(object.objectApiName)),
  };
}

/**
 * A run's result, with the calls made for it before the executor had it —
 * the record types read from both orgs — among the calls it counts. A result
 * that counts none is left so: the lookup's alone would read as the run's.
 */
function withCallsBefore(result: ForgeExecutionResult, calls: number): ForgeExecutionResult {
  return result.apiCalls === undefined ? result : { ...result, apiCalls: result.apiCalls + calls };
}

/**
 * A sample's result with why the run drew its own plan when one was at hand,
 * and whether it took up the plan of the run it retries, as its question said
 * them: the results say them too. Only the question did, and the results of
 * a run that drew again did not say why.
 */
function withSampleWhy<T extends { sample?: WholeOrgSampleResult }>(
  ran: T,
  sample: Pick<SampleOfTheRun, 'drawnAgain' | 'ofTheRunRetried'> | undefined,
): T {
  if (!ran.sample || !sample || (!sample.drawnAgain && !sample.ofTheRunRetried)) return ran;
  return {
    ...ran,
    sample: {
      ...ran.sample,
      ...(sample.drawnAgain ? { drawnAgain: sample.drawnAgain } : {}),
      ...(sample.ofTheRunRetried ? { ofTheRunRetried: true as const } : {}),
    },
  };
}

/**
 * Whether a run ended on the executor's abort (`ForgeAbortedError`) rather
 * than on a failure. Read by its name: the executor's module is loaded with
 * the Forge services, after activation, and importing its class here would
 * bring it and what it loads into the activation bundle.
 */
function isForgeAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'ForgeAbortedError';
}

/** A rehearsal stopped at its question: declined, or nobody to ask. Nothing was sent. */
class RehearsalStoppedError extends Error {
  constructor(
    readonly code: 'REHEARSAL_DECLINED' | 'CONFIRMATION_UNAVAILABLE',
    message: string,
  ) {
    super(message);
    this.name = 'RehearsalStoppedError';
  }
}

/** What a rehearsal's entry in the audit trail says of what it judged: counts only. */
function rehearsalAuditDetails(rehearsal: ForgeRehearsal): Record<string, number> {
  const { judged, passed, linked = 0, linkedIfMatchedAsRead = 0 } = rehearsal;
  return {
    sampled: rehearsal.sampled,
    judged,
    passed,
    linked,
    linkedIfMatchedAsRead,
    refused: judged - passed - linked - linkedIfMatchedAsRead,
    notJudged: rehearsal.notJudged,
    updatesJudged: rehearsal.updatesJudged,
    updatesRefused: rehearsal.updatesJudged - rehearsal.updatesPassed,
    updatesNotRehearsed: rehearsal.updatesNotRehearsed,
    calls: rehearsal.calls,
  };
}

/**
 * Domain handler for forge-related webview-to-extension messages.
 *
 * Routes forge:* message types to the ForgeOrchestrator and manages
 * templates, execution history, and abort/pause/resume lifecycle.
 * Templates are kept in the workspace file, or in ConfigStore with no folder
 * open; history in ConfigStore. Both survive an extension reload.
 */
export class ForgeHandler implements DomainHandler {
  private abortController: AbortController | null = null;
  /* The discoveries, the runs waiting on Production Guard and the run under
     way, by the request of each, which a stop names (see `ForgeStops`). A run
     waiting on the guard is kept from before the guard is asked: its
     confirmation waits on a person, and the run's controller was set only
     once the guard had answered, so an Abort sent meanwhile found no run to
     stop, and the run went ahead once confirmed while the page read
     STOPPING... until it answered. */
  private readonly stops = new ForgeStops();
  /* The run the registry is tracking for this handler. Stop has to reach the
     registry, not just the controllers: a run whose promise simply settles is
     recorded as completed, so a clone the user stopped was listed as finished
     in Live Operations and announced as one. A discovery's is kept with it. */
  private executeOperationId: string | null = null;
  /**
   * The org the run under way writes to; none while it only simulates, or
   * when no run is under way. A checkpoint of it is refused meanwhile: it
   * would hold the run's records half written.
   */
  private writingTo: string | null = null;
  private orchestrator?: ForgeOrchestrator;
  private planGenerator?: ForgePlanGenerator;
  private complianceService?: ForgeComplianceService;
  private metadataDiff?: ForgeMetadataDiff;
  private targetAutomation?: TargetAutomationReader;
  private targetGaps?: TargetGapReader;
  /** The requests the executor's deps have sent so far, when they count them. */
  private requestsSent?: () => number;
  /** Of those, the ones sent one org, when they count them by org. */
  private requestsSentTo?: (orgId: string) => number;
  /** What a run that mutes reads and assigns in its target, when not the org's connection. */
  private muteOrgOf?: (orgId: string) => Promise<MuteOrg>;
  /** Where and how the mute leases are kept, when not the home directory's. */
  private muteLeases?: MuteLeaseOptions;
  /** The Bulk API jobs the runs closed and lost, which a muted run waits for (see {@link ForgeServices}). */
  private lostBulkJobs?: LostBulkJobs;
  /**
   * What a run asked to take a checkpoint of what it writes before its first
   * write takes it through (`Checkpoint first`). Without it, such a run is
   * refused at its write gate, nothing written: the option promised a rewind.
   */
  private beforeRunCheckpoints?: BeforeRunCheckpoints;
  /** The rewinds this machine keeps of the orgs; none until set. */
  private rewindsKept?: RewindsKept;
  /** What they did of the runs a retry or a resume is asked of. */
  private readonly rewoundIn = (orgId: string) => rewoundRunsIn(orgId, this.rewindsKept);
  private rehearser?: ForgeRehearser;
  /** The operation of the rehearsal under way, when one is: one at a time. */
  private rehearseOperationId: string | null = null;
  /**
   * Workspace-file template store, present only when a folder is open.
   *
   * Templates live in `.sandforge/forge-templates.json` so a recipe can be
   * committed and shared. ConfigStore (VSCode globalState) keeps the templates
   * of a window with no folder open.
   */
  private templateStore?: ForgeTemplateStore;
  /** The removal plans of past runs, kept past the history's twenty (see {@link ForgeServices}). */
  private removalPlans?: ForgeRemovalPlanStore;
  private runJournal?: ForgeRunJournal;
  /** The runs of the other modules on an org, for a sweep to be told of them; none until set. */
  private otherModuleRuns: OtherModuleRuns = () => Promise.resolve([]);
  /** The journals of the runs under way, which a listing of the runs leaves where they are. */
  private readonly journalsRunning = new Set<string>();
  /** The lock a run holds on its journal, which another process reads: the lock files beside the journals. */
  private journalLocks: ForgeJournalLocks = RUN_JOURNAL_LOCKS;

  /**
   * Per-org `describeGlobal` result, keyed by org id.
   *
   * The preview path only needs the key-prefix -> {name,label} table, but
   * `conn.describeGlobal()` re-downloads 1-2 MB of JSON on every call. The
   * webview fires a preview on each corrected record id the user pastes, so
   * a handful of typos used to cost as many full downloads.
   *
   * Same mechanism, keys and TTL as the caches in
   * `composition/forgeComposition.ts` and `FrozenDatasetHandler` — org id as
   * the key means switching org can never read another org's schema, and the
   * 5-minute TTL bounds how stale a freshly deployed SObject can be.
   */
  private readonly describeGlobalCache = new SchemaCache<
    Array<{ name: string; label: string; keyPrefix: string | null }>
  >({
    defaultTtl: 5 * 60_000,
    maxSize: 16,
    maxSizeBytes: 50 * 1024 * 1024,
  });

  /** Tracks DML operations to prevent duplicate forge executions. */
  private readonly dmlTracker = new DmlOperationTracker();

  /** The runs whose records are being removed, by `forgeId`: one removal at a time each. */
  private readonly removing = new Set<string>();

  /** The simulations and rehearsals ended lately, for the entry of the run that follows them. */
  private readonly trials = new RecentTrials();
  /** The last simulation of each case this window ran: what it counted to write. */
  private readonly simulations = new LastSimulations();
  /**
   * Of each case whose last simulation drew a sample of the whole org, the
   * fingerprint of the setup it was drawn for: a run that finds no plan of
   * its own setup says why it draws its own — the simulation was set up
   * otherwise, or its plan is gone.
   */
  private readonly sampleSimulations = new Map<string, string>();
  /**
   * The setups whose simulation's plan a sweep removed, a day old or more,
   * as the panels opened or a sample was drawn: a run of one finds no plan,
   * and says it was a day old (`tooOld`) rather than nothing — in a window
   * opened since, nothing else is known of that simulation.
   */
  private readonly samplePlansSwept = new Set<string>();
  /**
   * The setups whose simulation's roots a sweep removed, a day old or more,
   * as the panels opened or a run started, with what they held: a run of
   * one finds no roots kept, reads its query again and says what the
   * simulation held (`readAgain`) rather than nothing. Its ids are not kept.
   */
  private readonly rootPlansSwept = new Map<string, RootPlanSwept>();
  /** The runs whose records are being verified, by `forgeId`: one verification at a time each. */
  private readonly verifying = new Set<string>();
  /** The runs whose values are being verified, by `forgeId`: one verification at a time each. */
  private readonly verifyingValues = new Set<string>();
  /**
   * Where a verification of a run's values is held for its attestation and
   * the records it lists: the masking verifications' own, which saves the one
   * and opens the others (`dataops:anonymize:verify:export`, `:open`).
   */
  private maskingsHeld?: MaskingsHeld;

  /**
   * The reads of the target's automation Review asked for, by org and graph
   * (`automationKey`), kept for the run its Execute starts: read once as
   * Review opens, it is read again only when it failed, is too old, or was
   * for another graph. One still under way is waited for.
   */
  private readonly automationReads = new Map<
    string,
    { orgId: string; at: number; read: Promise<ForgeTargetAutomation> }
  >();

  /**
   * The orgs whose next run reads their automation again, whatever read is
   * kept for it: a question about it was declined (`readAutomationAgain`).
   */
  private readonly automationReadAgain = new Set<string>();

  /**
   * What each discovery sent the two orgs, by the graph it answered
   * (`discoveryKey`), for the write gate of a run of that graph to price it
   * with the run's writes, as the command line prices what it sent before
   * its gate: the graph the page sends back to be run keeps none of it
   * (`forgeGraphSchema`). A graph the session's cache served sent nothing.
   */
  private readonly discoverySent = new Map<string, { source: number; target: number }>();

  /**
   * The tracker the Monitor's Live Operations panel lists, where a removal
   * shows with a Cancel that reaches it through the background registry.
   */
  private liveTracker?: LiveOperationTracker;

  /**
   * Cooldown after a run that actually wrote records, keyed by the
   * content-derived operation id -> epoch ms of that run's completion.
   *
   * Only a run that created something arms it: a failed clone, or one that
   * wrote nothing, must be retryable immediately.
   */
  private readonly lastWriteAt = new Map<string, number>();

  /**
   * How long an identical, already-executed forge run is refused.
   *
   * The guard exists to swallow an accidental double submit, not to lock a
   * recipe out: the tracker's 1h TTL used to do exactly that, and it applied
   * to failed runs too — a clone that died on the first object could not be
   * retried for a full hour.
   */
  private static readonly DUPLICATE_COOLDOWN_MS = 60_000;

  /** Opens a record a run created in the system browser (see {@link handleOpenRecord}). */
  private readonly externalBrowser: ExternalBrowserAdapter;

  /** Writes the Id map of a run whose ids are in its journal where the user picks (see {@link handleExportIds}). */
  private readonly saveDialog: SaveDialogAdapter;

  /**
   * @param deps - Injected handler dependencies.
   * @param externalBrowser - Injected for tests; defaults to VS Code's `openExternal`.
   * @param saveDialog - Injected for tests; defaults to VS Code's save dialog.
   */
  constructor(
    private readonly deps: HandlerDeps,
    externalBrowser?: ExternalBrowserAdapter,
    saveDialog?: SaveDialogAdapter,
  ) {
    this.externalBrowser = externalBrowser ?? new ExternalBrowserAdapter();
    this.saveDialog = saveDialog ?? new SaveDialogAdapter();
  }

  /**
   * Drop what Forge holds about an org that is no longer the org it was.
   *
   * A refreshed sandbox is a new copy of production behind the same id: its
   * prefix table, its describes and every dependency graph discovered on it
   * describe the org the refresh replaced — root records that are gone,
   * counts from before, fields production may not have.
   *
   * @param orgId - The registered org.
   */
  forgetOrg(orgId: string): void {
    this.describeGlobalCache.invalidate(orgId);
    this.orchestrator?.clearDiscoveryCache([orgId]);
    for (const [key, kept] of this.automationReads) {
      if (kept.orgId === orgId) this.automationReads.delete(key);
    }
  }

  /**
   * Inject forge orchestrator and optional v2 services.
   *
   * @param orchestrator - The ForgeOrchestrator instance.
   * @param services - Optional additional Forge v2 services.
   */
  setForgeOrchestrator(orchestrator: ForgeOrchestrator, services?: ForgeServices): void {
    this.orchestrator = orchestrator;
    if (services) {
      this.planGenerator = services.planGenerator;
      this.complianceService = services.complianceService;
      this.metadataDiff = services.metadataDiff;
      this.targetAutomation = services.targetAutomation;
      this.targetGaps = services.targetGaps;
      // Composition has always built and passed this store; the assignment was
      // simply missing, so every saved recipe went to globalState instead of
      // `.sandforge/forge-templates.json` and could not be committed or shared.
      this.templateStore = services.templateStore;
      this.removalPlans = services.removalPlans;
      this.runJournal = services.runJournal;
      this.requestsSent = services.requestsSent;
      this.requestsSentTo = services.requestsSentTo;
      this.muteOrgOf = services.muteOrg;
      this.muteLeases = services.muteLeases;
      this.lostBulkJobs = services.lostBulkJobs;
      this.rehearser = services.rehearser;
      if (services.journalLocks) this.journalLocks = services.journalLocks;
    }
  }

  /** Inject the tracker the Monitor's Live Operations panel lists. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /** Inject what a run takes a checkpoint of what it writes before its first write through. */
  setBeforeRunCheckpoints(checkpoints: BeforeRunCheckpoints): void {
    this.beforeRunCheckpoints = checkpoints;
  }

  /** Inject where the rewinds of the orgs are read, which the history marks its runs by. */
  setRewindsKept(rewinds: RewindsKept): void {
    this.rewindsKept = rewinds;
  }

  /** Inject where a verification of a run's values is held for its attestation. */
  setMaskingsHeld(held: MaskingsHeld): void {
    this.maskingsHeld = held;
  }

  /**
   * Put a run on the background registry for as long as it lasts.
   *
   * Forge was the one long module that registered nothing, so the registry's
   * dispose — the extension deactivating, the window closing — had no run to
   * abort: a clone in flight kept walking the source org and writing to the
   * target with nothing left to report what it did.
   *
   * The registry aborts a controller of its own, which the run then follows:
   * the walk through its own signal, and — for a write run only — the executor
   * by being told, because jsforce cannot cancel a request it has sent.
   * Cancelling one run from Live Operations must not take the other Forge
   * run in flight with it, and the orchestrator is shared by both; nor does
   * `handleAbort`, which stops the one operation its request names.
   *
   * @param operationId - Id the run reports progress under.
   * @param description - What the Live Operations panel shows.
   * @param controller - The run's own abort controller.
   * @param stopsExecutor - Whether a cancel also tells the shared orchestrator
   *   to stop writing. True for an execute, false for a discover.
   * @returns Call once the run has settled: with the error it failed on, or
   *   with nothing when it succeeded. A failed run is listed as failed instead
   *   of being announced as completed.
   */
  private trackRun(
    operationId: string,
    description: string,
    controller: AbortController,
    stopsExecutor = false,
  ): (error?: unknown) => void {
    const registry = this.deps.infraServices?.backgroundRegistry;
    if (!registry) return () => {};
    let settle: (error?: unknown) => void = () => {};
    const tracked = new Promise<void>((resolve, reject) => {
      settle = (error) => {
        if (error === undefined) resolve();
        else reject(error instanceof Error ? error : new Error(String(error)));
      };
    });
    const stop = new AbortController();
    stop.signal.addEventListener(
      'abort',
      () => {
        controller.abort();
        if (stopsExecutor) this.orchestrator?.abort();
      },
      { once: true },
    );
    registry.register(operationId, 'forge', description, tracked, stop);
    return settle;
  }

  /**
   * Whether a run of this window writes to the org now: a simulation writes to
   * none. `except` is the operation of a run a checkpoint is taken before:
   * its own mark does not count, and only its own.
   */
  isWritingTo(orgId: string, except?: string): boolean {
    return this.writingTo === orgId && (except === undefined || except !== this.executeOperationId);
  }

  /** Whether a run or a rehearsal is under way in this window: each counts what the reads send. */
  isRunning(): boolean {
    return this.executeOperationId !== null || this.rehearseOperationId !== null;
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!FORGE_TYPES.has(msg.type)) return false;

    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);

    switch (msg.type) {
      case 'forge:preview':
        await this.handleForgePreview(msg);
        return true;
      case 'forge:discover':
        await this.handleDiscover(msg);
        return true;
      case 'forge:execute':
        await this.handleExecute(msg);
        return true;
      case 'forge:pause':
        this.handleRunPause(msg, 'pause');
        return true;
      case 'forge:resume':
        this.handleRunPause(msg, 'resume');
        return true;
      case 'forge:abort':
        this.handleAbort(msg);
        return true;
      case 'forge:templates:list':
        await this.handleTemplatesList(msg);
        return true;
      case 'forge:templates:save':
        await this.handleSaveTemplate(msg);
        return true;
      case 'forge:templates:delete':
        await this.handleDeleteTemplate(msg);
        return true;
      case 'forge:history:list':
        await this.handleHistoryList(msg);
        return true;
      case 'forge:undo':
        await this.handleUndo(msg);
        return true;
      case 'forge:resume-run':
        await this.handleResumeRun(msg);
        return true;
      case 'forge:open-record':
        await this.handleOpenRecord(msg);
        return true;
      case 'forge:verify:request':
        await this.handleVerify(msg);
        return true;
      case 'forge:verify-masking:request':
        await this.handleVerifyMasking(msg);
        return true;
      case 'forge:export-ids:request':
        await this.handleExportIds(msg);
        return true;
      case 'forge:plan:request':
        await this.handlePlanRequest(msg);
        return true;
      case 'forge:classification:request':
        await this.handleClassificationRequest(msg);
        return true;
      case 'forge:texts-like-names:request':
        await this.handleTextsLikeNamesRequest(msg);
        return true;
      case 'forge:compliance:request':
        await this.handleComplianceRequest(msg);
        return true;
      case 'forge:metadata-diff:request':
        await this.handleMetadataDiffRequest(msg);
        return true;
      case 'forge:rehearse:request':
        await this.handleRehearseRequest(msg);
        return true;
      case 'forge:automation:request':
        await this.handleAutomationRequest(msg);
        return true;
      case 'forge:undo-automation:request':
        await this.handleUndoAutomation(msg);
        return true;
      case 'forge:undo-beside:request':
        await this.handleUndoBeside(msg);
        return true;
      case 'forge:undo-sweep:request':
        await this.handleUndoSweep(msg);
        return true;
      case 'forge:gaps:request':
        await this.handleGapsRequest(msg);
        return true;
      case 'forge:users:request':
        await this.handleUsersRequest(msg);
        return true;
      case 'forge:target-records:request':
        await this.handleTargetRecordsRequest(msg);
        return true;
      case 'forge:sample-budget:request':
        await this.handleSampleBudgetRequest(msg);
        return true;
      case 'forge:previewRoots':
        await this.handlePreviewRoots(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * The templates this window holds: its workspace file's, with the set a
   * profile import left for the workspace merged in; or, with no folder open,
   * the ConfigStore's.
   *
   * A workspace whose file was empty used to take the ConfigStore's list, as
   * the one-time move of the templates kept there before the file existed. No
   * release saved any there before the file existed: nothing sent a template
   * save before 1.35, and a window with a folder has written to its file since
   * 1.15. The move took what the ConfigStore held instead: the templates of a
   * window with no folder open, those a profile brought in, or another
   * project's, since every window wrote its list there. They landed in the
   * next project opened with an empty file, which they were never saved to.
   *
   * The ConfigStore's list is read as the workspace file is: a value that is
   * no list reads as no template, where it threw on the list the page asked
   * for, and the page got no answer.
   */
  private async loadTemplates(): Promise<HeldTemplates> {
    if (!this.templateStore) {
      const stored = this.deps.configStore.get<unknown>(TEMPLATES_KEY);
      return { templates: Array.isArray(stored) ? stored.filter(isTemplateEntry) : [] };
    }
    return this.withImportedTemplates(this.templateStore);
  }

  /**
   * The workspace file's templates, with the set a profile import left for
   * this workspace merged in: by id, the file's own entry winning, except on
   * the ids an import with "overwrite" brought.
   *
   * An imported set used to be read only in a workspace whose file was empty;
   * anywhere else the file's templates hid it. The set is merged once and then
   * dropped, so a template deleted afterwards does not come back. A set
   * imported in another workspace is left for that workspace's window: merged
   * here, it wrote one project's templates into another's file.
   *
   * A merge the file refuses — a read-only workspace, a full disk — threw past
   * the router, which answers nothing: the page waited out its timeout, on
   * every list, for as long as the set waited. The set now stays for the next
   * list to try again, and this one answers with what the file holds and why
   * the imported templates are not among them.
   *
   * @param store - This workspace's template file.
   */
  private async withImportedTemplates(store: ForgeTemplateStore): Promise<HeldTemplates> {
    const imported = importedTemplatesFor(this.deps.configStore, store.workspacePath);
    if (!imported) return { templates: await store.list() };
    let merged: ForgeTemplate[];
    try {
      merged = await store.merge(imported.templates, new Set(imported.replacing));
    } catch (err: unknown) {
      const reason = extractErrorMessage(err);
      logger.warn(`Imported forge templates not written into .sandforge/: ${reason}`);
      return { templates: await store.list(), importNotMerged: reason };
    }
    dropImportedTemplates(this.deps.configStore, store.workspacePath);
    logger.info('Merged an imported set of forge templates into .sandforge/');
    return { templates: merged };
  }

  /**
   * Persist templates: in the workspace file when a folder is open, so the
   * recipe can be committed and shared; in the ConfigStore when none is.
   *
   * A window with a folder open wrote its list to the ConfigStore as well,
   * over the list kept there: the templates a window with no folder open had
   * saved, or a profile had brought in, were gone at the next save in any
   * project. The ConfigStore now holds only the templates of the windows with
   * no folder open.
   */
  private async saveTemplates(templates: ForgeTemplate[]): Promise<void> {
    if (!this.templateStore) {
      this.deps.configStore.set(TEMPLATES_KEY, templates, FORGE_CATEGORY);
      return;
    }
    const existing = await this.templateStore.list();
    for (const stale of existing.filter((t) => !templates.some((n) => n.id === t.id))) {
      await this.templateStore.delete(stale.id);
    }
    for (const template of templates) {
      await this.templateStore.save(template);
    }
  }

  /** Load execution history from ConfigStore. */
  private loadHistory(): ForgeExecutionResult[] {
    return this.deps.configStore.get<ForgeExecutionResult[]>(HISTORY_KEY) ?? [];
  }

  /** Save execution history to ConfigStore. */
  private saveHistory(history: ForgeExecutionResult[]): void {
    this.deps.configStore.set(HISTORY_KEY, history, FORGE_CATEGORY);
  }

  /**
   * Start the duplicate cooldown for a run that wrote records, dropping the
   * stamps that already expired so the map stays bounded.
   */
  private noteForgeWrite(forgeOpId: string): void {
    const now = Date.now();
    for (const [id, at] of this.lastWriteAt) {
      if (now - at >= ForgeHandler.DUPLICATE_COOLDOWN_MS) {
        this.lastWriteAt.delete(id);
      }
    }
    this.lastWriteAt.set(forgeOpId, now);
  }

  /** Preview a single record by ID (resolve object type, fetch standard fields). */
  private async handleForgePreview(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(previewPayloadSchema, msg, 'forge:preview:error', this.deps);
    if (!parsed) return;
    const { recordId, orgId } = parsed;

    try {
      const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);

      // Resolve object type from record ID key prefix. The prefix table is
      // org-wide and identical for every preview, so it is cached per org
      // — without the cache each pasted record id re-downloaded the whole
      // describeGlobal payload.
      const keyPrefix = recordId.substring(0, 3);
      let sobjects = this.describeGlobalCache.get(orgId);
      if (!sobjects) {
        const globalDesc = await conn.describeGlobal();
        checkApiLimits(conn.limitInfo, 'forge:preview describeGlobal');
        sobjects = globalDesc.sobjects.map((s) => ({
          name: s.name,
          label: s.label,
          keyPrefix: s.keyPrefix ?? null,
        }));
        this.describeGlobalCache.set(orgId, sobjects);
      }
      const sobjectInfo = sobjects.find((s) => s.keyPrefix === keyPrefix);
      // Said of the org the record was looked for in, by a code the panel
      // words: "Record not found: 003…" named none, and a record pasted from
      // another org than the source picked read as one gone.
      const orgName = orgDisplayName(this.deps.orgManager.getOrg(orgId), orgId);
      const notIn = (code: 'UNKNOWN_KEY_PREFIX' | 'RECORD_NOT_FOUND', message: string): void => {
        this.deps.broker.postToWebview(
          buildResponse(this.deps, msg, 'forge:preview:error', { code, orgName, message }),
        );
      };

      if (!sobjectInfo) {
        notIn(
          'UNKNOWN_KEY_PREFIX',
          `No object of ${orgName} has ids starting "${keyPrefix}": the record is read from the ` +
            'source org picked.',
        );
        return;
      }
      // A record of an object no clone writes — a profile, a permission set —
      // is no root, as the command line refuses it: said before the record
      // is read, by its kind, which the panel words with the way to what it
      // stands for. Previewed, its fields were read and Discover walked from it.
      const rootKind = neverClonedRootKind(sobjectInfo.name);
      if (rootKind !== undefined) {
        this.deps.broker.postToWebview(
          buildResponse(this.deps, msg, 'forge:preview:error', {
            code: 'ROOT_NEVER_CLONED',
            orgName,
            objectApiName: sobjectInfo.name,
            rootKind,
            message:
              `The record is a ${sobjectInfo.name}, and ` +
              (neverClonedRootWords(sobjectInfo.name, { users: 'sandforge users' }) ?? ''),
          }),
        );
        return;
      }

      // Query the record with standard fields (with fallback for orgs not supporting FIELDS() syntax)
      const records = await queryWithFieldsFallback<Record<string, unknown>>(
        conn,
        sobjectInfo.name,
        `SELECT FIELDS(STANDARD) FROM ${sobjectInfo.name} WHERE Id = '${sanitizeSoqlValue(recordId)}' LIMIT 1`,
      );
      checkApiLimits(conn.limitInfo, `forge:preview query ${sobjectInfo.name}`);

      if (!records || records.length === 0) {
        notIn(
          'RECORD_NOT_FOUND',
          `Record ${recordId} is not in ${orgName}, or the user connected there cannot see it: ` +
            'the record is read from the source org picked.',
        );
        return;
      }

      const record = records[0];
      const skipKeys = new Set(['attributes', 'Id', 'IsDeleted']);
      const fields = Object.entries(record)
        .filter(([key]) => !skipKeys.has(key)) // An address is an object: its parts are fields.
        .filter(([, value]) => value != null && typeof value !== 'object' && value !== '')
        .slice(0, 8)
        .map(([key, value]) => ({ name: key, value: String(value) }));

      // Describe the object for total field count
      const objectDesc = await conn.describe(sobjectInfo.name);
      checkApiLimits(conn.limitInfo, `forge:preview describe ${sobjectInfo.name}`);
      const totalFieldCount = objectDesc.fields.length;

      const response = buildResponse(this.deps, msg, 'forge:preview:response', {
        objectApiName: sobjectInfo.name,
        objectLabel: sobjectInfo.label,
        recordId,
        fields,
        personalFields: previewPersonalFields(sobjectInfo.name, objectDesc.fields),
        totalFieldCount,
      });
      this.deps.broker.postToWebview(response);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'forge:preview', 'forge:preview:error', msg, err, {
        code: 'PREVIEW_ERROR',
      });
    }
  }

  private async handleDiscover(msg: InboundRequest): Promise<void> {
    if (!this.orchestrator) {
      sendHandlerError(
        this.deps,
        'forge:discover',
        'forge:discover:error',
        msg,
        new Error('Forge module is not initialized'),
        { code: 'NOT_INITIALIZED' },
      );
      return;
    }

    const parsed = parsePayload(discoverPayloadSchema, msg, 'forge:discover:error', this.deps);
    if (!parsed) return;
    // The most roots a clone from a query takes, filled in as its run fills
    // it: the cache key of what discovery reads takes it in.
    const config = this.withMaxRoots(parsed.config);
    // Kept under its request, beside the discoveries of other panels: a newer
    // discovery stopped any other, and the page that had asked for the other
    // waited for an answer that never came. The page that replaces its own
    // discovery stops it by name (Back, Discover again); past the number
    // walked at once, the oldest is stopped here, and answered as such.
    const controller = new AbortController();
    const operationId = `forge-discover-${this.deps.nextId()}`;
    const { discovery, superseded } = this.stops.beginDiscovery(msg.id, controller, operationId);
    for (const old of superseded) this.stopDiscovery(old);
    sendOperationStarted(this.deps, operationId, 'forge', 'Discovering object graph');
    const releaseRun = this.trackRun(operationId, 'Discovering object graph', controller);
    /** What the walk failed on, so the registry lists the run as failed. */
    let runError: unknown;

    // Throttle progress events to ~10/s. Without this, big graphs flood
    // the webview with hundreds of postMessages, each carrying a JSON
    // payload that vscode has to serialize. Terminal events are emitted
    // immediately; mid-stream events are coalesced. Hoisted out of try
    // so the catch path can flush pending events too.
    const throttledProgress = throttle((event: Record<string, unknown>) => {
      const progressMsg = buildResponse(this.deps, msg, 'forge:discover:progress', event);
      this.deps.broker.postToWebview(progressMsg);
    }, 100);

    try {
      logger.info('Forge discover started');
      const orchestrator = this.orchestrator;
      // What its reads send each org counted as they go, for Review to say
      // what discovery cost, as the command line says it.
      const { result: graph, sent } = await countingDiscovery(() =>
        orchestrator.discover(config, {
          // Absent, the discovery service keeps its own default. A clone of
          // the whole org takes every object it may copy, bounded by its own
          // limit and refused past it: a cap carried over is ignored.
          ...(config.inputMode === 'org' ? {} : { maxNodes: config.maxNodes }),
          signal: controller.signal,
          onProgress: (event) => throttledProgress(event as unknown as Record<string, unknown>),
        }),
      );
      throttledProgress.flush();
      if (controller.signal.aborted) {
        // Stopped, or superseded by a newer discovery. The BFS hands back the
        // partial graph it had reached, which is no answer: the page is told
        // the discovery stopped, and why, under its own request.
        sendOperationCompleted(this.deps, operationId, { aborted: true });
        this.answerStoppedDiscovery(msg, discovery);
        return;
      }
      assertRecordThere(config, graph);
      const discoveryRequests = discoveryRequestsOf(sent, config);
      const discovered = discoveryKey(config, graph);
      this.discoverySent.delete(discovered);
      if (discoveryRequests) this.discoverySent.set(discovered, discoveryRequests);
      for (const oldest of this.discoverySent.keys()) {
        if (this.discoverySent.size <= DISCOVERIES_KEPT) break;
        this.discoverySent.delete(oldest);
      }
      const response = buildResponse(this.deps, msg, 'forge:discover:response', {
        graph: discoveryRequests ? { ...graph, discoveryRequests } : graph,
      });
      // The whole graph, to the page that asked: only its discovery waits on it.
      this.deps.broker.replyToRequester(response);
      sendOperationCompleted(this.deps, operationId, { nodeCount: graph.nodes?.length ?? 0 });
      logger.info('Forge discover finished', {
        objects: graph.nodes?.length ?? 0,
        records: graph.totalRecords,
      });
    } catch (error: unknown) {
      // Flush any pending throttled progress event so the UI gets
      // the latest queue state before the error response arrives. Without
      // this, an abort mid-BFS leaves the wizard frozen on stale counts.
      throttledProgress.flush();
      // A stopped or replaced walk can still throw on its way out: a describe
      // cut short, a timeout. What its page is told is that it was stopped.
      if (controller.signal.aborted) {
        sendOperationCompleted(this.deps, operationId, { aborted: true });
        this.answerStoppedDiscovery(msg, discovery);
        return;
      }
      // Dual channel, single display, as for every other module:
      // `forge:discover:error` is what the discovery screen shows, and
      // `operation:failed` ends the run where it is listed. Left out, the
      // recent operations and the side panel showed a failed discovery as
      // running for the rest of the session.
      runError = error;
      sendHandlerError(this.deps, 'forge:discover', 'forge:discover:error', msg, error, {
        ...discoveryErrorAnswer(error),
      });
      sendOperationFailed(this.deps, operationId, extractErrorMessage(error), true, {
        extraPayload: { ...connectionToldOf(error) },
      });
    } finally {
      releaseRun(runError);
      this.stops.endDiscovery(discovery);
    }
  }

  /**
   * Stop a discovery a stop took, or a newer one superseded: through the
   * registry first, as Live Operations stops one — stopped by its controller
   * alone, it settled with no error and the registry recorded the walk as
   * completed.
   */
  private stopDiscovery(discovery: LiveDiscovery): void {
    this.deps.infraServices?.backgroundRegistry?.abort(discovery.operationId);
    discovery.controller.abort();
  }

  /**
   * Answer the page of a discovery that was stopped, under its request, so it
   * leaves the waiting state: unanswered, a page whose discovery another
   * panel's had stopped, or that Live Operations had cancelled, waited on it
   * for good. Every panel hears it, and only the page that sent the request
   * takes it. A walk with no stop of its own was cancelled from Live
   * Operations, through the registry.
   */
  private answerStoppedDiscovery(msg: InboundRequest, discovery: LiveDiscovery): void {
    const { code, message } = DISCOVERY_STOPPED_ANSWERS[discovery.stop ?? 'stopped'];
    sendHandlerError(this.deps, 'forge:discover', 'forge:discover:error', msg, new Error(message), {
      code,
      retryable: true,
    });
  }

  /**
   * Run a clone: the one the page sends, or, `resume` given, the run a part
   * of it stopped part way, taken up where it stopped (see `handleResumeRun`).
   */
  private async handleExecute(msg: InboundRequest, resume?: ForgeResumeOf): Promise<void> {
    if (!this.orchestrator) {
      sendHandlerError(
        this.deps,
        'forge:execute',
        'forge:execute:error',
        msg,
        new Error('Forge module is not initialized'),
        { code: 'NOT_INITIALIZED' },
      );
      return;
    }

    const parsed = resume
      ? resume.startedWith
      : parsePayload(executePayloadSchema, msg, 'forge:execute:error', this.deps);
    if (!parsed) return;
    const { graph: asked, anonymizationRules, files, reviewSkipped, muteAutomation } = parsed;
    // Of a run that takes another up, its personal fields are read again below.
    let graph = asked;
    let copiedBefore: Pick<ForgeExecutionResult, 'copiedAsReadBefore'> = {};
    // Said with the end of a run its journal set up: resumed from the history,
    // its Retry went with the page's defaults, no file, no mute, other methods.
    const choices = { anonymizationRules, files, muteAutomation } satisfies ForgeResumedChoices;
    // A clone from the records a query chooses takes the most roots the page
    // named, or the setting's, filled in before anything reads the config:
    // its simulation and its run are fingerprinted alike, and its journal
    // keeps the number a resume takes it up with.
    const config = this.withMaxRoots(parsed.config);
    // What the history keeps of how it ran, for its failures to be run again from there.
    const ranWith = forgeRanWith(config, {
      choices,
      ...organizationIdsNowOf(this.deps, config),
    });
    // A run taken up where it stopped names the part it resumes, as a retry
    // names the run it retries: the history walks back through both.
    const retryOf = resume ? resume.forgeId : parsed.retryOf;
    // A retry and a resume are the run they take up: they take no checkpoint
    // of their own — taken now, it would hold what the run already wrote, and
    // a rewind to it would keep that — and name the one the run took first.
    const lineCheckpoint =
      retryOf !== undefined ? checkpointOfTheLine(retryOf, this.loadHistory()) : undefined;
    const checkpointFirst = retryOf === undefined ? parsed.checkpointFirst : undefined;
    if (retryOf !== undefined && parsed.checkpointFirst !== undefined) {
      logger.info(
        'Forge run: no checkpoint taken for a retry or a resume, which takes up a run that wrote',
        { checkpoint: lineCheckpoint?.checkpointId ?? 'none' },
      );
    }
    // A simulation reads what the run reads and writes nothing: no question of
    // the run's gate is put for it, nor of Production Guard, and it is neither
    // a write in the audit trail nor a run of the history. A production target
    // is refused all the same, below.
    const dryRun = config.dryRun === true;
    // What each entry this run records says of how it was set up and let
    // through, beside what it wrote: filled in as the run meets its gate.
    const caseKey = forgeCaseKey(graph, config);
    /** The case whose last simulation the run's gate measures it against. */
    const volumeCase = forgeVolumeCaseKey(config);
    const audit = new ForgeRunAudit(config, {
      reviewSkipped: reviewSkipped === true,
      ...this.trials.before(caseKey),
    });
    /** Whether the run clones the whole org (the ALL depth): see `ForgeConfig.inputMode`. */
    const wholeOrg = config.inputMode === 'org';
    /** Whether it copies a sample of the org rather than every record: see `ForgeConfig.sample`. */
    const sampled = wholeOrg && config.sample !== undefined;
    /** Refused before the guard is asked, and recorded as the path's own stop, unless a simulation. */
    const refuseBeforeTheGuard = (code: string, message: string): void => {
      if (!dryRun) {
        recordWriteRun(this.deps, {
          action: 'forge_execute',
          module: 'forge',
          operationId: msg.id,
          orgId: config.targetOrgId,
          outcome: 'stopped',
          code,
          context: audit.context(),
        });
      }
      sendHandlerError(this.deps, 'forge:execute', 'forge:execute:error', msg, new Error(message), {
        code,
      });
    };
    // The graph the history keeps of a clone of the whole org, without its
    // relations, which the page holds once that entry is opened and a Retry
    // sends back: run, its parents went unordered and its lookups unmapped.
    // Refused before anything is read; the org is discovered again.
    if (graph.withoutEdges === true) {
      refuseBeforeTheGuard(GRAPH_WITHOUT_EDGES, GRAPH_WITHOUT_EDGES_MESSAGE);
      return;
    }
    // A clone of the whole org is run from Review, which lists what it leaves
    // out and the personal fields it copies as they are: a copy of a whole
    // org, often a production's, is not started without them seen.
    if (wholeOrg && reviewSkipped === true) {
      refuseBeforeTheGuard(WHOLE_ORG_DIRECT, WHOLE_ORG_DIRECT_MESSAGE);
      return;
    }
    // Every object unticked on Review: run, it ended `success` with nothing
    // written, and its dry run said how long it would take.
    const nothing = wholeOrg ? nothingToClone(graph) : undefined;
    if (nothing) {
      refuseBeforeTheGuard(nothing.code, nothing.message);
      return;
    }

    // A run that anonymizes its records copies no file the user has not
    // accepted as it is: a file's content cannot be anonymized. Refused before
    // the guard is asked, and recorded as the path's own stop.
    const filesRefused = files ? fileCopyRefusal(config.anonymizePII, files.acceptedAsIs) : null;
    if (filesRefused) {
      recordWriteRun(this.deps, {
        action: 'forge_execute',
        module: 'forge',
        operationId: msg.id,
        orgId: config.targetOrgId,
        outcome: 'stopped',
        code: FILES_NOT_ACCEPTED,
        context: audit.context(),
      });
      sendHandlerError(
        this.deps,
        'forge:execute',
        'forge:execute:error',
        msg,
        new Error(filesRefused),
        { code: FILES_NOT_ACCEPTED },
      );
      return;
    }

    // A retry runs the clone again against what the run it retries wrote,
    // which only that run's entry in the history holds: without it, every row
    // that run wrote would be written a second time. Refused before the guard
    // is asked, as a file copy not accepted is.
    let writtenBefore: Record<string, string> | undefined;
    /** What it left beside them: the records it only linked to, and the lookups it may have left empty. */
    let retried =
      resume &&
      (await leftBeforeTheRetry(resume.forgeId, this.loadHistory(), (run) => this.withIdsOf(run)));
    /** Of a retry, the journal of the run it retries, which keeps the plan of its sample. */
    let retriedJournal: { journalId?: string } | undefined;
    /** Of a retry, the rows the target may hold of the calls the runs before it never had an answer of. */
    let perhapsWritten: RunToRetry['perhapsWritten'];
    /** Of a retry of a clone from records, the roots the run it retries wrote under. */
    let retriedRoots: StoredRoots | undefined;
    // What a resumed part goes on from is in the journal it goes on in.
    if (retryOf !== undefined && !resume) {
      const base = await runToRetry(retryOf, config.targetOrgId, {
        history: this.loadHistory(),
        journal: this.runJournal,
        withIdsOf: (run) => this.withIdsOf(run),
        lookForLostCalls: (run) => this.lostCallsLookedFor(run),
        replacedSince: (run) => orgReplacedSince(this.deps, run),
        rewoundIn: this.rewoundIn,
      });
      if ('refused' in base) {
        const { refused, code, ...waitsFor } = base;
        recordWriteRun(this.deps, {
          action: 'forge_execute',
          module: 'forge',
          operationId: msg.id,
          orgId: config.targetOrgId,
          outcome: 'stopped',
          code,
          context: audit.context(),
        });
        sendHandlerError(
          this.deps,
          'forge:execute',
          'forge:execute:error',
          msg,
          new Error(refused),
          {
            code,
            ...(Object.keys(waitsFor).length > 0 ? { extraPayload: waitsFor } : {}),
          },
        );
        return;
      }
      writtenBefore = base.written;
      retried = base.left;
      retriedJournal = base.journalId !== undefined ? { journalId: base.journalId } : {};
      retriedRoots = base.roots;
      perhapsWritten = base.perhapsWritten;
    }

    // Production guard check on the target org — same policy as sync/seed
    // runs (guard instance from backgroundComposition via infraServices).
    // Covers every write path below: BatchWriter insert/upsert, orphan-parent
    // expansion inserts and the pass-2 cycle-FK updates all flow through
    // orchestrator.execute, which runs only after this gate. Without the
    // guard there is no gate, and nothing is written.
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) {
      // Refused as the guard refuses, and recorded as the guard's refusals
      // are: the trail kept no trace of a run no guard could judge.
      recordWriteRun(this.deps, {
        action: 'forge_execute',
        module: 'forge',
        operationId: msg.id,
        orgId: config.targetOrgId,
        outcome: 'stopped',
        code: PRODUCTION_GUARD_MISSING.code,
        context: audit.context(),
      });
      sendHandlerError(
        this.deps,
        'forge:execute',
        'forge:execute:error',
        msg,
        new Error(PRODUCTION_GUARD_MISSING.message),
        { code: PRODUCTION_GUARD_MISSING.code },
      );
      return;
    }
    const targetOrg = this.deps.orgManager.getOrg(config.targetOrgId);
    const orgTier = guardTierOf(targetOrg);
    /** The target as the user knows it: its alias, or its id when the registry has none. */
    const targetName = orgDisplayName(targetOrg, config.targetOrgId);
    // A clone writes to sandboxes, scratch orgs and Developer Edition orgs
    // only, as the command-line clone does: the panel wrote to production
    // behind a modal that `sandforge.safety.requireProdConfirmation` turned
    // off. An org of a type or an edition the registry does not know counts
    // as production, as it does to Production Guard. Refused before anything
    // is read.
    if (orgTier === 'production') {
      this.refuseAtGate(
        msg,
        config.targetOrgId,
        new ForgeRunGateError(
          'PRODUCTION_TARGET',
          `${targetName} is a production org, or an org SandForge cannot tell is a sandbox, a ` +
            'scratch org or a Developer Edition org: Forge writes to those only. Nothing was ' +
            'read or written.',
        ),
        undefined,
        audit.context(),
      );
      return;
    }
    // An owner mapping to a user the target holds inactive, or holds no user
    // of, is refused here, before the guard's question and the read of the
    // target's automation. Refused only once the executor had the run, the
    // user had answered the run's questions, and was then told nothing had
    // been read. A simulation is refused as the run it rehearses, and
    // recorded as none.
    const ownersRefused = await this.ownerMapRefusal(config);
    if (ownersRefused) {
      if (!dryRun) {
        recordWriteRun(this.deps, {
          action: 'forge_execute',
          module: 'forge',
          operationId: msg.id,
          orgId: config.targetOrgId,
          outcome: 'stopped',
          code: ownersRefused.code,
          context: audit.context(),
        });
      }
      sendHandlerError(this.deps, 'forge:execute', 'forge:execute:error', msg, ownersRefused, {
        code: ownersRefused.code,
        retryable: true,
      });
      return;
    }
    const guardRequest = {
      orgId: config.targetOrgId,
      orgTier,
      operation: 'insert' as const,
      ...guardedWrites(graph, config),
      module: 'forge',
    };
    // Made before the guard is asked, and kept under the run's request, where
    // a forge:abort naming it reaches it while the guard waits on a person —
    // and reaches no other run, one of another panel writing meanwhile.
    const runController = new AbortController();
    const guardAnswered = this.stops.awaitGuard(msg.id, runController);
    // A simulation asks no one: the guard's verdict alone, which still
    // refuses what it refuses.
    const { check, decision } = dryRun
      ? verdictWithoutConfirmation(guard, guardRequest)
      : await consultProductionGuard(guard, guardRequest).finally(guardAnswered);
    if (dryRun) guardAnswered();
    /**
     * What the guard decided, recorded with the run it let through: made
     * `confirmed` by a person's answer to a question of the run's gate.
     */
    let guardDecision: GuardDecision = decision;
    // Said of a count taken before the run, which the gate counts again once
    // it holds the rows: kept in the log, where it was dropped.
    if (check.warnings.length > 0) {
      logger.warn('Forge run: Production Guard warnings', { warnings: check.warnings });
    }
    if (decision === 'refused' || decision === 'declined') {
      // No run started, so no operation id was minted: the request's stands in.
      recordWriteRun(this.deps, {
        action: 'forge_execute',
        module: 'forge',
        operationId: msg.id,
        orgId: config.targetOrgId,
        outcome: 'stopped',
        guard: decision,
        context: audit.context(),
      });
    }
    if (decision === 'refused') {
      // Single error channel (see handleDiscover): forge:execute:error
      // only — no duplicate operation:failed / parasitic error resolution.
      sendHandlerError(
        this.deps,
        'forge:execute',
        'forge:execute:error',
        msg,
        new Error(
          `Operation blocked by Production Guard: ${check.blockedReason ?? check.impactSummary}`,
        ),
        { code: 'GUARD_BLOCKED' },
      );
      return;
    }
    // Production Guard's question, which every write to a production org is
    // asked and no setting turns off: the user's explicit consent.
    if (decision === 'declined') {
      sendHandlerError(
        this.deps,
        'forge:execute',
        'forge:execute:error',
        msg,
        new Error('Operation cancelled by user (confirmation declined).'),
        { code: 'GUARD_DECLINED', retryable: true },
      );
      return;
    }
    // Aborted while the guard waited on a person: the run never starts, and
    // the page, stopping, is told it wrote nothing — under the code the trail
    // records, which the page says in the user's language. Told
    // EXECUTE_ERROR, it showed the English message of a run that failed.
    if (runController.signal.aborted) {
      recordWriteRun(this.deps, {
        action: 'forge_execute',
        module: 'forge',
        operationId: msg.id,
        orgId: config.targetOrgId,
        outcome: 'stopped',
        guard: decision,
        code: ABORTED_BEFORE_START,
        context: audit.context(),
      });
      sendHandlerError(
        this.deps,
        'forge:execute',
        'forge:execute:error',
        msg,
        new Error(ABORTED_BEFORE_START_MESSAGE),
        { code: ABORTED_BEFORE_START, retryable: true },
      );
      return;
    }

    // The same run sent twice has the same key; another choice, another key.
    const forgeOpId = forgeRunKey(
      graph,
      { config, anonymizationRules, files, muteAutomation },
      retryOf !== undefined ? { how: resume ? 'resume' : 'retry', forgeId: retryOf } : undefined,
    );

    // Refuse the payload only while an identical run is still in flight, or
    // during a short cooldown after one that actually wrote records. Anything
    // else — a failed run, a run that created nothing — is retryable at once.
    const tracked = this.dmlTracker.isDuplicate(forgeOpId)
      ? this.dmlTracker.get(forgeOpId)
      : undefined;
    const lastWrite = this.lastWriteAt.get(forgeOpId);
    const inCooldown =
      lastWrite !== undefined && Date.now() - lastWrite < ForgeHandler.DUPLICATE_COOLDOWN_MS;
    if (tracked?.status === 'pending' || inCooldown) {
      logger.warn('Duplicate forge execution detected', { operationId: forgeOpId });
      sendHandlerError(
        this.deps,
        'forge:execute',
        'forge:execute:error',
        msg,
        new Error(FORGE_SENT_TWICE_MESSAGE),
        { code: 'DUPLICATE' },
      );
      return;
    }
    // One run at a time: the executor holds one run's pause and abort, and a
    // run started while another was still stopping cleared the abort the
    // other was stopping on. The page offers its way out of an abort that
    // goes unanswered, and a run started from there met the other still
    // under way.
    if (this.executeOperationId !== null) {
      recordWriteRun(this.deps, {
        action: 'forge_execute',
        module: 'forge',
        operationId: msg.id,
        orgId: config.targetOrgId,
        outcome: 'stopped',
        guard: decision,
        code: FORGE_RUNNING,
        context: audit.context(),
      });
      sendHandlerError(
        this.deps,
        'forge:execute',
        'forge:execute:error',
        msg,
        new Error(
          'Another Forge run is still under way in this window: start this one once it has ended. A run asked to stop ends once the step under way is done.',
        ),
        { code: FORGE_RUNNING, retryable: true },
      );
      return;
    }

    const totalRecords = graph.totalRecords ?? 0;
    if (tracked) {
      // A previous attempt with this exact payload reached a terminal state.
      // `register()` throws on an id it already knows and the tracker exposes
      // no release call, so re-arm the entry in place — including its
      // registration stamp, which anchors the TTL to this attempt.
      tracked.status = 'pending';
      tracked.recordCount = totalRecords;
      tracked.registeredAt = new Date().toISOString();
    } else {
      this.dmlTracker.register(forgeOpId, 'forge', 'upsert', totalRecords);
    }

    this.abortController = runController;
    const operationId = `forge-execute-${this.deps.nextId()}`;
    const operationLabel = dryRun ? 'Simulating forge operation' : 'Executing forge operation';
    sendOperationStarted(this.deps, operationId, 'forge', operationLabel);
    const releaseRun = this.trackRun(operationId, operationLabel, runController, true);
    // Listed in Live Operations while it runs, where Cancel reaches it
    // through the registry, as a Sync or a Seed run is.
    this.liveTracker?.register(operationId, 'forge', operationLabel, 0, { pausable: true });
    // Paused from here on, it is held before its first write: what an earlier run was left on goes.
    this.orchestrator?.resume();
    this.executeOperationId = operationId;
    this.writingTo = dryRun ? null : config.targetOrgId;
    this.stops.beginRun(msg.id, runController);
    /** When the executor was handed the run: a run it stopped is recorded from then. */
    let startedAt = Date.now();
    /** The journal of what the run writes, reads and owes, while it runs; see `ForgeRunJournal`. */
    let journalId: string | undefined;
    /** The store the run writes its journal through; see `ForgeRunStore`. */
    let store: ForgeRunStore | undefined;
    /** The user the run writes as, read from the target before its journal begins; see `runUserOf`. */
    let runUserId: string | undefined;
    /** Of a resume or a retry, the rows of the calls never answered that the target may hold. */
    let mayBeInTarget: ReturnType<typeof uncertainWithRuns> | undefined = perhapsWritten?.rows;
    /** Of those, the rows of the Bulk API jobs the org has not ended, with each job: see `jobsUnderwayOf`. */
    let jobsUnderway = perhapsWritten?.jobsUnderway;
    /** Where the key of the journal's prints is to be put back, when it is not there. */
    let keyMissing = perhapsWritten?.keyMissing;
    /** Of a resume, what looking for the calls it had under way found, for its results. */
    let callsFound: RunNotice[] = [];
    /**
     * Let the journal's file go, once. Closed as the executor settles and
     * again as the run ends, a file on disk refused the second close (EBADF)
     * when the run had thrown — stopped or failed — and the end of the run
     * stopped there: the journal never told how the run ended, and the window
     * kept the run as under way, refusing the next one.
     */
    let storeClosed = false;
    const closeStore = (): void => {
      if (storeClosed || !store) return;
      storeClosed = true;
      store.close();
    };
    /**
     * What becomes of the journal once the run is over: dropped, the history
     * holding what the run created — or kept, with how the part ended, for the
     * run to be taken up where it stopped.
     */
    let journalAfter:
      | { keep: false }
      | { keep: true; status: ForgeRunPartEndStatus; forgeId: string } = {
      keep: false,
    };
    /**
     * End the run's journal as `journalAfter` says, once: before the run's
     * answer is posted, its history entry kept. Ended after it, a window
     * closed as the results came left the journal's last part open, and the
     * next window listed the run a second time, interrupted, for records the
     * entry it had answered with already held.
     */
    let journalEnded = false;
    /** The lock of the run's journal, held until its part has ended; none without a reader of them. */
    let journalLock: { release(): void } | undefined;
    const endJournal = async (): Promise<void> => {
      if (!journalId || journalEnded) return;
      journalEnded = true;
      const id = journalId;
      const after = journalAfter;
      closeStore();
      await (
        after.keep
          ? this.runJournal?.stop(id, after.status, after.forgeId)
          : this.runJournal?.end(id)
      )?.catch((err: unknown) => {
        logger.warn(
          `Forge run journal not ${after.keep ? 'kept' : 'dropped'}: ${extractErrorMessage(err)}`,
        );
      });
      this.journalsRunning.delete(id);
      journalLock?.release();
      journalLock = undefined;
    };
    /**
     * The requests sent for the run besides the executor's, both orgs' record
     * types and the reads of the target's limits among them, and of them those
     * its target was sent (`target`).
     */
    const lookup: RunLookups = { requests: 0, target: 0 };
    /** What the executor's deps had sent when it was handed the run; unknown before, or uncounted. */
    let requestsAtStart: number | undefined;
    /** Of it, what they had sent the target; unknown when they count no org apart. */
    let targetRequestsAtStart: number | undefined;
    /**
     * The calls the run has made so far, counted as its result counts them
     * once it ends: the record types read for it, and what the executor's deps
     * have sent since it had the run. The executor reads the same count as it
     * starts, and nothing between the two sends a request through its deps.
     * Undefined when the deps count none: the result says none either.
     */
    const callsSoFar = (): number | undefined => {
      const now = this.requestsSent?.();
      return now === undefined || requestsAtStart === undefined
        ? undefined
        : lookup.requests + now - requestsAtStart;
    };
    /** What the run failed on, so the registry lists it as failed. */
    let runError: unknown;

    /** Whether the cancel came before the executor started, so nothing was written. */
    let stoppedBeforeStart = false;
    /** The emails the target's flows send per record inserted, read before the run. */
    let emailsPerInsert: ForgeEmailsPerInsert[] = [];
    /** What the target runs, read before the run, or why it could not be: the gate says what of it sends unread. */
    let targetAutomation: TargetAutomationRead | undefined;
    /** What that read sent the target, Review's own when the run took it (`automationReadRequests`). */
    let automationSent = 0;
    /**
     * What was sent the target to prepare the run by the time its write gate
     * prices it, which the price counts with its writes, as the command line
     * counts all it sent the target before its gate: the discovery of its
     * graph, the read of its automation, its record types and its limits read
     * for the run, and what the executor has sent it since it had the run —
     * its describes and the records it looked for there among them. Who the
     * run writes as is counted with them, of a simulation too, which does not
     * read it and says what its run takes. The read
     * of whether it delivers its emails is priced on its own. Priced without
     * what the run itself sent, the gate let a run through on less than it
     * took of the day.
     */
    const sentTheTargetBefore = (): number => {
      const now = this.requestsSentTo?.(config.targetOrgId);
      const executor =
        now === undefined || targetRequestsAtStart === undefined ? 0 : now - targetRequestsAtStart;
      return (
        IDENTITY_REQUESTS +
        automationSent +
        (this.discoverySent.get(discoveryKey(config, graph))?.target ?? 0) +
        (lookup.target ?? 0) +
        executor
      );
    };
    /** Of a simulation, what it would write, kept for the run of its case that follows once it ends. */
    let simulatedPlan: WritePlan | undefined;
    /** The mute the run asked for, held while it writes; undefined when it asked none, or nothing can be muted. */
    let mute: Awaited<ReturnType<typeof muteForRun>>['prepared'];
    /** What the run says of its mute: planned before it writes, as it ended after. */
    let mutedAutomation: MutedAutomation | undefined;
    /** How many lost Bulk API jobs were noted when the executor had the run: those noted after are its own. */
    let lostJobsAtStart: number | undefined;
    /** The Bulk API jobs of the run still running when its mute was given back (`bulkJobsPastMute`). */
    let jobsPastMute: ForgeBulkJobPastMute[] = [];
    /** The wait for those jobs, once: before the lease goes back, whoever gives it back first. */
    let lostJobsWaited: Promise<void> | undefined;
    const waitForLostJobs = (): Promise<void> => {
      lostJobsWaited ??= this.jobsStillRunning(config.targetOrgId, lostJobsAtStart, lookup).then(
        (running) => {
          jobsPastMute = running;
        },
      );
      return lostJobsWaited;
    };
    /** Of a clone of the whole org's dry run, what it says, stopped at its gate. */
    let wholeOrgDryRun: WholeOrgDryRun | undefined;
    /**
     * What still runs of the target's automation as the run writes, once the
     * mute's plan holds (`stillRunningOf`): the objects its flows create join
     * those the checkpoint taken first holds. Nothing, when it could not be read.
     */
    let running: Pick<StillRunning<unknown>, 'firing'> = { firing: [] };
    /** The mute a simulation planned, nothing assigned: what its gate prices the lease of. */
    let simulatedMute: RunMute['plan'];
    /**
     * The run's mute as planned, from the graph before a row is read, then
     * again at the write gate for the writes the rows make: what the lease
     * assigns and the gate prices. Undefined when the run does not mute, or
     * its plan could not be made.
     */
    let runMute: RunMute | undefined;
    /** What the target runs on the objects of the graph, as read before the run; undefined when not read. */
    let automationRead: ForgeTargetAutomation | undefined;
    /** The checkpoint the run took before its first write, once taken. */
    let checkpointTaken: RunCheckpointTaken | undefined;
    /** Of a simulation asked for one, what the checkpoint would hold and cost. */
    let checkpointEstimate: RunCheckpointEstimate | undefined;
    /** What the last clone of the same records left in the target, once the gate looked. */
    let earlierCopies: EarlierCopies | undefined;
    /** The emails of what still runs, as the run's automation question judged them; absent on a simulation. */
    let emails: RunEmails | undefined;
    /** Whether a person answered that question, with the emails in it, by going on. */
    let emailsAccepted = false;
    /**
     * That question, put once the write gate has the rows: when it waits for
     * them (`questionWaitsForTheRows`), or on what they write past the graph.
     */
    let askAtTheRows:
      | ((rows: 'read' | 'counted', past: PastTheGraph | undefined) => Promise<void>)
      | undefined;
    /** What the read of whether the target delivers its emails sent, once it was made. */
    let deliverabilitySent: number | undefined;
    /** Of a sample, what the run is handed to draw its plan or take one up, and why it drew its own. */
    let sample: SampleOfTheRun | undefined;
    /**
     * Of a clone of every record of the whole org refused for its data
     * storage, what a sample of it may take of the same storage: offered
     * with the refusal.
     */
    let sampleOffer: WholeOrgSampleBudget | undefined;

    // Throttle execute progress events to ~10/s. With Bulk API 2.0 batches
    // of 200 records, a 50K-record clone fires ~250 events; spamming each
    // through postMessage adds tens of MB of redundant traffic.
    const throttledExecProgress = throttle((event: Record<string, unknown>) => {
      const progressMsg = buildResponse(this.deps, msg, 'forge:progress', event);
      this.deps.broker.postToWebview(progressMsg);
    }, 100);
    // Where the drawing of a sample's plan stands, before its gate: the plan
    // reads the source for minutes, and no object is written meanwhile.
    // Throttled as the run's progress is, and flushed before its gate and its
    // answer, after which the page takes no more of it.
    const throttledSampling = throttle((progress: ForgeSamplingProgress) => {
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:sampling:progress', { ...progress }),
      );
    }, 100);
    const reportToLiveOperations = this.liveProgressOf(operationId, graph);
    const withCountsSoFar = countsSoFar();
    const unsubProgress = this.orchestrator.on('forge:progress', (reported) => {
      const counted = withCountsSoFar(reported);
      // The calls made so far ride every event: the execution screen showed
      // discovery's estimate for the whole run, and the calls the run counted
      // came with its results alone.
      const apiCalls = callsSoFar();
      const event = apiCalls === undefined ? counted : { ...counted, apiCalls };
      reportToLiveOperations(event);
      /*
       * Always pass through terminal states so the UI can finalize — and
       * 'skipped' is terminal.
       *
       * The throttle coalesces and keeps only the last arguments, and the
       * executor emits 'skipped' with no await between two nodes: back-to-back
       * skips lost all but the last. Those nodes stayed "queued" for the whole
       * run, progress stuck at done/total, and the webview's "every node has
       * settled" test never fired — mission control span forever on a run that
       * had finished.
       *
       * So is 'stopped', the last word of a node a cancel stopped: the run
       * throws right after it, and an event the throttle holds goes out with
       * the flush that follows the run's error — after the error, once the
       * page takes no more events of the run, which leaves the node running.
       */
      const status = (event as { status?: string }).status;
      if (status === 'done' || status === 'error' || status === 'skipped' || status === 'stopped') {
        throttledExecProgress.flush();
        const progressMsg = buildResponse(
          this.deps,
          msg,
          'forge:progress',
          event as unknown as Record<string, unknown>,
        );
        this.deps.broker.postToWebview(progressMsg);
        return;
      }
      throttledExecProgress(event as unknown as Record<string, unknown>);
    });

    try {
      // Which orgs, by the aliases the user knows them by: the line said only
      // that a run started, and a log read afterwards could not say where.
      logger.info('Forge execute started', {
        source: orgDisplayName(this.deps.orgManager.getOrg(config.sourceOrgId), 'unknown org'),
        target: orgDisplayName(this.deps.orgManager.getOrg(config.targetOrgId), 'unknown org'),
      });
      const line = takingUp.runsTakenUp(retryOf, this.loadHistory());
      const reads = this.orchestrator;
      const { signal } = runController;
      const takenUp = await takingUp.anonymizationTakenUp(asked, config, line, reads, signal);
      graph = takenUp.graph;
      lookup.requests += takenUp.requests;
      if (takenUp.copied) copiedBefore = { copiedAsReadBefore: takenUp.copied };
      const met = new ObjectsMetByARun(async (objects) => {
        const read = await reads.readClassification(config.sourceOrgId, objects, signal);
        lookup.requests += read?.requests ?? 0;
        return read;
      }, config.anonymizationMode);
      // What the target runs as the run inserts its records, put to the user
      // before anything is read: Review's read of this graph while it stands,
      // a read of the run's own otherwise. Run into a sandbox, a clone fired
      // the target's flows on every record it created, emails and text
      // messages among them, and the preview that said so stopped nothing.
      // What fires as it updates them is put with it: in a client's sandbox,
      // a flow on orders sent each to an external system as the clone gave
      // it back its status.
      // The most rows of one object the run reads: asked about past it, and
      // read to it.
      const readCeiling = this.maxRecordsPerObject();
      const leftOut = new Set(graph.nodes.filter(leftOutByTheUser).map((n) => n.objectApiName));
      const updated = objectsUpdatedAfterInsert(graph, { leftOut, retry: retryOf !== undefined });
      const updatedNames = new Set(updated.map((object) => object.objectApiName));
      /** The writes the run makes of each object: every insert, and the updates of its second pass. */
      const writes: RunWrites = (objectApiName, write) =>
        write === 'insert' || (write === 'update' && updatedNames.has(objectApiName));
      /** Those the rows make, once the write gate has them (`writesOfTheRows`): the graph's until then. */
      let rowWrites: RunWrites = writes;
      /**
       * The run's mute, planned from what was read: refused, it ends a run,
       * and leaves a simulation what the read says runs.
       */
      const plannedMute = (
        read: ForgeTargetAutomation | { unread: string },
        made: RunWrites,
      ): Promise<RunMute | undefined> =>
        muteForRun(() => this.muteOrg(config.targetOrgId), read, {
          ...this.muteLeases,
          writes: made,
        }).catch((err: unknown) => {
          if (!dryRun) throw err;
          logger.warn(
            `Forge simulation: the mute could not be planned (${extractErrorMessage(err)})`,
          );
          return undefined;
        });
      // The org is read on every run, never kept: an admin can change it at any time.
      const judgedEmails = emailsJudgeOf(
        {
          applyAssignmentRules: config.applyAssignmentRules === true,
          readDeliverability: () =>
            this.readDeliverability(config.targetOrgId, runController.signal),
          accepted: false,
          target: targetName,
          run: 'clone',
          keepsAddresses: config.keepContactPoints === true,
        },
        // Priced on its own at the gate (`deliverability`), not among what
        // was sent the target before it.
        (requests) => {
          lookup.requests += requests;
          deliverabilitySent = requests || undefined;
        },
      );
      if (!dryRun) {
        const read = await this.automationBeforeTheRun(config.targetOrgId, graph);
        automationSent = automationReadRequests('automation' in read ? read.automation : read);
        // Asked to mute, the run plans it from what it read, and its gate asks
        // only for what still runs: the bypasses it is to hold count as held.
        // Refused on a production org or for a user who cannot assign, it
        // writes nothing; nothing to mute, it goes on as without the option.
        let automation = read;
        let mutePlan: RunMute['plan'];
        if (muteAutomation === true) {
          runMute = await plannedMute('automation' in read ? read.automation : read, writes);
          mute = runMute?.prepared;
          mutedAutomation = runMute?.muted;
          mutePlan = runMute?.plan;
          if ('automation' in read && runMute?.automation) {
            automation = { ...read, automation: runMute.automation };
          }
        }
        // What still runs once the plan holds, from the read itself and the
        // plan, by the one function every computation before the lease takes
        // it from: the creations of what the mute keeps quiet are not held.
        // A sample keeps room under each record it draws for what still runs
        // creates under it, and the gate of every run counts it with its
        // records against the target's storage: read from the same plan.
        if ('automation' in read) {
          automationRead = read.automation;
          running = stillRunningOf(read.automation, mutePlan, writes);
        }
        targetAutomation = automation;
        if ('automation' in automation) emailsPerInsert = emailsPerInsertOf(automation.automation);
        if (runController.signal.aborted) {
          stoppedBeforeStart = true;
          throw new Error(ABORTED_BEFORE_START_MESSAGE);
        }
        audit.automationRead(automation, updated);
        // Judged at the question that follows, before the rows are read:
        // refused only then, a run read for ten minutes first.
        emails = await judgedEmails(
          'automation' in read ? read.automation : read,
          mutePlan,
          writes,
        );
        if (runController.signal.aborted) {
          stoppedBeforeStart = true;
          throw new Error(ABORTED_BEFORE_START_MESSAGE);
        }
        audit.emailsRead(emails.gate.audit);
        // Put before anything is read when all it names is sure to run, or
        // when nothing of it could be read; once the gate has the rows, on the
        // objects they are of, when some of it runs on objects that may hold
        // none. Asked for the graph, a clone of a lead without a contact
        // stopped at the flows of the contacts.
        const ask = async (rows?: 'read' | 'counted', past?: PastTheGraph): Promise<void> => {
          const asked: RunWrites = (name, write) =>
            (past === undefined || past.objects.includes(name)) && rowWrites(name, write);
          const muted = runMute?.automation;
          const read = targetAutomation ?? automation;
          const runs = 'automation' in read && muted ? { ...read, automation: muted } : read;
          const gate = rows
            ? emails?.atTheRows({
                writes: asked,
                ...(runMute?.plan ? { plan: runMute.plan } : {}),
              })
            : emails?.gate;
          const answer = await this.confirmAutomation(
            guard,
            { orgId: config.targetOrgId, org: targetName, orgTier, username: targetOrg?.username },
            runs,
            {
              updated,
              writes: rowWrites,
              ...(past ? { asked } : {}),
              ...(rows ? { rows } : {}),
              audit,
            },
            reviewSkipped === true,
            gate?.confirmation,
          );
          if (answer === 'confirmed') {
            audit.confirm('automation');
            // The question held the emails: going on is the accord to send
            // them, which nothing else gives.
            if (gate?.verdict === 'asks') {
              emailsAccepted = true;
              audit.confirm('emails');
            }
          }
          guardDecision = strongerDecision(guardDecision, answer);
        };
        const goesOn = resume !== undefined || retryOf !== undefined;
        const surely = surelyWrittenOf(graph, config, { goesOn });
        const skipped = reviewSkipped === true;
        const waits = questionWaitsForTheRows(automation, writes, emails, surely, skipped);
        // Asked before the rows were read, only what they write past the graph is left to ask about.
        askAtTheRows = async (rows, past) => {
          if (waits) await ask(rows);
          else if (past) await ask(rows, past);
        };
        if (!waits) await ask();
        // The tables the run reads with no cap past the most rows of one
        // object it reads, put to the user before the first is read: a run of
        // whole tables reads them to that number, and a run from a record
        // holds each object whole until it writes it.
        // A clone of the whole org reads every row of what it streams, which
        // is the point of it, and refuses at its write gate what it would
        // read whole past that number (`READ_BOUND_EXCEEDED`): nothing to ask.
        const aboveCeiling = wholeOrg
          ? []
          : objectsAboveReadCeiling(graph, config.maxRecordsPerObject, readCeiling);
        if (aboveCeiling.length > 0) {
          if (runController.signal.aborted) {
            stoppedBeforeStart = true;
            throw new Error(ABORTED_BEFORE_START_MESSAGE);
          }
          const readAnswer = await this.confirmReadCeiling(
            guard,
            {
              org: targetName,
              orgTier,
              source: orgDisplayName(
                this.deps.orgManager.getOrg(config.sourceOrgId),
                config.sourceOrgId,
              ),
            },
            aboveCeiling,
            readCeiling,
          );
          if (readAnswer === 'confirmed') audit.confirm('volume');
          guardDecision = strongerDecision(guardDecision, readAnswer);
        }
      } else if (checkpointFirst !== undefined || wholeOrg || sampled) {
        // A simulation asked for the checkpoint first says what it would hold
        // and cost: what still runs is read for it, and the mute planned when
        // it is asked too — nothing assigned. A plan that cannot be made
        // leaves what the read says runs. The dry run of a clone of the whole
        // org reads it too: its gate counts what still runs creates under the
        // records against the data storage, as its run's does, and, asked to
        // mute, prices the lease its run would hold.
        const read = await this.automationBeforeTheRun(config.targetOrgId, graph);
        if ('automation' in read) {
          if (muteAutomation === true) runMute = await plannedMute(read.automation, writes);
          automationRead = read.automation;
          simulatedMute = runMute?.plan;
          running = stillRunningOf(read.automation, simulatedMute, writes);
        }
      }
      if (runController.signal.aborted) {
        stoppedBeforeStart = true;
        throw new Error(ABORTED_BEFORE_START_MESSAGE);
      }
      // The user the run writes as, kept in its journal's head and on its
      // result: what the sweep of its removal holds the records the target's
      // automation made to. A run kept nothing of it, and its sweep read it
      // back from the creator of its records, which a removal may have taken.
      // Read beside the record types, and bounded: a target that does not
      // answer leaves the run to go on as they do, not to wait twice.
      const runUserRead = dryRun ? undefined : this.runUserOf(config.targetOrgId);
      // RecordType Ids differ between orgs. Without this table every cloned
      // record kept the source org's RecordTypeId, which the target rejects.
      const recordTypeMappings = await this.loadRecordTypeMappings(
        config,
        runController.signal,
        lookup,
      );
      // An Abort that lands during that lookup reaches an executor that has not
      // started yet, and execute() clears its abort flag on entry — the run
      // would go ahead and write. Honour it here instead.
      if (runController.signal.aborted) {
        stoppedBeforeStart = true;
        throw new Error(ABORTED_BEFORE_START_MESSAGE);
      }
      runUserId = await runUserRead;
      startedAt = Date.now();
      requestsAtStart = this.requestsSent?.();
      targetRequestsAtStart = this.requestsSentTo?.(config.targetOrgId);
      lostJobsAtStart = this.lostBulkJobs?.count;
      // What a run writes is kept on disk as it goes, so a window closed under
      // the run leaves its records removable, and a run that stops can be
      // taken up where it stopped: a run of whole tables reads each object
      // after where it stood, a run from a record reads its scope again and
      // links to what it wrote. A run that ends records them in the history.
      // A run from a record kept none, and one that stopped could only be
      // retried from the ids its history entry held.
      const journal = !dryRun ? this.runJournal : undefined;
      /** Why the journal was not begun or taken up, when it was not: as the disk or the target said it. */
      let journalFailed: { err: unknown } | undefined;
      if (journal) {
        const id = resume?.journalId ?? `forge-run-${startedAt}`;
        // The journal's lock, which a removal, a resume and a run of another
        // process read: held from before its first line to its part's end.
        // Held by a run of another process, this run is refused, nothing
        // written; one whose process is gone is no lock.
        // A lock that cannot be written — a folder the journal cannot be
        // begun in either — costs the run its lock, as it costs it its journal.
        let taken: ReturnType<ForgeJournalLocks['take']> | undefined;
        try {
          taken = this.journalLocks.take(journal.pathOf(id), {
            journalId: id,
            target: targetName,
            ...(resume ? { resumes: true } : {}),
          });
        } catch (err: unknown) {
          logger.warn(`Forge run journal: its lock not taken (${extractErrorMessage(err)})`);
        }
        if (taken && 'busy' in taken) {
          const { said, writing } = takenUpWhileHeld(taken.busy);
          throw new ForgeRunRefusal(RUN_WRITING, said, writing);
        }
        journalLock = taken;
        journalId = id;
        this.journalsRunning.add(id);
        // A part resuming the run goes on in its journal; a run begins its own,
        // with what it was started with, to be taken up where it stops. The
        // insert calls the run had under way when it stopped are looked for
        // in the target first, and what it holds of them kept as the run's
        // (`reconcileInFlight`): taken up from the journal alone, a run whose
        // window closed during a call wrote that call's rows twice.
        // Of a resume, what the target said apart from what the disk said:
        // one sentence named both, and neither's way past it.
        const unread = (err: unknown): ForgeRunRefusal =>
          new ForgeRunRefusal(
            RESUME_TARGET_UNREAD,
            `${targetName} could not be read for the insert calls the run had under way when it ` +
              `stopped (${extractErrorMessage(err)}): taken up without them, the run would write ` +
              `their records twice. Reconnect ${targetName} on Organizations if its session ` +
              'expired, then resume the run again. Nothing was written.',
          );
        const begun = resume
          ? journal.resuming(id).then(async () => {
              const conn = await this.connectTo(config.targetOrgId).catch((err: unknown) => {
                throw unread(err);
              });
              const said: { err?: unknown } = {};
              const resumed = this.loadHistory().find((e) => e.forgeId === resume.forgeId);
              const heard = heardInEntry(resumed);
              const target = inFlightTargetOf(conn, this.runsBeside(config.targetOrgId, resume));
              const reconciled = await callsWaitedFor(
                () => journal.reconcile(id, sayingWhatFailed(target, said), heard),
                { signal: runController.signal, deps: this.deps, msg },
              ).catch((err: unknown) => {
                throw said.err !== undefined ? unread(said.err) : err;
              });
              for (const line of inFlightLines(reconciled, targetName)) {
                logger.info(`Forge resume: ${line.trim()}`);
              }
              mayBeInTarget = uncertainWithRuns(reconciled);
              jobsUnderway = reconciled.underway;
              keyMissing = reconciled.keyMissing;
              callsFound = callsLookedForNotices(reconciled, targetName, 'resume');
              // The rows found are the part's that sent them: its entry
              // takes them in, and a removal of it takes them back. Those
              // the target does not hold are asked about no more.
              const settled = resumed && withoutRowsSettled(resumed, reconciled);
              if (settled && settled !== resumed) await this.keepEntry(settled);
              if (settled && tookSome(reconciled)) {
                await this.withRowsFoundAfterStop(settled, reconciled);
              }
            })
          : journal.begin(
              id,
              config.targetOrgId,
              new Date(startedAt),
              {
                ...this.resumeHeadOf(takenUp.setUpWith, config, anonymizationRules, readCeiling),
                // Kept for the run to be muted again when it is taken up.
                ...(muteAutomation === true ? { muteAutomation: true as const } : {}),
                // And to copy its files again: the history's Resume sends none.
                ...(files ? { files } : {}),
              },
              runUserId,
              retryOf,
            );
        const retriedRun = resume ? undefined : retryOf;
        store = await begun
          .then(() => {
            if (retriedRun) journal.drawAs({ forgeId: retriedRun, ...retriedJournal }, id);
            return journal.open(id);
          })
          .catch((err: unknown) => {
            // Said below: no run writes to an org without its journal.
            logger.warn(`Forge run journal not started: ${extractErrorMessage(err)}`);
            journalFailed = { err };
            return undefined;
          });
        store?.noteCalls(new CallsOut({ orgId: config.targetOrgId, runId: id, by: 'clone' }));
        // A run without its journal would create records no line names, were
        // its window to close: it stops before it writes, as Sync and Seed do.
        // One of the whole org is told why in words of its own, below.
        if (!store && (resume || !wholeOrg)) {
          const failed = journalFailed?.err;
          if (failed instanceof ForgeRunRefusal) throw failed;
          const { reason, lift } = journalFailureWords(failed);
          throw new ForgeRunRefusal(
            JOURNAL_UNAVAILABLE,
            `The journal of the run${resume ? ' to resume' : ''}, in ` +
              `${dirname(journal.pathOf(id))}, could not be opened (${reason}). ${lift}, then ` +
              `${resume ? 'resume' : 'run'} it again. Nothing was written.`,
          );
        }
      }
      // A clone of the whole org keeps on disk the ids it maps, the lookups
      // its second pass sets and where it would be taken up: run without its
      // journal, they would all be held in memory, which a whole org does not
      // fit in. It stops as every run without its journal does, before it reads
      // a row, and says that. Its dry run keeps none. The folder and what the
      // disk said are named: a disk full, a folder the user may not write in,
      // each lifted otherwise.
      if (wholeOrg && !dryRun && !store) {
        if (!journal || !journalId || journalFailed === undefined) {
          throw new ForgeRunRefusal('NOT_INITIALIZED', WHOLE_ORG_JOURNAL_MESSAGE);
        }
        const { reason, lift } = journalFailureWords(journalFailed.err);
        throw new ForgeRunRefusal(
          JOURNAL_UNAVAILABLE,
          'A clone of the whole org keeps its journal on disk, in ' +
            `${dirname(journal.pathOf(journalId))}, which could not be opened (${reason}). ` +
            `${lift}, then run it again. Nothing was written.`,
        );
      }
      // A sample's plan: the last simulation's of the same setup taken up, or
      // what the run draws its own with, kept beside its journal.
      if (sampled) {
        sample = await this.sampleOf({
          graph: asked,
          config,
          anonymizationRules,
          readCeiling,
          dryRun,
          ...(journalId !== undefined ? { journalId } : {}),
          resumes: resume !== undefined,
          ...(retriedJournal ? { retried: retriedJournal } : {}),
          volumeCase,
          target: targetName,
          lookup,
          room: () => automationRoomOf(running, writes).perRecord,
          // What its gate prices as sent before the run, which the cut leaves
          // room for beside the records it writes.
          sentBefore: sentTheTargetBefore,
          updatedAfterInsert: [...updatedNames],
          onProgress: throttledSampling,
        });
      }
      // The records a query chose: kept by a simulation, taken up by the run
      // of the same setup, read from its journal by a resume.
      const roots = await this.rootsOfTheRun({
        graph: asked,
        config,
        anonymizationRules,
        readCeiling,
        dryRun,
        resumes: resume !== undefined,
        ...(retriedRoots ? { retried: retriedRoots } : {}),
        lookup,
      });
      // A Cancel taken while the journal was opened reaches an executor that
      // has not started, which clears it on entry: the run wrote.
      if (runController.signal.aborted) {
        stoppedBeforeStart = true;
        throw new Error(ABORTED_BEFORE_START_MESSAGE);
      }
      // The lease is taken as late as it can be: once the write gate has let
      // the rows through, just before the first is written — the executor
      // hands every row to `beforeWrite` before it writes one, and a stop or
      // a refusal there writes nothing. Taken before the executor had the
      // run, it held the bypass through every read of the rows and the
      // gate's question, which waits on a person. It is given back once the
      // run ends, written, failed, stopped or thrown alike.
      let held: HeldMute | undefined;
      const carried = wholeOrg ? carriedOf(config) : undefined;
      const writeGate = this.writeGate({
        guard,
        targetOrgId: config.targetOrgId,
        operationId,
        journalId,
        org: targetName,
        source: orgDisplayName(this.deps.orgManager.getOrg(config.sourceOrgId), config.sourceOrgId),
        orgTier,
        lookup,
        // Read as the gate prices and asks: the rows may bring an object past
        // the graph, and what the target runs on it with them.
        emailsPerInsert: () => emailsPerInsert,
        automation: () => targetAutomation,
        deliverability: () => deliverabilitySent,
        // What was sent the target to prepare the run, read as the gate
        // prices it, as the command line prices what it sent before its
        // gate. Priced without it, a run of a graph whose discovery read the
        // target was let through on its writes alone.
        sentBefore: sentTheTargetBefore,
        // The lease its mute holds while it writes, from the plan the run took
        // it from, or the one a simulation planned.
        mute: muteLeaseRequests(mute?.plan ?? simulatedMute),
        // Once the gate has the rows, the writes they make, the mute planned
        // again for them, and what still runs as they go in: what the gate
        // counts, scopes the checkpoint from and prices the lease of, and
        // what the lease assigns. Planned from the graph, a clone of an
        // account into a client's sandbox assigned a set for a flow of an
        // object it wrote no record of, and its checkpoint held eleven
        // objects for three records.
        atTheRows: async (boundary, plan) => {
          const judged = await judgedAtTheRows(
            {
              graph,
              leftOut,
              ...(automationRead ? { known: automationRead } : {}),
              writes,
              updated,
              updatedNames,
              ...(runMute ? { mute: runMute } : {}),
              read: (names) => this.automationOn(config.targetOrgId, names),
              plan: plannedMute,
              // A simulation sends nothing, and judges no email.
              emails: async (...of) => (dryRun ? undefined : judgedEmails(...of)),
            },
            boundary,
            plan,
          );
          rowWrites = judged.writes;
          runMute = judged.mute;
          const { past } = judged;
          if (past) {
            automationSent += past.automation.requests - (automationRead?.requests ?? 0);
            automationRead = past.automation;
            const still = runMute?.automation ?? past.automation;
            targetAutomation = { automation: still, reused: false };
            emailsPerInsert = emailsPerInsertOf(still);
            emails = past.emails;
            audit.emailsRead(emails?.gate.audit);
          }
          if (runMute) {
            if (dryRun) {
              simulatedMute = runMute.plan;
            } else if (!held) {
              mute = runMute.prepared;
              mutedAutomation = runMute.muted;
            }
          }
          if (automationRead) running = stillRunningOf(automationRead, runMute?.plan, rowWrites);
          const rows = boundary.objects.some((o) => o.counted) ? 'counted' : 'read';
          await askAtTheRows?.(rows, past);
          return { running, mute: muteLeaseRequests(runMute?.plan, boundary.typesReadAgain) };
        },
        mayBeInTarget,
        takenUp: () => met.asking(takenUp.ask),
        ...(jobsUnderway && jobsUnderway.length > 0 ? { jobsUnderway } : {}),
        ...(keyMissing !== undefined ? { keyMissing } : {}),
        ...(dryRun ? {} : { simulated: this.simulations.of(volumeCase) }),
        // A run that takes another up was asked as that one began.
        ...(retryOf === undefined && !resume
          ? {
              again: async (boundary) => {
                const { targetOrgId } = config;
                earlierCopies = await earlierClonesOf(boundary, {
                  config,
                  graph,
                  history: this.loadHistory(),
                  plans: () => this.keptRemovalPlans(),
                  withIdsOf: (entry) => this.withIdsOf(entry),
                  recordsOf: (plan) => this.planRecordsOf(plan),
                  target: () =>
                    getJsforceConnection(targetOrgId, this.deps.orgRegistry, this.deps.orgManager),
                  onSent: (requests) => sentTheTarget(lookup, requests),
                });
                return earlierCopies;
              },
            }
          : {}),
        updatedAfterInsert: () => [...updatedNames],
        // What the target's automation that still runs creates under each
        // record, counted with the records against its data storage.
        automationRoom: () => automationRoomOf(running, rowWrites).perRecord,
        ...(wholeOrg
          ? {
              wholeOrg: {
                source: orgDisplayName(
                  this.deps.orgManager.getOrg(config.sourceOrgId),
                  config.sourceOrgId,
                ),
                sourceOrgId: config.sourceOrgId,
                graph,
                anonymizePII: config.anonymizePII,
                neutralizesContactPoints: config.keepContactPoints !== true,
                ...(carried ? { carried } : {}),
              },
            }
          : {}),
        ...(checkpointFirst !== undefined
          ? {
              checkpoint: {
                ask: {
                  module: 'forge' as const,
                  orgId: config.targetOrgId,
                  operationId,
                  running,
                  request: checkpointFirst,
                },
                own: { operationId },
                signal: runController.signal,
                onEstimate: (estimate) => {
                  checkpointEstimate = estimate;
                },
                onTaken: (taken) => {
                  checkpointTaken = taken;
                  // Named in the journal too: a run a closed window stops is
                  // kept from its journal alone, and named no checkpoint.
                  if (journal && journalId && store) {
                    void journal.keepCheckpoint(journalId, taken).catch((err: unknown) => {
                      logger.warn(
                        `Forge run journal: the checkpoint taken first not named (${extractErrorMessage(err)})`,
                      );
                    });
                  }
                },
                onProgress: (percentage) => {
                  const words = beforeRunProgressWords(percentage);
                  sendOperationProgress(this.deps, operationId, percentage, 0, 0, words);
                  this.liveTracker?.updateProgress(operationId, percentage, 0, 0, words);
                },
              },
            }
          : {}),
        onSimulated: (plan) => {
          simulatedPlan = plan;
        },
        // What its plan drew, said in the dry run, the question and the
        // audit, with why the run drew its own when a simulation's was at
        // hand; the drawing's progress is over.
        ...(sampled
          ? {
              sampled: (report: WholeOrgSample): WholeOrgSample => {
                throttledSampling.flush();
                const drawnAgain = sample?.drawnAgain;
                const said =
                  drawnAgain || sample?.ofTheRunRetried
                    ? {
                        ...report,
                        plan: {
                          ...report.plan,
                          ...(drawnAgain ? { drawnAgain } : {}),
                          ...(sample?.ofTheRunRetried ? { ofTheRunRetried: true as const } : {}),
                        },
                      }
                    : report;
                audit.sampled(said);
                return said;
              },
            }
          : wholeOrg
            ? {
                onSampleOffer: (offer: WholeOrgSampleBudget) => {
                  sampleOffer = offer;
                },
              }
            : {}),
        onConfirmed: () => {
          guardDecision = strongerDecision(guardDecision, 'confirmed');
          audit.confirm('volume');
        },
      });
      const executed = await this.orchestrator
        .execute(graph, config, {
          recordTypeMappings,
          anonymizationRules,
          ...(config.anonymizePII ? { classifyMet: met.classify } : {}),
          files,
          writtenBefore,
          ...(retried ? { retried } : {}),
          // Past the bound, the summary, the history entry and the removal
          // plan keep the counts, and the journal the ids: a run of a million
          // records put them all in the history, which the extension's global
          // state rewrites whole at every change — and up to the command
          // line's bound, an entry still held megabytes of them.
          stream: {
            ceiling: readCeiling,
            ...(store ? { store, summaryBound: HISTORY_IDS_BOUND } : {}),
            ...(sample ? { sample: sample.stream } : {}),
          },
          ...(runUserId ? { runUserId } : {}),
          ...(roots ? { roots } : {}),
          ...(muteAutomation === true ? { mutes: true } : {}),
          // The lease the gate took is handed to the executor, which gives it
          // back once its last write is through, before it reads back the
          // record types the target gave: the bypass is held no longer than
          // the writes. Given back again as the run ends, it answers the same.
          beforeWrite: async (boundary): Promise<ForgeWriteGateAnswer | undefined> => {
            // The smaller calls the run may send when the target's
            // automation refuses a call for a limit, from the requests the
            // gate read of the target.
            const allowed = await writeGate(boundary);
            if (!mute || boundary.dryRun || held) return allowed;
            const lease = await mute.acquire(operationId);
            held = lease;
            mutedAutomation = lease.outcome;
            // A set the lease does not hold leaves running what it was to keep
            // quiet: a sender of it no question named refuses the run, and
            // the end of the run gives the lease back, nothing written.
            // Weighed against the plan the lease was taken from, made again
            // for the rows.
            const relit = emails?.afterLease(
              lease.outcome,
              emailsAccepted,
              runMute?.plan ? { plan: runMute.plan, writes: rowWrites } : undefined,
            );
            if (relit) throw new ForgeRunGateError(relit.code, relit.message);
            // A job the run closed and lost may be writing still: its rows
            // would go in with the automation the mute keeps quiet. The lease
            // goes back once each ended, or past the bound of the wait,
            // whether the executor gives it back after its last write or the
            // run's end does.
            return {
              ...allowed,
              lease: {
                assigned: lease.outcome.assigned.length,
                giveBack: async () => {
                  await waitForLostJobs();
                  return lease.release();
                },
              },
            };
          },
        })
        // The dry run of a clone of the whole org ends at its gate, and
        // answers with what it says there.
        .catch((error: unknown) => {
          if (!isWholeOrgDryRunStop(error)) throw error;
          wholeOrgDryRun = error.dryRun;
          return wholeOrgDryRunResultOf(graph, startedAt, error.dryRun);
        })
        // Every line of the journal written before the run's end is said.
        .finally(closeStore)
        .finally(async () => {
          if (!held) return;
          await waitForLostJobs();
          mutedAutomation = await held.release();
        });
      // A retry names the run it retried, which the history walks back to
      // before a later retry is built on it.
      const ended = met.inResult(executed);
      const counted = withSampleWhy(withCallsBefore(ended, lookup.requests), sample);
      // A run whose ids stayed in its journal names it, and keeps it. So does
      // a sample's run that did not write every record of its plan, under the
      // bound too: its plan goes with its journal, and a run that ended with
      // records refused dropped it, its Retry drawing another sample in place
      // of the plan it had written most of.
      const owesLookups = !dryRun && lookupsOwedIn(counted.errors).length > 0;
      const keepsItsJournal =
        counted.remapInJournal === true ||
        (sample !== undefined && counted.status !== 'success') ||
        // The calls it never had an answer of are looked for by what its
        // journal kept of them, before a retry or a removal.
        counted.mayHaveBeenWritten !== undefined ||
        owesLookups;
      const inJournal =
        keepsItsJournal && store && journalId
          ? { journalId, journalPart: Math.max(0, store.partCount - 1) }
          : {};
      // The jobs still running as the mute was given back are named to the
      // user among the run's notes, in the results they already read.
      const muted = mutedAutomation
        ? {
            mutedAutomation,
            ...(jobsPastMute.length > 0
              ? {
                  bulkJobsPastMute: jobsPastMute,
                  errors: [...(counted.errors ?? []), ...pastMuteNotes(jobsPastMute)],
                }
              : {}),
          }
        : {};
      // The checkpoint the run took first: kept once it wrote a record,
      // deleted when it wrote none. A simulation's says what it would hold and
      // cost; a retry's or a resume's is the one the run it takes up took.
      const checkpointInfo: RunCheckpointInfo | RunCheckpointEstimate | undefined = dryRun
        ? checkpointEstimate
        : checkpointTaken
          ? await this.settleCheckpoint(checkpointTaken, resultWroteSome(counted))
          : lineCheckpoint;
      const checkpoint = checkpointInfo ? { checkpoint: checkpointInfo } : {};
      // What a part taking the run up, or retrying it, wrote to the parts
      // before it, read from its journal before the journal goes with its end.
      const wroteEarlier =
        retryOf !== undefined && !dryRun && store && journalId
          ? await this.wroteToEarlierPartsOf(counted, journalId, store.partCount - 1)
          : {};
      // So are the dates of a part a closed window stopped, which its entry does not hold.
      if (resume && !dryRun && journalId && !keepsItsJournal) {
        await this.dateInterruptedParts(journalId, config.targetOrgId);
      }
      const result =
        retryOf !== undefined
          ? {
              ...counted,
              ...inJournal,
              ...muted,
              ...checkpoint,
              retryOf,
              ...(resume ? { resumed: true as const } : {}),
              ...copiedBefore,
              ...wroteEarlier,
            }
          : {
              ...counted,
              ...inJournal,
              ...muted,
              ...checkpoint,
              ...(dryRun && earlierCopies ? { earlierCopies } : {}),
            };
      if (store && journalId) await this.runJournal?.leaveKeyToRetry(journalId, result);
      if ('journalId' in inJournal && !dryRun) {
        // Lookups it could not set are what a part taking it up is for.
        const status = owesLookups ? 'failure' : 'success';
        journalAfter = { keep: true, status, forgeId: result.forgeId };
      }

      // Arm the duplicate cooldown only when the run created something: a
      // failure, or a run that created no record, leaves the recipe
      // immediately re-runnable. The remap table also holds what was only
      // matched — records the target already held, the standard price book,
      // parents found in place — so its size said "wrote" of a run that
      // created nothing; the run's own count of what it created does not.
      const created =
        result.createdCount ?? result.idRemapCount - (result.linkedExistingCount ?? 0);
      if (result.status !== 'failure' && created > 0) {
        this.noteForgeWrite(forgeOpId);
      }
      // The executor reports a run it could not finish by resolving with a
      // failure status rather than throwing. Left as a plain resolution, the
      // registry announced "forge completed" for a clone that wrote nothing.
      if (result.status === 'failure') {
        runError = new Error('Forge execution finished with a failure status.');
      }

      if (!dryRun) {
        recordWriteRun(this.deps, {
          action: 'forge_execute',
          module: 'forge',
          operationId,
          orgId: config.targetOrgId,
          outcome: result.status,
          guard: guardDecision,
          objects: forgeAuditObjects(result),
          source: { origin: 'org', orgId: config.sourceOrgId },
          carried: forgeCarried(result),
          ...contactPointsAudit(result.contactPoints),
          ...auditFitOf(audit),
          context: audit.context(result.decisionsApplied),
          ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
          ...(checkpointInfo?.state === 'taken'
            ? { checkpointId: checkpointInfo.checkpointId }
            : {}),
        });
        this.addToHistory(result, ranWith);
      } else {
        // The run that follows, of the same case, says it was simulated first,
        // and its gate says how far it is from what the simulation counted.
        this.trials.note('simulation', caseKey);
        if (simulatedPlan) this.simulations.note(volumeCase, simulatedPlan);
        // The run of the case that follows takes its plan up, or says why not.
        if (sample && wholeOrgDryRun?.sample) {
          this.noteSampleSimulation(volumeCase, sample.fingerprint);
        }
      }
      // What the run came to, in the output channel as on the page: a run
      // that ended left "Forge execute started" there and nothing else, and a
      // log read afterwards could not tell a run that failed from one still
      // going.
      logger.info('Forge execute finished', runLogMeta(result));

      await endJournal();
      throttledSampling.flush();
      const resumable = owesLookups && journalAfter.keep;
      const response = buildResponse(this.deps, msg, 'forge:execute:response', {
        // With what it ran with, as its history entry: the results offer the
        // verification of an anonymized run's values by it.
        result: {
          ...result,
          ...ranWith,
          ...(resumable ? { resumable } : {}),
          ...(callsFound.length > 0 ? { notices: callsFound } : {}),
        },
        operationId,
        ...(resume ? { choices } : {}),
        // Held to the type the page reads it by: a field the gate renames or
        // retypes fails the build here rather than the page in the panel.
        ...(wholeOrgDryRun ? { wholeOrgDryRun: wholeOrgDryRun satisfies ForgeWholeOrgDryRun } : {}),
        ...(sampleOffer ? { sampleOffer } : {}),
      });
      this.deps.broker.postToWebview(response);
      this.dmlTracker.markCompleted(forgeOpId);
      sendOperationCompleted(this.deps, operationId, { status: result.status });
      listForgeRunEnded(this.liveTracker, operationId, result, dryRun);
      if (resumable) this.liveTracker?.offerResume(operationId, result.forgeId);
    } catch (caught: unknown) {
      throttledSampling.flush();
      // A sample refused as its plan was drawn or taken up — too large to
      // hold, past what it may take, its plan gone or not the run's — stops
      // the run before its first write, as its gate does, under the gate's
      // code for it.
      const error: unknown = sampleGateErrorOf(caught, resume ? 'resume' : 'draw') ?? caught;
      // Stopped at its gate — refused, or cancelled at one of its questions —
      // before the first record was written: no failure, whatever the reads
      // had met, and nothing for the history to keep. So are the files the
      // file copier could not look up or weigh, or found past the file
      // storage left, under the gate's own codes.
      const gate = isForgeRunGateError(error) ? error : filesRefusalStop(error);
      // A mute refused stops the run before its first write, as a gate does:
      // at the write gate, with nothing written that its partial would say.
      const muteRefused = isMuteRefusedError(error) ? error : undefined;
      if (
        gate?.code === 'AUTOMATION_DECLINED' ||
        gate?.code === 'READ_DECLINED' ||
        gate?.code === 'WRITE_DECLINED'
      ) {
        guardDecision = strongerDecision(guardDecision, 'declined');
      }
      // A cancel, not a failure: stopped before the executor started, or by
      // the executor's own abort. Any other error thrown while the cancel is
      // pending is still the run's failure.
      const cancelled =
        stoppedBeforeStart ||
        isForgeAbort(error) ||
        gate !== undefined ||
        muteRefused !== undefined;
      if (!cancelled) runError = error;
      // Its journal took no more lines: the run stopped as a cancel stops it, by itself.
      const unkept = error instanceof ForgeJournalRefusedError ? error : undefined;
      // What the run wrote before it threw travels with the error: an abort
      // after the first objects, or a failure further on, is recorded with
      // the rows it created and lost, not as a run that wrote nothing.
      const partial = gate || muteRefused ? undefined : partialSummaryOf(error);
      const tallies = partial ? auditTalliesOf(partial) : undefined;
      const objects = tallies ? forgeAuditObjects(tallies) : [];
      /*
       * Aborted during the record type lookup, the run never reached the
       * executor and wrote nothing: stopped, as one aborted while the guard
       * waited is. Stopped by a cancel once the executor had it: cancelled when
       * it had written, stopped under a code of its own when it had not (see
       * `cancelledRunOutcome`), where the trail read it as a run that failed.
       * Any other error is the run's failure.
       */
      const outcome: AuditOutcome =
        stoppedBeforeStart || gate || muteRefused
          ? 'stopped'
          : cancelled
            ? cancelledRunOutcome(partial, objects)
            : unkept
              ? unkeptRunOutcome(partial, objects)
              : 'failure';
      const code = gate
        ? gate.code
        : muteRefused
          ? muteRefused.code
          : stoppedBeforeStart
            ? ABORTED_BEFORE_START
            : unkept
              ? unkept.code
              : outcome === 'stopped'
                ? RUN_CANCELLED
                : error instanceof ForgeRunRefusal
                  ? error.code
                  : undefined;
      // The checkpoint the run took first: kept when it wrote a record before
      // it stopped, deleted when it wrote none — its lease refused, a stop
      // before its first write. One whose run threw saying nothing of what it
      // wrote is kept: it may be what takes that back.
      const checkpointInfo: RunCheckpointInfo | undefined = checkpointTaken
        ? await this.settleCheckpoint(
            checkpointTaken,
            partial ? wroteSome(partial) : !(stoppedBeforeStart || gate || muteRefused),
          )
        : lineCheckpoint;
      // A failure is logged by the error it posts; a cancel posts none.
      logger.info('Forge execute stopped', {
        outcome,
        ...(code ? { code } : {}),
        ...(partial
          ? {
              created: partial.successCount,
              linked: partial.linkedCount,
              failed: partial.failedCount,
            }
          : {}),
      });
      // Kept in the history with what it created and where, so those records
      // can be removed from there: the run that went wrong is the one most
      // worth taking back. A run that left nothing in the target is not kept.
      const stoppedRun =
        partial && !dryRun
          ? this.keepStoppedRun(withSampleWhy(partial, sample), graph, ranWith, {
              startedAt,
              cancelled,
              ...(unkept ? { unkept } : {}),
              retryOf,
              resumed: resume !== undefined,
              callsBefore: lookup.requests,
              ...(store && journalId
                ? { journalId, journalPart: Math.max(0, store.partCount - 1) }
                : {}),
              ...(checkpointInfo ? { checkpoint: checkpointInfo } : {}),
              ...(runUserId ? { runUserId } : {}),
              ...copiedBefore,
              ...(jobsPastMute.length > 0 ? { bulkJobsPastMute: jobsPastMute } : {}),
              ...(retryOf !== undefined && store && journalId
                ? await this.wroteToEarlierPartsOf(
                    {
                      idRemapTable: partial.remapTable,
                      idRemapCreated: partial.createdByObject,
                      ...(partial.remapInJournal ? { remapInJournal: true as const } : {}),
                    },
                    journalId,
                    store.partCount - 1,
                  )
                : {}),
            })
          : undefined;
      // Kept with its journal, the run can be taken up where it stopped. A
      // part that wrote nothing leaves the part it resumed the one to take up.
      if (store && journalId && stoppedRun) {
        journalAfter = {
          keep: true,
          status: cancelled ? 'cancelled' : 'failure',
          forgeId: stoppedRun.forgeId,
        };
      } else if (resume) {
        journalAfter = { keep: true, ...resume.end };
      }
      if (!dryRun)
        recordWriteRun(this.deps, {
          action: 'forge_execute',
          module: 'forge',
          operationId,
          orgId: config.targetOrgId,
          outcome,
          ...(code ? { code } : {}),
          guard: guardDecision,
          ...(tallies
            ? {
                objects,
                source: { origin: 'org' as const, orgId: config.sourceOrgId },
                carried: forgeCarried(tallies),
              }
            : {}),
          ...contactPointsAudit(partial?.contactPoints),
          ...auditFitOf(audit),
          context: audit.context(partial?.decisionsApplied),
          ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
          ...(checkpointInfo?.state === 'taken'
            ? { checkpointId: checkpointInfo.checkpointId }
            : {}),
        });
      this.dmlTracker.markFailed(forgeOpId);
      // A failed or stopped run is re-runnable at once: clear any cooldown so
      // the user can fix the cause and run it again.
      this.lastWriteAt.delete(forgeOpId);
      // `forge:execute:error` is what the execution screen shows. The run's
      // end is posted too, as every other module posts it: with the error
      // alone, the recent operations and the side panel showed a failed or
      // stopped clone as running for the rest of the session. The run kept in
      // the history goes with it: the error alone said nothing of the records
      // the run had left in the target, and the screen had nothing to show.
      // Its code is the one the trail records — a run stopped before it
      // started, or by a cancel before it wrote, is not a failure — which the
      // page says in the user's language: told EXECUTE_ERROR, it showed the
      // English message of a run that failed. A run a cancel stopped once it
      // had written, which the trail records as cancelled under no code, goes
      // under the cancel's code all the same: under EXECUTE_ERROR, the page
      // said the abort's words as the error it stopped on. A run kept in no
      // entry says what became of the checkpoint it took first beside it:
      // deleted, as it wrote nothing, or kept for what it may have written.
      // A run that wrote nothing with the simulation's plan it took up —
      // refused at its gate, declined at its question, stopped before its
      // first write — puts it back, for the run after it to take up: left
      // beside the journal, it went with it, and the next run drew its own.
      if (
        sample?.adoptedFrom !== undefined &&
        journalId !== undefined &&
        !journalAfter.keep &&
        !(partial && wroteSome(partial))
      ) {
        await this.giveThePlanBack(journalId, sample.adoptedFrom);
      }
      await endJournal();
      const taken = checkpointTaken && checkpointInfo ? { checkpoint: checkpointInfo } : {};
      // A draw refused is said on the page in its words, its ways out where
      // the page sets them rather than in the command line's flags.
      const said = gate && isForgeRunGateError(gate) ? drawRefusalForThePage(gate) : error;
      sendHandlerError(this.deps, 'forge:execute', 'forge:execute:error', msg, said, {
        code: code ?? (cancelled ? RUN_CANCELLED : 'EXECUTE_ERROR'),
        // A draw refused for its own options is refused again as it is.
        retryable: !(gate && isForgeRunGateError(gate) && DRAW_REFUSAL_CODES.has(gate.code)),
        ...(stoppedRun
          ? {
              extraPayload: {
                result: journalAfter.keep
                  ? { ...stoppedRun, resumable: true as const }
                  : stoppedRun,
                ...(resume ? { choices } : {}),
              },
            }
          : gate?.stop
            ? {
                extraPayload: {
                  gate: gate.stop,
                  ...taken,
                  ...(sampleOffer ? { sampleOffer } : {}),
                },
              }
            : checkpointTaken
              ? { extraPayload: taken }
              : error instanceof ForgeRunRefusal && error.writing
                ? { extraPayload: { writing: error.writing } }
                : {}),
      });
      if (cancelled) {
        // Aborted in the registry already when the cancel came through it,
        // which is then a no-op.
        this.deps.infraServices?.backgroundRegistry?.abort(operationId);
        sendOperationCompleted(this.deps, operationId, { aborted: true });
      } else {
        sendOperationFailed(this.deps, operationId, extractErrorMessage(error), true, {
          extraPayload: { ...connectionToldOf(error) },
        });
      }
      // Listed stopped, the run is offered to be taken up where it stopped.
      const takeUp = journalAfter.keep ? journalAfter.forgeId : undefined;
      const wrote = dryRun ? undefined : partial;
      listForgeRunStopped(this.liveTracker, operationId, { cancelled, error }, wrote, takeUp);
    } finally {
      // Ended, the run is in the history, or created nothing worth keeping;
      // stopped part way, its journal says how, for it to be taken up. Ended
      // already, before the run's answer, unless the answer itself threw.
      await endJournal();
      // A journal never begun, its lock taken: let go all the same.
      journalLock?.release();
      releaseRun(runError);
      if (this.executeOperationId === operationId) {
        this.executeOperationId = null;
        this.writingTo = null;
      }
      this.stops.endRun(msg.id);
      // Unsubscribe BEFORE flushing so the flush's terminal event
      // doesn't trigger any progress listeners that we're about to remove.
      // Then flush so the last queued progress event reaches the webview
      // before this handler returns.
      unsubProgress();
      throttledExecProgress.flush();
      this.abortController = null;
    }
  }

  /**
   * Put a run in the history, with the config that produced it and the org it
   * wrote to.
   *
   * Without the config an entry is inspectable but not repeatable — there is
   * nothing to rebuild a `forge:execute` from. Org ids are stripped from it
   * (same shape as ForgeTemplate.config): a re-run re-picks source and target
   * instead of replaying yesterday's org pair. The target is kept beside the
   * config, never in it: removing what the run created has to reach the org it
   * wrote to. So is the source, for a verification to read there what each
   * record pointed at.
   *
   * A clone of the whole org is kept with its graph made small
   * (`wholeOrgHistoryEntry`): its nodes without their relations, what it
   * left out counted by reason. Kept whole, its thousands of relations and
   * left-out objects went into every write of the global state, twenty runs
   * of them.
   */
  private addToHistory(result: ForgeExecutionResult, ranWith: ForgeRanWith): void {
    const entry: ForgeExecutionResult = {
      ...(ranWith.config.inputMode === 'org' ? wholeOrgHistoryEntry(result) : result),
      ...ranWith,
    };
    const { kept, dropped } = historyKept([entry, ...this.loadHistory()]);
    this.saveHistory(kept);
    this.keepRemovalPlans(entry, dropped);
  }

  /**
   * Keep a run that stopped part way — on a failure, or on a cancel — with
   * what it had created by then, as the executor held it when it stopped.
   *
   * Never a success: the run did not reach its end. A cancelled run reads as
   * partial and says it was cancelled, as a cancelled Sync does; one that
   * failed reads as failed. A run that created nothing leaves nothing to
   * remove, and is not kept, unless a call of it lost its answer or it left an
   * order a draft (`leftWithoutCreating`): dropped with its journal, nothing
   * looked for what that call wrote.
   *
   * @returns The run as it was kept, with what it ran with, as a finished run
   *   is answered; undefined when none was.
   */
  private keepStoppedRun(
    summary: ExecutionSummary,
    graph: ForgeGraph,
    ranWith: ForgeRanWith,
    run: {
      startedAt: number;
      cancelled: boolean;
      /** Its journal took no more lines, which stopped it. */
      unkept?: ForgeJournalRefusedError;
      retryOf?: string;
      /** Whether it took up, where it stopped, the run it names in `retryOf`. */
      resumed?: boolean;
      callsBefore: number;
      /** The journal it was written through, kept for it to be taken up where it stopped. */
      journalId?: string;
      /** Which part of that journal it is. */
      journalPart?: number;
      /** The checkpoint it took before its first write, or the one of the run it takes up. */
      checkpoint?: RunCheckpointInfo;
      /** The user it wrote as, as the run read it before its first write. */
      runUserId?: string;
      /** Of a part that took the run up, what it wrote to the parts before it. */
      wroteToEarlierParts?: string[];
      /** Of such a part, how its writes found and left them, or those above. */
      stampedAtResume?: ForgeExecutionResult['stampedAtResume'];
      copiedAsReadBefore?: ForgeExecutionResult['copiedAsReadBefore'];
      /** Its Bulk API jobs still running when its mute was given back. */
      bulkJobsPastMute?: ForgeBulkJobPastMute[];
    },
  ): ForgeExecutionResult | undefined {
    // Past the bound the summary holds no id, and counts what the run created.
    const createdSome = summary.remapInJournal
      ? summary.successCount > 0
      : summary.createdByObject.some((object) => object.sourceIds.length > 0);
    if (!createdSome && !leftWithoutCreating(summary, run.resumed === true)) return undefined;
    const result = withCallsBefore(
      forgeRunResult(summary, graph, {
        startedAt: run.startedAt,
        status: run.cancelled || run.unkept ? 'partial' : 'failure',
      }),
      run.callsBefore,
    );
    if (run.unkept) result.errors = [journalRefusedNote(run.unkept), ...(result.errors ?? [])];
    const stopped: ForgeExecutionResult = {
      ...result,
      ...(run.cancelled ? { cancelled: true } : {}),
      ...(run.retryOf !== undefined ? { retryOf: run.retryOf } : {}),
      ...(run.retryOf !== undefined && run.resumed ? { resumed: true as const } : {}),
      ...(run.journalId ? { journalId: run.journalId } : {}),
      ...(run.journalId && run.journalPart !== undefined ? { journalPart: run.journalPart } : {}),
      ...(run.checkpoint ? { checkpoint: run.checkpoint } : {}),
      ...(run.runUserId ? { runUserId: run.runUserId } : {}),
      ...(run.copiedAsReadBefore ? { copiedAsReadBefore: run.copiedAsReadBefore } : {}),
      ...(run.wroteToEarlierParts ? { wroteToEarlierParts: run.wroteToEarlierParts } : {}),
      ...(run.stampedAtResume ? { stampedAtResume: run.stampedAtResume } : {}),
      ...(run.bulkJobsPastMute
        ? {
            bulkJobsPastMute: run.bulkJobsPastMute,
            errors: [...(result.errors ?? []), ...pastMuteNotes(run.bulkJobsPastMute)],
          }
        : {}),
    };
    this.addToHistory(stopped, ranWith);
    return { ...stopped, ...ranWith };
  }

  /**
   * Of a part that took a run up where it stopped, or retried it, the records
   * of the parts before it that it wrote to (`ForgeExecutionResult.wroteToEarlierParts`),
   * read from its journal before the journal goes: what the lines of its part
   * say it filled in and gave back, less what it created. A removal of those
   * parts reads them as the run's doing. So are those it wrote under, by how
   * its writes found and left them (`stampedAtResume`): none of them named,
   * past the bound of ids a history entry keeps. None of a run whose ids stay
   * in its journal, which keeps them, or when the journal cannot be read.
   */
  private async wroteToEarlierPartsOf(
    run: Pick<
      ForgeExecutionResult,
      'idRemapTable' | 'idRemapExisting' | 'idRemapCreated' | 'remapInJournal'
    >,
    journalId: string,
    part: number,
  ): Promise<Pick<ForgeExecutionResult, 'wroteToEarlierParts' | 'stampedAtResume'>> {
    const journal = this.runJournal;
    if (!journal || run.remapInJournal || part < 0) return {};
    const own = new Set(
      forgeRunCreatedRecords(run).flatMap(({ ids }) => ids.map((id) => id.slice(0, 15))),
    );
    try {
      const said = await journal.saidOfEarlierParts(journalId, part);
      const wrote = said.wrote.filter((id) => !own.has(id.slice(0, 15)));
      return {
        ...(wrote.length > 0 && wrote.length <= HISTORY_IDS_BOUND
          ? { wroteToEarlierParts: wrote }
          : {}),
        ...(said.stamped
          ? { stampedAtResume: said.stamped.length <= HISTORY_IDS_BOUND ? said.stamped : [] }
          : {}),
      };
    } catch (err: unknown) {
      logger.warn(
        `Forge run journal not read for what the part wrote: ${extractErrorMessage(err)}`,
      );
      return {};
    }
  }

  /**
   * The refusal of a run whose owner mapping gives records to users the
   * target holds inactive or holds no user of (`ownerMapRefusalOf`), asked of
   * the target before anything else; none for a run that maps no owner. A
   * target that cannot be reached refuses nothing here: the executor asks
   * again as the run begins, and refuses it there.
   */
  private async ownerMapRefusal(
    config: Pick<ForgeConfig, 'ownerMappings' | 'targetOrgId'>,
  ): Promise<ForgeRunGateError | undefined> {
    const mappings = config.ownerMappings ?? {};
    if (Object.keys(mappings).length === 0) return undefined;
    try {
      const conn = await getJsforceConnection(
        config.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return await ownerMapRefusalOf(
        mappings,
        async (soql) => (await conn.query<Record<string, unknown>>(soql)).records,
      );
    } catch (err: unknown) {
      logger.warn(
        `Forge run: the users its owners are mapped to could not be read first (${extractErrorMessage(err)})`,
      );
      return undefined;
    }
  }

  /**
   * The user a run writes to `targetOrgId` as, by Salesforce id: the
   * session's, as the org's identity service names it. Undefined when it
   * cannot be read: the run goes on all the same, and the sweep of its
   * removal reads the user back from the creator of its records, as for a run
   * recorded before runs kept it.
   */
  private runUserOf(targetOrgId: string): Promise<string | undefined> {
    return readRunUser(async () => {
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return conn.identity();
    }, 'forge:execute');
  }

  /**
   * What becomes of the checkpoint a run took before its first write once the
   * run has ended: kept when it wrote a record, deleted when it wrote none.
   * One the checkpoints cannot settle is kept as it was taken, said in the
   * log: a checkpoint is never lost for a run that may have written.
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
        `Forge run: the checkpoint '${taken.name}' taken before it is kept, as it could not be settled (${extractErrorMessage(err)})`,
      );
      return taken;
    }
  }

  /**
   * What Live Operations shows of a clone as the executor reports it: the
   * share of the graph's objects settled, and the records of those objects.
   * The executor names the records of an object when it starts writing it and
   * counts nothing per record, so the count moves object by object.
   *
   * An object written in two goes names the records of each: the emails that
   * waited for their task after the others, the standard prices before the
   * others. Kept as the last one named, the count held the second go alone.
   * The events come with the records of every write of the object so far
   * (`countsSoFar`), as the page has them.
   *
   * An object a cancel stopped while it was written is not settled: the run
   * never went through it, and the page's bar leaves it out as well. The
   * records it wrote of that object are counted once the run ended.
   */
  private liveProgressOf(
    operationId: string,
    graph: ForgeGraph,
  ): (event: ForgeProgressEvent) => void {
    const objects = graph.nodes.filter((node) => node.included).length;
    const settled = new Set<string>();
    let records = 0;
    return (event) => {
      const terminal =
        event.status === 'done' || event.status === 'error' || event.status === 'skipped';
      if (terminal && !settled.has(event.objectName)) {
        settled.add(event.objectName);
        records += event.recordCount ?? 0;
      }
      const percent = objects > 0 ? Math.min(100, Math.round((settled.size / objects) * 100)) : 0;
      this.liveTracker?.updateProgress(operationId, percent, records, 0, event.message);
    };
  }

  /**
   * Hold the run under way before its next write, or let it go on, asked from
   * its page or from Live Operations, which lists it paused meanwhile. One
   * named that is not under way is said so, and no other takes its place.
   */
  private handleRunPause(msg: InboundRequest, action: RunPauseAction): void {
    const channel = action === 'pause' ? 'forge:pause:response' : 'forge:resume:response';
    const asked = parsePayload(runPausePayloadSchema, msg, 'forge:execute:error', this.deps);
    if (asked === null) return;
    const { executeOperationId: operationId } = this;
    const requestId = this.stops.runRequestId;
    const isIt =
      (asked?.operationId ?? operationId) === operationId &&
      (asked?.requestId ?? requestId) === requestId;
    if (!isIt || operationId === null) {
      answerRunPause(this.deps, msg, channel, asked, undefined);
      return;
    }
    this.orchestrator?.[action]();
    this.liveTracker?.[action](operationId);
    answerRunPause(this.deps, msg, channel, asked, {
      operationId,
      ...(requestId !== undefined ? { requestId } : {}),
      paused: action === 'pause',
    });
  }

  /**
   * Stop the operation a `forge:abort` names by its request: a discovery, a
   * run waiting on Production Guard, or the run under way — that one alone.
   * A stop that names nothing takes the one operation under way, and is
   * refused, with a message that says so, when several are: it stopped every
   * one of them, the run of one panel with the discovery of another.
   */
  private handleAbort(msg: InboundRequest): void {
    const parsed = parsePayload(abortPayloadSchema, msg, 'forge:abort:error', this.deps);
    if (parsed === null) return;
    const resolution = this.stops.stop(parsed?.requestId, {
      discovery: (discovery) => this.stopDiscovery(discovery),
      run: () => {
        // The registry first: it stamps the run aborted and stops it through
        // the handle it was registered with. Settling the tracked promise
        // instead would record the stopped run as completed. The executor is
        // told as well, for a handler with no registry.
        if (this.executeOperationId) {
          this.deps.infraServices?.backgroundRegistry?.abort(this.executeOperationId);
        }
        this.abortController?.abort();
        this.abortController = null;
        this.orchestrator?.abort();
      },
    });
    if ('refused' in resolution) {
      if (resolution.refused === 'none') {
        // What it named has ended, or nothing runs: nothing to stop.
        logger.info('Forge stop: no operation under way answers it');
        return;
      }
      sendHandlerError(
        this.deps,
        'forge:abort',
        'forge:abort:error',
        msg,
        new Error(
          `${resolution.live} Forge operations are under way in this window, and the stop did ` +
            'not say which one it was for: nothing was stopped. Stop it from its own screen, ' +
            'or from Live Operations.',
        ),
        { code: FORGE_STOP_AMBIGUOUS },
      );
      return;
    }
    logger.info('Forge stopped', { what: resolution.stops.kind });
  }

  /**
   * Refuse a run at its gate before it starts: recorded as stopped under the
   * gate's code, and answered with that code and the stop, for the page to
   * say why and go back to Review — never as a failed run.
   */
  private refuseAtGate(
    msg: InboundRequest,
    orgId: string,
    refusal: ForgeRunGateError,
    guard?: GuardDecision,
    context?: AuditRunContext,
  ): void {
    recordWriteRun(this.deps, {
      action: 'forge_execute',
      module: 'forge',
      operationId: msg.id,
      orgId,
      outcome: 'stopped',
      ...(guard ? { guard } : {}),
      code: refusal.code,
      ...(context ? { context } : {}),
    });
    sendHandlerError(this.deps, 'forge:execute', 'forge:execute:error', msg, refusal, {
      code: refusal.code,
      retryable: true,
      ...(refusal.stop ? { extraPayload: { gate: refusal.stop } } : {}),
    });
  }

  /**
   * Keep a read of the target's automation for the run of the same graph:
   * see `automationReads`. One that fails is dropped, and the run reads
   * again.
   */
  private keepAutomationRead(
    targetOrgId: string,
    graph: Pick<ForgeGraph, 'nodes' | 'edges'>,
    read: Promise<ForgeTargetAutomation>,
  ): void {
    const key = automationKey(targetOrgId, graph);
    this.automationReads.delete(key);
    this.automationReads.set(key, { orgId: targetOrgId, at: Date.now(), read });
    for (const oldest of this.automationReads.keys()) {
      if (this.automationReads.size <= AUTOMATION_READS_KEPT) break;
      this.automationReads.delete(oldest);
    }
    read.catch(() => {
      if (this.automationReads.get(key)?.read === read) this.automationReads.delete(key);
    });
  }

  /**
   * Make the next run of `orgId` read its automation again: the reads kept
   * for it go, and so does one Review keeps before that run. The page goes
   * back to Review as the question is declined, and Review reads the target
   * again as it opens — before the user has run the command the question
   * copied.
   */
  private readAutomationAgain(orgId: string): void {
    for (const [key, kept] of this.automationReads) {
      if (kept.orgId === orgId) this.automationReads.delete(key);
    }
    this.automationReadAgain.add(orgId);
  }

  /**
   * What the target runs on the objects the run writes, for the question put
   * before it reads anything: Review's read of the same graph while it
   * stands, a read of its own otherwise — or why it could not be read, which
   * the question says rather than taking it for nothing firing.
   */
  /**
   * The mute of a removal that asked for one, planned from what the target
   * runs as it deletes the records of `objects` — the platform's copies of the
   * run's lines on an object the run never wrote among them — and sets those
   * past Draft back to Draft first, and as its sweep deletes those of `swept`,
   * none of which it sets back: as the removal's question reads it. Of a run
   * cut and taken up, `otherParts` are the objects its other parts left: the
   * opportunity whose quote this part synced may be among them. Of a run that
   * kept its user (`userKept`), the sets its duplicate rules made of the
   * run's records, which the removal takes. A removal that empties relations
   * again (`givesBack`) updates them, and deletes none for it.
   */
  private async removalMute(
    targetOrgId: string,
    objects: readonly string[],
    swept: readonly string[],
    otherParts: readonly string[] = [],
    userKept = false,
    givesBack = false,
  ): Promise<RunMute> {
    const removed = [
      ...new Set([...objectsRemovedOf(objects, otherParts, { userKept }), ...swept]),
    ];
    const steps = removalStepsOf(removed, setBackToDraftOf(objects), givesBack);
    const written = [...new Set([...removed, ...(steps.giveBack ?? [])])];
    const read = await this.automationOn(targetOrgId, written).catch((err: unknown) => ({
      unread: extractErrorMessage(err),
    }));
    return muteForRun(() => this.muteOrg(targetOrgId), read, {
      ...this.muteLeases,
      writes: removalStepsWrites(steps),
    });
  }

  /** What a run that mutes reads and assigns in its target: the org's own connection, unless told. */
  private async muteOrg(orgId: string): Promise<MuteOrg> {
    if (this.muteOrgOf) return this.muteOrgOf(orgId);
    return muteOrgOf(
      await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager),
    );
  }

  /** Reads what the target runs on these objects, within the read's time. */
  private async automationOn(orgId: string, names: string[]): Promise<ForgeTargetAutomation> {
    const reader = this.targetAutomation;
    if (!reader) throw new Error("no reader of the target org's automation is set up");
    return new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout('forge:automation', () =>
      reader.read(orgId, names),
    );
  }

  private async automationBeforeTheRun(
    targetOrgId: string,
    graph: ForgeGraph,
  ): Promise<TargetAutomationRead> {
    const notWritten = new Set(
      graph.nodes.filter((node) => !node.included).map((node) => node.objectApiName),
    );
    // Once only: the run after a declined question reads the org afresh.
    const readAgain = this.automationReadAgain.delete(targetOrgId);
    const kept = readAgain
      ? undefined
      : this.automationReads.get(automationKey(targetOrgId, graph));
    if (kept && Date.now() - kept.at < AUTOMATION_REUSE_MS) {
      try {
        return { automation: withoutObjects(await kept.read, notWritten), reused: true };
      } catch {
        // Review's read failed: the run reads again, below.
      }
    }
    const reader = this.targetAutomation;
    if (!reader) return { unread: "no reader of the target org's automation is set up" };
    const leftOut = new Set(graph.nodes.filter(leftOutByTheUser).map((node) => node.objectApiName));
    try {
      const automation = await new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout(
        'forge:automation',
        () => reader.readForGraph(targetOrgId, graph, leftOut),
      );
      return { automation, reused: false };
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
  }

  /**
   * Put what fires as the run writes to the user (`automationQuestionOf`),
   * before the run reads anything or, when it waits for them, once its rows
   * are known.
   *
   * A question declined, or never put, leaves the next run of the org to read
   * it again: its answer may have been to assign the command it copied, and
   * the read the question came from — or the one Review makes as the page
   * goes back to it, before the command is run — would ask it again for ten
   * minutes, the bypass still not held.
   *
   * @returns The decision recorded with the run: `confirmed` once a person
   *   answered, `allowed` when nothing was asked.
   * @throws ForgeRunGateError when the user declines, or nobody can be asked.
   */
  private async confirmAutomation(
    guard: ProductionGuard,
    target: { orgId: string; org: string; orgTier: SafetyTier; username?: string },
    read: TargetAutomationRead,
    made: AskedOfTheRun,
    reviewSkipped: boolean,
    emails?: Pick<AutomationConfirmation, 'deliverability'>,
  ): Promise<GuardDecision> {
    const asked = automationQuestionOf(read, made, target, reviewSkipped, emails);
    // Counts and parts only: what the confirmation names stays out of the log.
    logger.info('Forge target automation before the run', {
      ...('reused' in read ? { reused: read.reused } : {}),
      firedOnInsert: asked.firing.fired.length,
      firedOnUpdate: asked.firing.firedOnUpdate.length,
      unread: asked.firing.unread.map((u) => u.part),
    });
    if (!asked.question) return 'allowed';
    const answer = await guard.confirmRun(asked.question);
    if (answer === 'confirmed') return 'confirmed';
    this.readAutomationAgain(target.orgId);
    const nothing = made.rows ? 'Nothing was written.' : 'Nothing was read or written.';
    throw answer === 'declined'
      ? new ForgeRunGateError(
          'AUTOMATION_DECLINED',
          asked.removalAlone
            ? 'Forge execution was cancelled at the confirmation of what may refuse a removal ' +
                `of the records it creates. ${nothing}`
            : 'Forge execution was cancelled at the confirmation of what the target org runs as ' +
                `it inserts and updates the records. ${nothing}`,
        )
      : new ForgeRunGateError(
          'CONFIRMATION_UNAVAILABLE',
          'Forge execution needed a confirmation of what the target org runs as it inserts and ' +
            `updates the records, and there was no one to ask. ${nothing}`,
        );
  }

  /**
   * Put to the user, before the run reads anything, the source tables it
   * reads with no cap per object past `ceiling` rows, the most it reads of
   * one object (`objectsAboveReadCeiling`, `sandforge.forge.maxRecordsPerObject`):
   * a run of whole tables reads such a table to that number and no further;
   * a run from a record holds every row of an object until it writes them,
   * and the question the write gate asks comes once they are all read — too
   * late for a read that does not fit in memory.
   *
   * @returns `confirmed`: a person answered.
   * @throws ForgeRunGateError when the user declines, or nobody can be asked.
   */
  private async confirmReadCeiling(
    guard: ProductionGuard,
    target: { org: string; orgTier: SafetyTier; source: string },
    objects: Array<{ objectApiName: string; rows: number }>,
    ceiling: number,
  ): Promise<GuardDecision> {
    logger.info('Forge read past the ceiling', {
      ceiling,
      objects: Object.fromEntries(
        objects.slice(0, 20).map((object) => [object.objectApiName, object.rows]),
      ),
    });
    const answer = await guard.confirmRun({
      stage: 'read',
      org: target.org,
      orgTier: target.orgTier,
      source: target.source,
      objects,
      ceiling,
    });
    if (answer === 'confirmed') return 'confirmed';
    throw answer === 'declined'
      ? new ForgeRunGateError(
          'READ_DECLINED',
          'Forge execution was cancelled at the confirmation of the tables it reads with no cap ' +
            'per object. Nothing was read or written.',
          undefined,
          ceiling,
        )
      : new ForgeRunGateError(
          'CONFIRMATION_UNAVAILABLE',
          'Forge execution needed a confirmation of the tables it reads with no cap per object, ' +
            'and there was no one to ask. Nothing was read or written.',
        );
  }

  /**
   * `sandforge.forge.maxRecordsPerObject`: the most rows of one object a run
   * reads, no more than {@link FORGE_MAX_RECORDS_PER_OBJECT_BOUND}.
   */
  private maxRecordsPerObject(): number {
    const value = this.deps.services?.getSandforgeSetting?.<unknown>(
      'forge.maxRecordsPerObject',
      READ_CEILING_PER_OBJECT,
    );
    return typeof value === 'number' && Number.isFinite(value) && value >= 1
      ? Math.min(Math.floor(value), FORGE_MAX_RECORDS_PER_OBJECT_BOUND)
      : READ_CEILING_PER_OBJECT;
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

  /** The daily email limits the target has left, or why they could not be read. */
  private async readTargetEmailLimits(
    targetOrgId: string,
  ): Promise<Partial<Record<ForgeEmailLimit, EmailLimit>> | { unread: string }> {
    try {
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return await new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('forge:limits', () =>
        readEmailLimits(conn),
      );
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
  }

  /** The data storage the target has, or why it could not be read. */
  private async readTargetDataStorage(
    targetOrgId: string,
  ): Promise<DataStorage | { unread: string }> {
    try {
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return await new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('forge:limits', () =>
        readDataStorage(limitsOfOrg(conn, targetOrgId)),
      );
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
  }

  /**
   * The daily API requests the target has, read on their own when its storage
   * could not be: a Standard User's `/limits` list the requests and not the
   * storage. Why they could not be read, otherwise.
   */
  private async readTargetApiBudget(targetOrgId: string): Promise<ApiBudget | { unread: string }> {
    try {
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return await new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('forge:limits', () =>
        readApiBudget(conn),
      );
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
  }

  /**
   * The daily API requests the source of a clone of the whole org has left,
   * or why they could not be read: what its reads take of them. One request
   * of the source, counted with those made for the run.
   */
  private async readSourceApiBudget(
    whole: Pick<WholeOrgRun, 'sourceOrgId'>,
    lookup: { requests: number },
  ): Promise<ApiBudget | { unread: string }> {
    lookup.requests++;
    try {
      const conn = await getJsforceConnection(
        whole.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return await new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('forge:limits', () =>
        readApiBudget(conn),
      );
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
  }

  /**
   * How a dry run of a clone of the whole org reads an org's `/limits`: the
   * org's connection, opened as the read is sent, each read bounded as the
   * gate's are and counted with the requests made for the run (`sent`). A
   * connection that cannot be opened fails the read, which the dry run says
   * it could not make.
   */
  private limitsTransportOf(orgId: string, sent: () => void): LimitsTransport {
    return {
      request: async (request) => {
        sent();
        const conn: LimitsTransport = await getJsforceConnection(
          orgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        );
        return new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('forge:limits', () =>
          conn.request(request),
        );
      },
    };
  }

  /**
   * The Bulk API jobs a run that muted the target's automation closed and
   * lost (`LostBulkJobs`), read again by their ids until each ended, before
   * the run gives its mute back: the org goes on writing a closed job
   * whatever became of the call that sent it, and what it wrote once the
   * mute was given back went in with every flow, trigger and rule the mute
   * kept quiet. Bounded (`LOST_JOBS_WAIT_MS`): past the bound the mute is
   * given back all the same, and the jobs still running are what the run's
   * result names (`bulkJobsPastMute`). Each read is one of the target's
   * requests, counted with those made for the run.
   *
   * @param mark - How many lost jobs were noted when the executor had the
   *   run: undefined when none are noted, or the run never reached it.
   * @returns The jobs still running, or whose id the org never told.
   */
  private async jobsStillRunning(
    targetOrgId: string,
    mark: number | undefined,
    lookup: RunLookups,
  ): Promise<ForgeBulkJobPastMute[]> {
    const lost = this.lostBulkJobs;
    if (!lost || mark === undefined) return [];
    const jobs = lost.since(mark, targetOrgId);
    if (jobs.length === 0) return [];
    logger.info(
      'Forge execute: waiting for the Bulk API jobs the run lost before the mute is given back',
      { jobs: jobs.map((job) => `${job.objectApiName} ${job.jobId ?? '(no id)'}`) },
    );
    const running = await lost.stillRunning(jobs, () => {
      sentTheTarget(lookup);
    });
    if (running.length > 0) {
      logger.warn(
        'Forge execute: Bulk API jobs still running as the mute is given back; what they write ' +
          'now goes in with the target’s automation',
        { jobs: running.map((job) => `${job.objectApiName} ${job.jobId ?? '(no id)'}`) },
      );
    }
    return running.map(({ objectApiName, jobId }) => ({
      objectApiName,
      ...(jobId ? { jobId } : {}),
    }));
  }

  /**
   * What a run of a sample of the whole org is handed to draw its plan or
   * take one up (`ForgeSampleStream`), and why it draws its own when a
   * simulation's plan was at hand:
   *
   * - a simulation draws its plan into the folder of its setup's plans
   *   (`dryRunPlanDirOf`), the last drawn for that setup, kept a day;
   * - a run takes up the plan of the last simulation of its setup while it
   *   is less than a day old, moved beside its journal before the executor
   *   has the run (`adoptSamplePlan`): it writes the ids its simulation said,
   *   and no other run takes them up. Otherwise it draws its own, beside its
   *   journal, and says why: the simulation's plan was a day old or more
   *   (`tooOld`), the last simulation of its case was set up otherwise
   *   (`setUpOtherwise`), its plan holds records of an object the run no
   *   longer reaches (`objectsNotReached`: a table emptied since is not one),
   *   or that simulation's plan is gone — taken up by a run already
   *   (`planGone`);
   * - a run that resumes another writes the plan its journal names, and
   *   draws none.
   *
   * A plan drawn is drawn against the target's data storage, read once as
   * the drawing starts, less the MB asked when fewer, room kept under each
   * record for what the target's automation that still runs creates under
   * it (`room`); a target that would not say its storage, and no MB asked,
   * refuses it (`SAMPLE_STORAGE_UNREAD`). The requests the source has left
   * are read before: past a tenth of them, the reading of the roots is
   * refused before an id is read. Both reads are of the run's requests.
   *
   * The dry runs' plans a day old or more go as a sample is simulated or
   * run, and as the panels open (`sweepSimulationPlans`): they hold a
   * production's ids.
   *
   * @throws Error when the window keeps no storage: the plan has nowhere to
   *   be kept, and nothing is read or written.
   */
  private async sampleOf(run: {
    graph: ForgeGraph;
    config: ForgeConfig;
    anonymizationRules: ForgeAnonymizationRules | undefined;
    readCeiling: number;
    dryRun: boolean;
    /** The run's journal, beside which its plan is kept; none on a simulation. */
    journalId?: string;
    resumes: boolean;
    /** Of a retry, the journal of the run it retries, whose plan it takes up while it is kept. */
    retried?: { journalId?: string };
    /** The case whose last simulation the run takes the plan of. */
    volumeCase: string;
    /** The target, as the user knows it. */
    target: string;
    lookup: RunLookups;
    /** What the target's automation that still runs creates under each record the run writes. */
    room: () => readonly Pick<RoomPerRecord, 'objectApiName' | 'bytes'>[];
    /** What was sent the target before the run's gate, as the gate counts it. */
    sentBefore?: () => number;
    /** The objects whose records the run's second pass writes again. */
    updatedAfterInsert?: readonly string[];
    onProgress: (progress: ForgeSamplingProgress) => void;
  }): Promise<SampleOfTheRun> {
    const { config } = run;
    const storagePath = this.runJournal?.storagePath;
    if (storagePath === undefined) throw new Error(SAMPLE_PLAN_UNKEPT_MESSAGE);
    const fingerprints = this.planFingerprintsOfRun(run);
    const [fingerprint] = fingerprints;
    const now = new Date();
    let keepAt: string;
    let plan: SamplePlan | undefined;
    let drawnAgain: SampleOfTheRun['drawnAgain'];
    let ofTheRunRetried = false;
    let adoptedFrom: string | undefined;
    const unlessGone = (err: unknown): undefined => {
      if (err instanceof SamplePlanError) return undefined;
      throw err;
    };
    if (run.dryRun || run.journalId === undefined) {
      keepAt = dryRunPlanDirOf(storagePath, fingerprint);
    } else if (run.retried && !run.resumes) {
      keepAt = runPlanDirOf(storagePath, run.journalId);
      // A retry writes the plan of the run it retries, copied, while that
      // run's journal keeps it: drawn again, it was fitted to the room the
      // first run had left, not to the plan it wrote part of. Gone with
      // that journal, it is drawn again with the same options, and said.
      const retriedJournalId = run.retried.journalId;
      const retried =
        retriedJournalId !== undefined
          ? await SamplePlan.open(runPlanDirOf(storagePath, retriedJournalId), {
              fingerprint: fingerprints,
            }).catch(unlessGone)
          : undefined;
      if (retried) {
        plan = await copySamplePlan(retried, storagePath, run.journalId);
        ofTheRunRetried = true;
      } else {
        drawnAgain = 'planGone';
      }
    } else {
      keepAt = runPlanDirOf(storagePath, run.journalId);
      if (!run.resumes) {
        const last = await lastDryRunPlan(storagePath, fingerprints, now);
        if (last instanceof SamplePlan) {
          const reached = holdsReachedAlone(last.manifest.sample, run.graph);
          if (reached) {
            plan = await adoptSamplePlan(last, storagePath, run.journalId).catch(unlessGone);
          }
          if (plan) adoptedFrom = last.dir;
          else drawnAgain = reached ? 'planTaken' : 'objectsNotReached';
        } else if (last === 'tooOld' || this.samplePlansSwept.has(fingerprint)) {
          drawnAgain = 'tooOld';
        } else {
          const simulated = this.sampleSimulations.get(run.volumeCase);
          if (simulated !== undefined) {
            drawnAgain = simulated === fingerprint ? 'planTaken' : 'setUpOtherwise';
          }
        }
      }
    }
    await this.sweepSamplePlansOf(storagePath, now);
    // Drawn, the plan reads the roots' ids only within a tenth of what the
    // source has left; a source that would not say is not held to it.
    let sourceRequestsLeft: number | undefined;
    if (!plan && !run.resumes) {
      const source = await this.readSourceApiBudget(config, run.lookup);
      if (!('unread' in source)) sourceRequestsLeft = source.remaining;
    }
    const withinMB = config.sample?.withinMB;
    const stream: ForgeSampleStream = {
      options: config.sample ?? {},
      budget: async () => {
        sentTheTarget(run.lookup);
        const storage = await this.readTargetDataStorage(config.targetOrgId);
        const unread = sampleStorageUnreadStopOf({
          storage,
          bounds: withinMB !== undefined ? { withinMB } : {},
          target: run.target,
        });
        if (unread) throw ForgeRunGateError.of(unread);
        // The target's daily requests and Bulk API batches hold the records
        // the sample writes as its gate holds them: read with the storage, or
        // the requests on their own when it could not be, as the gate reads
        // them.
        let requests: ApiBudget | { unread: string } | undefined;
        if ('unread' in storage) {
          sentTheTarget(run.lookup);
          requests = await this.readTargetApiBudget(config.targetOrgId);
        } else {
          requests = storage.dailyApiRequests;
        }
        const bulkBatches = 'unread' in storage ? undefined : storage.dailyBulkApiBatches;
        const terms = sampleBudgetTermsOf({
          storage,
          ...(withinMB !== undefined ? { withinMB } : {}),
          automation: run.room(),
          allowances: {
            ...(requests ? { requests } : {}),
            ...(bulkBatches ? { bulkBatches } : {}),
            ...(run.sentBefore ? { sentBefore: run.sentBefore() } : {}),
            ...(run.updatedAfterInsert ? { updatedAfterInsert: run.updatedAfterInsert } : {}),
          },
        });
        if (!terms) throw new Error('No budget of the sample could be read. Nothing was written.');
        return terms;
      },
      keepAt,
      fingerprint,
      ...(plan ? { plan } : {}),
      ...(sourceRequestsLeft !== undefined ? { sourceRequestsLeft } : {}),
      onProgress: run.onProgress,
    };
    return {
      stream,
      fingerprint,
      ...(drawnAgain ? { drawnAgain } : {}),
      ...(ofTheRunRetried ? { ofTheRunRetried: true as const } : {}),
      ...(adoptedFrom !== undefined ? { adoptedFrom } : {}),
    };
  }

  /**
   * Put the simulation's plan the run `journalId` took up back where it was
   * (`giveBackSamplePlan`); one that cannot go back is said in the log and
   * goes with the journal, the next run drawing its own.
   */
  private async giveThePlanBack(journalId: string, dir: string): Promise<void> {
    const storagePath = this.runJournal?.storagePath;
    if (storagePath === undefined) return;
    await giveBackSamplePlan(storagePath, journalId, dir).catch((err: unknown) => {
      logger.warn(
        `Forge sample: the plan of the simulation was not put back (${extractErrorMessage(err)})`,
      );
    });
  }

  /**
   * Remove the plans of samples and the roots that simulations kept a day or
   * more before `now`, as the panels open: they hold a production's ids,
   * kept no longer than a run may take them up. They went only as a sample
   * or a clone from a query was simulated or run, and a simulation no run
   * followed kept them on the machine for as long as none came. The plans
   * runs keep beside their journals are not among them: they go with the
   * journal. What cannot be removed is said in the log.
   */
  async sweepSimulationPlans(now: Date = new Date()): Promise<void> {
    const storagePath = this.runJournal?.storagePath;
    if (storagePath === undefined) return;
    await this.sweepSamplePlansOf(storagePath, now);
    await this.sweepRootPlansOf(storagePath, now);
  }

  /** Remove the simulations' roots a day old or more, each setup whose roots went noted with what they held. */
  private async sweepRootPlansOf(storagePath: string, now: Date): Promise<void> {
    await sweepRootPlans(storagePath, now, (setup, held) =>
      this.rootPlansSwept.set(setup, held),
    ).catch((err: unknown) => {
      // A sweep that went on past what it could not date or remove removed
      // the others: said so, where the log said nothing was swept.
      logger.warn(
        err instanceof RootPlanSweepError
          ? `Forge roots: the roots of past simulations were not all deleted: ${err.removed} ` +
              `deleted, ${err.left.length} left (${extractErrorMessage(err)})`
          : `Forge roots: the roots of past simulations were not deleted (${extractErrorMessage(err)})`,
      );
    });
  }

  /** Remove the simulations' plans of a sample a day old or more, each setup whose plan went noted. */
  private async sweepSamplePlansOf(storagePath: string, now: Date): Promise<void> {
    try {
      for (const name of await sweepSamplePlans(storagePath, now)) this.samplePlansSwept.add(name);
    } catch (err: unknown) {
      // The sweep went on past the plans it could not remove: those it did went all the same.
      if (err instanceof SamplePlanSweepError) {
        for (const name of err.removed) this.samplePlansSwept.add(name);
      }
      logger.warn(
        `Forge sample: the plans of past simulations were not all deleted (${extractErrorMessage(err)})`,
      );
    }
  }

  /** The last simulation of the case `volumeCase` drew a sample for the setup `fingerprint`. */
  private noteSampleSimulation(volumeCase: string, fingerprint: string): void {
    this.samplePlansSwept.delete(fingerprint);
    this.sampleSimulations.delete(volumeCase);
    this.sampleSimulations.set(volumeCase, fingerprint);
    for (const oldest of this.sampleSimulations.keys()) {
      if (this.sampleSimulations.size <= SAMPLE_SIMULATIONS_KEPT) break;
      this.sampleSimulations.delete(oldest);
    }
  }

  /**
   * What the executor hands every row it is about to write, before the first
   * goes (`ExecuteOptions.beforeWrite`): the run's gate on what it writes.
   *
   * Rows that take more data storage than the target has left are refused, and
   * so are rows whose requests — the checkpoint taken first and the read-backs
   * of the record types given among them — take more than the target has left
   * today: Forge's gate held no budget, and a clone into an org whose
   * integrations had spent the day's requests stopped part way through.
   * Past `sandforge.safety.confirmAboveRecords`, near what the target has
   * left, or when the target would not say what it has left, the user is
   * asked, with the records per object; the guard's large-volume warning goes
   * in that question, and in the log. So is a run whose records make the
   * target send emails past what it has left today, or that it did not say it
   * has left of, or that were not counted: what sends could not be read. What
   * is refused or declined throws, and the run stops with nothing written.
   *
   * A run asked to take a checkpoint of what it writes first (`checkpoint`)
   * is refused before its question when the checkpoint's scope is refused,
   * and is always asked: the checkpoint reads whole tables of the target, not
   * the run's rows, and the question says its cost. Once the question is
   * answered, the checkpoint is taken — before the mute's lease, which the
   * run takes once this gate returns — and a take refused or failed refuses
   * the run, a Stop during it stops it: nothing written either way.
   *
   * A clone of the whole org (`run.wholeOrg`) is held to the same gate, in
   * the order its checks read the orgs: the objects it reads whole past the
   * bound of such a read, before any limit is read (`READ_BOUND_EXCEEDED`);
   * its records, its emails at the size of their text, against the data
   * storage; its files against the file storage from the same answer,
   * refused past it and when either org could not say (`FILES_UNREAD`,
   * `FILE_STORAGE_UNREAD`), as the file copier of any run refuses them; then
   * the source's daily requests, read of the source, priced with the
   * target's requests — its writes as Bulk API jobs — and the target's Bulk
   * API batches in one budget (`forgeWriteBudgetOf`). It is always asked,
   * whatever the setting, its question saying what else it takes and does
   * (`WriteConfirmation.wholeOrg`). Its dry run stops at the gate once those
   * are read (`wholeOrgDryRunOf`), nothing asked or written.
   *
   * @param run.lookup - The requests made for the run besides the executor's:
   *   the read of the target's limits is one of them, and of the source's.
   * @param run.updatedAfterInsert - The objects whose rows the run writes a
   *   second time, counted among its requests.
   * @param run.onConfirmed - Called once a person confirmed the run.
   */
  private writeGate(run: {
    guard: ProductionGuard;
    targetOrgId: string;
    /**
     * The run's operation, which its audit entry ends: let through, what it
     * is about to write is noted under it for a gate of the same target.
     */
    operationId: string;
    /** The run's journal, which a removal from a terminal knows it by; absent when it keeps none. */
    journalId: string | undefined;
    org: string;
    /** The source, as the user knows it: named by the question of a clone from records. */
    source: string;
    orgTier: SafetyTier;
    lookup: RunLookups;
    /** The emails the target's flows send per record inserted, from the automation read before the run. */
    emailsPerInsert: () => readonly ForgeEmailsPerInsert[];
    /**
     * That automation, or why it could not be read: what of it was not read
     * sends emails that are not counted. Absent when it was not read.
     */
    automation: () => TargetAutomationRead | undefined;
    /**
     * Per object, the rows of a call the run it resumes had under way that the
     * target may hold already (`InFlightReconciliation.uncertain`): written
     * only once the user says so, each may then be there twice.
     */
    mayBeInTarget?: ReturnType<typeof uncertainWithRuns>;
    /**
     * Of those rows, the ones of a Bulk API job the org has not ended, with
     * the job as the org says it (`InFlightReconciliation.underway`): the
     * question names the job and when to resume again.
     */
    jobsUnderway?: readonly InFlightJobUnderway[];
    /** Where the key file of those rows is to be put back, for their records to be recognized: see `keyMissingWords`. */
    keyMissing?: string;
    /** What of the run it takes up it says before it writes, and of what the source org did not say. */
    takenUp?: () => takingUp.AnonymizationTakenUp['ask'];
    /** What the last simulation of the run's case counted to write, when this window ran one. */
    simulated?: SimulatedWrite;
    /** Looks for the last clone that copied the same rows, its copies still in the target (`earlierClonesOf`). */
    again?: (boundary: ForgeWriteBoundary) => Promise<EarlierCopies | undefined>;
    /** Told, on a simulation, what it would write, measured as the run's rows are. */
    onSimulated?: (plan: WritePlan) => void;
    updatedAfterInsert: () => string[];
    /** The checkpoint the run takes of what it writes before its first write; absent when not asked. */
    checkpoint?: WriteGateCheckpoint;
    /** What the read of whether the target delivers its emails sent: counted with the run's. */
    deliverability: () => number | undefined;
    /** What the lease of the mute the run holds while it writes sends (`muteLeaseRequests`). */
    mute?: number;
    /**
     * Told the rows and what they come to, once the gate has them, before it
     * counts or asks anything: answers what still runs as they go in — what
     * the checkpoint holds the creations of — and what the lease of the mute
     * planned again for them sends, in place of `checkpoint.ask.running` and
     * `mute`, made from the graph before a row was read. Asks, of a run
     * whose question on what the target runs waited for its rows; declined,
     * it throws as the gate's own question does.
     */
    atTheRows?: (
      boundary: ForgeWriteBoundary,
      plan: WritePlan,
    ) => Promise<{ running: Pick<StillRunning<unknown>, 'firing'>; mute: number }>;
    /**
     * What was sent the target to prepare the run, read as the gate prices it
     * — the reads of its limits by the gate among it: priced with its writes
     * (`forgeRequestPartsOf`).
     */
    sentBefore?: () => number;
    /** Of a clone of the whole org, what it brings its gate besides; absent for any other run. */
    wholeOrg?: WholeOrgRun;
    /**
     * What the target's automation that still runs creates under one record
     * of each object the run writes (`automationRoomOf`): counted with its
     * records against the data storage, as a sample counts it. A flow no
     * mute reaches, opening a task under each contact, took 2.34 MB a gate
     * that counted the records alone let through into a target with 5 MB
     * left.
     */
    automationRoom?: () => readonly { objectApiName: string; bytes: number }[];
    /**
     * Of a sample of the whole org, told what its plan drew as the gate is
     * reached: returns it as the run says it — why it drew its own when a
     * simulation's was at hand.
     */
    sampled?: (report: WholeOrgSample) => WholeOrgSample;
    /**
     * Of a clone of every record of the whole org whose records take more
     * data storage than the target has left, told what a sample of it may
     * take of the same storage: the offer the refusal goes with.
     */
    onSampleOffer?: (offer: WholeOrgSampleBudget) => void;
    onConfirmed: () => void;
  }): (boundary: ForgeWriteBoundary) => Promise<Omit<ForgeWriteGateAnswer, 'lease'>> {
    const first = run.checkpoint;
    /**
     * The checkpoint's ask, given the objects the rows are of: every one the
     * run writes, and what still runs as they go in, once the rows say it.
     */
    const askOf = (
      plan: WritePlan,
      rows?: { running: Pick<StillRunning<unknown>, 'firing'> },
    ): BeforeRunAsk | undefined =>
      first && {
        ...first.ask,
        ...(rows ? { running: rows.running } : {}),
        written: plan.objects.filter(({ rows: count }) => count > 0).map((o) => o.objectApiName),
      };
    return async (boundary) => {
      const whole = run.wholeOrg;
      const measures = boundary.wholeOrg;
      // What a clone of the whole org measured of both orgs is what its gate
      // weighs it on: reached without it, the gate writes nothing rather than
      // let it through as a run of a few tables.
      if (whole && !measures) {
        throw new Error(
          'A clone of the whole org reached its write gate without what it measured of both ' +
            'orgs, which its gate weighs it on. Nothing was written.',
        );
      }
      // What a sample's plan drew, as the run says it.
      const sample = measures?.sample
        ? (run.sampled?.(measures.sample.report) ?? measures.sample.report)
        : undefined;
      // The dry run of a clone of the whole org stops here, once counted:
      // what it would insert of each object, what it takes of both orgs and
      // every refusal its run would meet, read from their limits alone — past
      // the counts, only what they cannot tell is read, nothing asked or
      // written.
      if (boundary.dryRun && whole && measures) {
        const { sentBefore } = run;
        const simulated = wholeOrgWritePlanOf(boundary.objects, measures);
        run.onSimulated?.(simulated);
        await run.again?.(boundary);
        const rows = await run.atTheRows?.(boundary, simulated);
        const deliverability = run.deliverability();
        const ask = askOf(simulated, rows);
        let checkpoint: RunCheckpointEstimate | undefined;
        if (first && ask && this.beforeRunCheckpoints && simulated.totalRows > 0) {
          checkpoint = await this.beforeRunCheckpoints.scope(ask, first.own).then(
            (estimate) => {
              first.onEstimate(estimate);
              return estimate;
            },
            (err: unknown) => {
              logger.warn(`Forge simulation: ${beforeRunFailedWords(err)}`);
              return undefined;
            },
          );
        }
        const dry = await wholeOrgDryRunOf({
          objects: boundary.objects,
          measures,
          graph: whole.graph,
          anonymizePII: whole.anonymizePII,
          updatedAfterInsert: run.updatedAfterInsert(),
          ...(checkpoint ? { checkpoint } : {}),
          ...(boundary.readBack !== undefined ? { readBack: boundary.readBack } : {}),
          ...((rows?.mute ?? run.mute) !== undefined ? { mute: rows?.mute ?? run.mute } : {}),
          ...(deliverability !== undefined ? { deliverability } : {}),
          mayBlock: this.targetGaps?.mayBlock(run.targetOrgId),
          // What was sent the target before, as its run's gate prices it.
          ...(sentBefore ? { sentBefore: () => ({ target: sentBefore() }) } : {}),
          target: {
            org: run.org,
            limits: limitsOfOrg(
              this.limitsTransportOf(run.targetOrgId, () => sentTheTarget(run.lookup)),
              run.targetOrgId,
            ),
          },
          source: {
            org: whole.source,
            limits: this.limitsTransportOf(whole.sourceOrgId, () => {
              run.lookup.requests++;
            }),
          },
          ...(sample ? { sample } : {}),
          ...(run.automationRoom ? { automation: run.automationRoom() } : {}),
        });
        // Every record past the data storage the target has left, what its
        // automation creates under them counted: a sample that fits is
        // offered instead.
        if (!sample && dry.storage.verdict === 'exceeds') {
          const offer = sampleBudgetTermsOf({ storage: dry.storage });
          if (offer) run.onSampleOffer?.(offer.budget);
        }
        logger.info('Forge write gate: the dry run of a clone of the whole org', {
          records: dry.totalRows,
          objects: dry.wouldInsert.length,
          targetRequests: dry.targetRequests.estimate,
          sourceRequests: dry.sourceRequests.estimate,
          ...(dry.bulkBatches ? { bulkBatches: dry.bulkBatches.estimate } : {}),
          wouldBeRefused: dry.wouldBeRefused.map((stop) => stop.code),
        });
        throw new WholeOrgDryRunStop(dry);
      }
      // A simulation writes nothing to hold back: what it would write is kept
      // for the run of its case that follows. Asked for the checkpoint first,
      // it says what that would hold and cost, and the refusal a real run
      // would meet; nothing is taken.
      if (boundary.dryRun) {
        const simulated = writePlanOf(boundary.objects);
        run.onSimulated?.(simulated);
        await run.again?.(boundary);
        const ask = askOf(simulated, await run.atTheRows?.(boundary, simulated));
        if (first && ask && this.beforeRunCheckpoints && simulated.totalRows > 0) {
          await this.beforeRunCheckpoints.scope(ask, first.own).then(first.onEstimate, (err) => {
            logger.warn(`Forge simulation: ${beforeRunFailedWords(err)}`);
          });
        }
        return {};
      }
      // What a clone of the whole org reads whole past the bound of such a
      // read is refused before anything else is read: read so, the run
      // would write part of it. Nobody declined anything, and no read of the
      // limits is spent on it.
      const overBound = measures ? readBoundStopOf(measures.readWholeOver) : undefined;
      if (overBound) throw ForgeRunGateError.of(overBound);
      // Its emails take the size of their text, which no count says.
      const plan = measures
        ? wholeOrgWritePlanOf(boundary.objects, measures)
        : writePlanOf(boundary.objects);
      const rows = await run.atTheRows?.(boundary, plan);
      const [emailsPerInsert, automation] = [run.emailsPerInsert(), run.automation()];
      const deliverability = run.deliverability();
      const leaseRequests = rows?.mute ?? run.mute;
      if (plan.totalRows === 0) return {};
      const earlierCopies = await run.again?.(boundary);
      sentTheTarget(run.lookup);
      const limits = await this.readTargetDataStorage(run.targetOrgId);
      // What the target's automation that still runs creates under them,
      // counted with them, whatever the run clones: a clone from records
      // counted the records alone, a task a flow opens under each contact
      // left out.
      const storage = storageCheckOf(
        plan,
        limits,
        run.automationRoom ? automationBytesOf(plan, run.automationRoom()) : 0,
      );
      // A sample is held to what the target has left now by the terms it was
      // fitted to: drawn against more room than there is, it is refused for
      // its storage and simulated again, never cut short. A target that
      // would not say, with nothing else bounding it, holds it to nothing.
      if (sample) {
        const stop = sampleGateStopOf({ sample, storage: limits, target: run.org });
        if (stop) throw ForgeRunGateError.of(stop);
      }
      const threshold = this.confirmAboveRecords();
      const aboveRecords = threshold > 0 && plan.totalRows > threshold ? threshold : undefined;
      const line = largeVolumeThreshold(run.orgTier);
      const largeVolume = line !== undefined && plan.totalRows > line ? line : undefined;
      logger.info('Forge write gate', {
        records: plan.totalRows,
        objects: Object.fromEntries(
          plan.objects.slice(0, 20).map((object) => [object.objectApiName, object.rows]),
        ),
        storageEstimateMB: formatMB(storage.estimateMB),
        ...(storage.verdict === 'unread'
          ? { storageUnread: storage.unread }
          : { storageRemainingMB: storage.remainingMB, storageMaxMB: storage.maxMB }),
        storage: storage.verdict,
      });
      const refusal = storageRefusal(storage, run.org);
      if (refusal && storage.verdict === 'exceeds') {
        // Every record of the whole org past it: a sample that fits is offered.
        if (whole && !sample && !('unread' in limits)) {
          const offer = sampleBudgetTermsOf({ storage: limits });
          if (offer) run.onSampleOffer?.(offer.budget);
        }
        // Of a clone from records, fewer of its roots, each with what its
        // clone copies: never fewer records per object, which kept every
        // root and some of its records.
        const fewerRoots =
          boundary.roots && !whole ? rootsStorageStop(storage, run.org, boundary.roots) : undefined;
        if (fewerRoots) throw ForgeRunGateError.of(fewerRoots);
        throw new ForgeRunGateError(
          'STORAGE_EXCEEDED',
          `${refusal} Nothing was written.`,
          storageStopOf(storage),
        );
      }
      if (storage.verdict === 'near') {
        logger.warn(
          'Forge write gate: the records take more than 80 % of the data storage the target has left',
        );
      } else if (storage.verdict === 'unread') {
        logger.warn('Forge write gate: the data storage the target has left could not be read');
      }
      if (largeVolume !== undefined) {
        logger.warn(`Forge write gate: more than ${largeVolume} records, a large volume`);
      }
      // The files of a clone of the whole org, against the file storage the
      // same answer gave: refused past it, and when either org could not say.
      const files = measures ? wholeOrgFilesOf(measures.files, limits, run.org) : undefined;
      if (files?.stop) throw ForgeRunGateError.of(files.stop);
      // The requests the rows take of what the target has left today, read
      // with its storage, or on their own when the storage could not be. The
      // checkpoint asked first is scoped here, from the rows the run is about
      // to write and what still runs as it writes them, reading no record,
      // and counted among them; refused, it refuses the run before its
      // question, nothing taken.
      let budget: ApiBudget | { unread: string } | undefined;
      if ('unread' in limits) {
        sentTheTarget(run.lookup);
        budget = await this.readTargetApiBudget(run.targetOrgId);
      } else {
        budget = limits.dailyApiRequests;
      }
      const ask = askOf(plan, rows);
      let estimate: RunCheckpointEstimate | undefined;
      if (first && ask) {
        const checkpoints = this.beforeRunCheckpoints;
        if (!checkpoints) {
          throw new ForgeRunGateError(
            CHECKPOINT_REFUSED,
            beforeRunFailedWords(
              new Error("SandForge's checkpoints are not set up in this window"),
            ),
          );
        }
        estimate = await checkpoints.scope(ask, first.own).catch((err: unknown) => {
          throw new ForgeRunGateError(CHECKPOINT_REFUSED, beforeRunFailedWords(err));
        });
      }
      // The source's daily requests, which a clone of the whole org's reads
      // take, read of the source: often a production org, whose integrations
      // draw on the same requests.
      const sourceBudget = whole ? await this.readSourceApiBudget(whole, run.lookup) : undefined;
      const requests = forgeWriteBudgetOf({
        plan,
        updatedAfterInsert: run.updatedAfterInsert(),
        ...(boundary.readBack !== undefined ? { readBack: boundary.readBack } : {}),
        ...(boundary.writeReads !== undefined ? { writeReads: boundary.writeReads } : {}),
        ...(boundary.fileRequests !== undefined ? { fileRequests: boundary.fileRequests } : {}),
        ...(estimate ? { checkpoint: estimate } : {}),
        ...(leaseRequests !== undefined ? { mute: leaseRequests } : {}),
        ...(deliverability !== undefined ? { deliverability } : {}),
        ...(run.sentBefore ? { sentBefore: run.sentBefore() } : {}),
        mayBlock: this.targetGaps?.mayBlock(run.targetOrgId),
        budget,
        target: run.org,
        ...(whole && measures
          ? {
              wholeOrg: {
                measures,
                bulkBatches: 'unread' in limits ? limits : limits.dailyBulkApiBatches,
                sourceBudget,
                source: whole.source,
              },
            }
          : {}),
      });
      logger.info('Forge write gate: API requests', {
        estimate: requests.api.estimate,
        verdict: requests.api.verdict,
        ...(requests.api.verdict === 'unread'
          ? { unread: requests.api.unread }
          : { remaining: requests.api.remaining, max: requests.api.max }),
        ...(requests.api.parts ? { parts: requests.api.parts } : {}),
      });
      if (requests.stop) throw ForgeRunGateError.of(requests.stop);
      const allowed = allowanceAnswerOf(requests.api);
      const wholeOrgQuestion =
        whole && measures && requests.wholeOrg
          ? wholeOrgConfirmationOf({
              run: whole,
              measures,
              plan,
              budget: { api: requests.api, wholeOrg: requests.wholeOrg },
              ...(files?.files ? { files: files.files } : {}),
              ...(sample ? { sample, now: Date.now() } : {}),
            })
          : undefined;
      if (wholeOrgQuestion) {
        logger.info('Forge write gate: a clone of the whole org', {
          sourceRequests: requests.wholeOrg?.source.estimate,
          sourceApi: requests.wholeOrg?.source.verdict,
          jobs: wholeOrgQuestion.bulk?.jobs ?? 0,
          ...(requests.wholeOrg?.bulkBatches
            ? { bulkBatches: requests.wholeOrg.bulkBatches.estimate }
            : {}),
          durationSeconds: Math.round(wholeOrgQuestion.durationSeconds),
          managedPackages: wholeOrgQuestion.managedPackages?.length ?? 0,
          personalAsIs: wholeOrgQuestion.personalAsIs?.length ?? 0,
        });
      }
      // The checkpoint asked first, taken once the rows may be written: after
      // the question, as close to the first write as the answer lets it, and
      // before the lease the run takes once this gate returns. A take refused
      // or failed refuses the run; the run's Stop during it stops the run as
      // the executor's abort does, nothing of the take kept.
      const takeFirst = async (): Promise<void> => {
        const checkpoints = this.beforeRunCheckpoints;
        if (!first || !ask || !estimate || !checkpoints) return;
        const planned = estimate;
        const took = await takeCheckpointFirst(() =>
          checkpoints.take(ask, first.own, {
            planned,
            signal: first.signal,
            onProgress: ({ percentage }) => first.onProgress?.(percentage),
          }),
        );
        if ('stop' in took) {
          if (took.stop.code === CHECKPOINT_REFUSED) {
            throw ForgeRunGateError.of({ ...took.stop, code: CHECKPOINT_REFUSED });
          }
          throw Object.assign(new Error(took.stop.message), { name: 'ForgeAbortedError' });
        }
        first.onTaken(took.checkpoint);
      };
      // Let through, what it is about to write is noted for a gate of the
      // same target to take off until the run's entry ends it: two runs into
      // one org at once did not see each other. Its end is weighed as this
      // gate weighs each record, a person account at 4 KB.
      const begin = (): void =>
        noteRunBegun(
          {
            action: 'forge_execute',
            orgId: run.targetOrgId,
            operationId: run.operationId,
            keptAs: run.journalId,
          },
          { mb: storage.estimateMB, rowBytes: rowBytesOf(plan) },
        );
      // The emails the target's flows send as these records go in, against
      // what it has left today: read only when they send some. Past it, a
      // record whose flow fails in the save is refused; the user is asked. A
      // Developer Edition's email alerts count against its single emails too.
      const overEmails: NonNullable<WriteConfirmation['emails']> = [];
      // A limit the target would not say what it has left of is asked about,
      // as storage it would not say is: dropped, it was said nowhere, and the
      // records whose flows fail past it were refused one by one.
      const unreadEmails: NonNullable<WriteConfirmation['emailsUnread']> = [];
      if (emailsPerInsert.length > 0) {
        sentTheTarget(run.lookup);
        for (const check of countedEmailChecksOf(
          plan,
          emailsPerInsert,
          await this.readTargetEmailLimits(run.targetOrgId),
        )) {
          if (check.verdict === 'exceeds') overEmails.push(overEmailOf(check));
          else if (check.verdict === 'unread') unreadEmails.push(unreadEmailOf(check));
        }
        if (unreadEmails.length > 0) {
          logger.warn('Forge write gate: a daily email limit of the target could not be read', {
            limits: unreadEmails.map(({ limit, emails }) => ({ limit, emails })),
          });
        }
        if (overEmails.length > 0) {
          logger.warn('Forge write gate: the records take the target past a daily email limit', {
            limits: overEmails.map(({ limit, emails, remaining }) => ({
              limit,
              emails,
              remaining,
            })),
          });
        }
      }
      // What sends emails and could not be read was counted as sending
      // nothing, and the run asked nothing of it: it is asked, as a Sync and
      // an Autopilot run ask. A flow a package installed is never read, so
      // every target whose package runs one on an object written meets it.
      const uncounted =
        automation === undefined
          ? undefined
          : 'automation' in automation
            ? emailsUncountedOf(automation.automation, insertsOf(plan))
            : `the target's automation: ${automation.unread}`;
      if (uncounted !== undefined) {
        logger.warn(
          'Forge write gate: what of the target sends emails could not all be read, and its emails were not counted',
        );
      }
      const uncertain = (run.mayBeInTarget ?? []).filter(({ rows }) => rows > 0);
      // What the last simulation of the case counted, beside what the run
      // is about to write: far past it, the run is asked about whatever its
      // volume. A clone whose dry run said 37 records wrote 34 216.
      const simulated = run.simulated
        ? confirmationSimulatedOf(run.simulated, plan.totalRows)
        : undefined;
      if (simulated?.farAbove) {
        logger.warn('Forge write gate: far more records than the last simulation of the case', {
          records: plan.totalRows,
          simulated: simulated.total,
        });
      }
      const takenUp = run.takenUp?.();
      if (
        aboveRecords === undefined &&
        storage.verdict === 'fits' &&
        overEmails.length === 0 &&
        unreadEmails.length === 0 &&
        uncounted === undefined &&
        uncertain.length === 0 &&
        takenUp === undefined &&
        simulated?.farAbove !== true &&
        earlierCopies?.asked !== true &&
        !requests.asks
      ) {
        await takeFirst();
        begin();
        return allowed;
      }
      const answer = await run.guard.confirmRun({
        stage: 'write',
        // A clone from records opens its question on its roots, and where
        // they came from: the simulation's, read at 14:02.
        ...(boundary.roots ? { roots: { ...boundary.roots, source: run.source } } : {}),
        org: run.org,
        orgTier: run.orgTier,
        objects: plan.objects.map(({ objectApiName, rows }) => ({ objectApiName, rows })),
        total: plan.totalRows,
        ...(aboveRecords !== undefined ? { aboveRecords } : {}),
        ...(largeVolume !== undefined ? { largeVolume } : {}),
        storage: confirmationStorageOf(storage),
        ...(plan.leftOut ? { leftOut: plan.leftOut } : {}),
        ...(boundary.objects.some((object) => object.counted) ? { counted: true as const } : {}),
        ...(overEmails.length > 0 ? { emails: overEmails } : {}),
        ...(unreadEmails.length > 0 ? { emailsUnread: unreadEmails } : {}),
        ...(uncounted !== undefined ? { emailsUncounted: uncounted } : {}),
        ...pricesForLinesOf(plan),
        ...missingParentsOf(plan),
        ...rolesMayBeOf(plan),
        ...(uncertain.length > 0 ? { mayBeInTarget: uncertain } : {}),
        ...(uncertain.length > 0 && run.jobsUnderway && run.jobsUnderway.length > 0
          ? { jobsUnderway: jobsUnderwayOf(run.jobsUnderway) }
          : {}),
        ...(uncertain.length > 0 && run.keyMissing !== undefined
          ? { keyMissing: run.keyMissing }
          : {}),
        ...takenUp,
        ...(boundary.capped ? { capped: boundary.capped } : {}),
        ...(simulated ? { simulated } : {}),
        ...(earlierCopies ? { earlierCopies } : {}),
        // A clone of the whole org says the target's requests among its own
        // lines, whatever is left of them.
        ...(wholeOrgQuestion
          ? {
              wholeOrg: wholeOrgQuestion,
              ...(requests.confirmation.checkpoint
                ? { checkpoint: requests.confirmation.checkpoint }
                : {}),
            }
          : requests.confirmation),
      });
      if (answer === 'confirmed') {
        run.onConfirmed();
        await takeFirst();
        begin();
        return allowed;
      }
      throw answer === 'declined'
        ? new ForgeRunGateError(
            'WRITE_DECLINED',
            'Forge execution was cancelled before it wrote the records it had read. ' +
              'Nothing was written.',
          )
        : new ForgeRunGateError(
            'CONFIRMATION_UNAVAILABLE',
            'Forge execution needed a confirmation before it wrote the records it had read, ' +
              'and there was no one to ask. Nothing was written.',
          );
    };
  }

  /**
   * Build the source -> target RecordType table the executor translates
   * `RecordTypeId` with, the way the command-line clone does: active record
   * types of both orgs, matched by object, namespace and DeveloperName.
   *
   * A failure here does not stop the run. It is logged, and the clone proceeds
   * as it did before the table existed — records keep the source Id — rather
   * than refusing a clone whose objects may carry no record type at all. The
   * lookup is bounded: a hung org falls back the same way after
   * {@link RECORD_TYPES_TIMEOUT_MS}, and an Abort returns at once so the
   * caller can refuse the run without waiting for the org to answer.
   *
   * @param sent - Counts each request the lookup sends: calls of the run too.
   */
  private async loadRecordTypeMappings(
    config: ForgeConfig,
    signal: AbortSignal,
    sent: RunLookups,
  ): Promise<RecordTypeMapping[] | undefined> {
    let onAbort: () => void = () => {};
    const aborted = new Promise<undefined>((resolve) => {
      onAbort = () => resolve(undefined);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const lookup = new TimeoutManager(RECORD_TYPES_TIMEOUT_MS).withTimeout(
        'forge:record-types',
        () => this.readRecordTypeMappings(config, sent),
      );
      return await Promise.race([lookup, aborted]);
    } catch (err: unknown) {
      logger.warn(
        `[forge] Record types could not be read from both orgs (${extractErrorMessage(err)}); ` +
          `cloned records keep their source RecordTypeId.`,
      );
      return undefined;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  /** Both orgs' record types, matched, each request sent counted in `sent`, the target's apart. */
  private async readRecordTypeMappings(
    config: ForgeConfig,
    sent: RunLookups,
  ): Promise<RecordTypeMapping[]> {
    const [sourceTypes, targetTypes] = await Promise.all(
      [config.sourceOrgId, config.targetOrgId].map(async (orgId) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        const count = (): void => {
          if (orgId === config.targetOrgId) sentTheTarget(sent);
          else sent.requests++;
        };
        const { records } = await queryAllPages<Record<string, unknown>>(
          {
            query: async (q) => {
              count();
              return conn.query<Record<string, unknown>>(q);
            },
            queryMore: async (url) => {
              count();
              return conn.queryMore<Record<string, unknown>>(url);
            },
          },
          RECORD_TYPES_SOQL,
        );
        return parseRecordTypeRows(records);
      }),
    );
    // A package's record type the target holds only under another namespace
    // is left unmapped, as any other the target lacks, and says why.
    for (const mismatch of namespaceMismatches(sourceTypes, targetTypes)) {
      logger.warn(`[forge] ${namespaceMismatchWarning(mismatch)}`);
    }
    return new RecordTypeMapper().buildMapping(sourceTypes, targetTypes);
  }

  /**
   * List the saved templates the Template tab can apply.
   *
   * Each entry is read back through the template schema first. The workspace
   * file is meant to be committed and edited by hand, and another version of
   * SandForge may have written it: an entry that no longer reads as a template
   * is left out of the list, not handed to a form that would run it. It stays
   * in the file — the next save writes it back untouched.
   */
  private async handleTemplatesList(msg: InboundRequest): Promise<void> {
    const { templates, importNotMerged } = await this.loadTemplates();
    const response = buildResponse(this.deps, msg, 'forge:templates:list:response', {
      templates: templates.filter((t) => forgeTemplateSchema.safeParse(t).success),
      ...(importNotMerged === undefined ? {} : { importNotMerged }),
    });
    this.deps.broker.postToWebview(response);
  }

  private async handleSaveTemplate(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(
      saveTemplatePayloadSchema,
      msg,
      'forge:templates:save:error',
      this.deps,
    );
    if (!parsed) return;
    const { template } = parsed;
    // A write that fails — a read-only workspace, a full disk — used to throw
    // past the router, which logs it and answers nothing: the panel waited out
    // its timeout for a template that was never saved.
    try {
      const templates = [
        template,
        ...(await this.loadTemplates()).templates.filter((t) => t.id !== template.id),
      ];
      await this.saveTemplates(templates);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'forge:templates:save', 'forge:templates:save:error', msg, err);
      return;
    }
    const response = buildResponse(this.deps, msg, 'forge:templates:save:response', {
      success: true,
    });
    this.deps.broker.postToWebview(response);
  }

  private async handleDeleteTemplate(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(
      deleteTemplatePayloadSchema,
      msg,
      'forge:templates:delete:error',
      this.deps,
    );
    if (!parsed) return;
    const { templateId } = parsed;
    try {
      const templates = (await this.loadTemplates()).templates.filter((t) => t.id !== templateId);
      await this.saveTemplates(templates);
    } catch (err: unknown) {
      sendHandlerError(
        this.deps,
        'forge:templates:delete',
        'forge:templates:delete:error',
        msg,
        err,
      );
      return;
    }
    const response = buildResponse(this.deps, msg, 'forge:templates:delete:response', {
      success: true,
    });
    this.deps.broker.postToWebview(response);
  }

  private async handleHistoryList(msg: InboundRequest): Promise<void> {
    await this.keepRunsLeftOver();
    const kept = this.loadHistory();
    // The runs that can be taken up where they stopped say so.
    const resumable = await this.resumableRuns(kept);
    let plans: ForgeRemovalPlan[] = [];
    try {
      plans = (await this.removalPlans?.list()) ?? [];
    } catch (err: unknown) {
      logger.warn(`Forge removal plans could not be read: ${extractErrorMessage(err)}`);
    }
    // The runs whose ids are in a journal that is gone say so, and offer
    // nothing that needs them.
    const present = await this.journalsPresent([
      ...kept.flatMap((entry) =>
        entry.remapInJournal && entry.journalId ? [entry.journalId] : [],
      ),
      ...plans.flatMap((plan) => (plan.inJournal ? [plan.inJournal.journalId] : [])),
    ]);
    const history = kept.map((entry) => ({
      ...entry,
      ...(resumable.has(entry.forgeId) ? { resumable: true as const } : {}),
      ...(entry.remapInJournal && !(entry.journalId && present.has(entry.journalId))
        ? { journalGone: true as const }
        : {}),
    }));
    // The runs the history dropped whose records are still to remove: listed
    // apart, as older runs, from the plans kept of them.
    const listed = new Set(history.map((entry) => entry.forgeId));
    const olderRuns = plans
      .filter((plan) => !listed.has(plan.forgeId) && forgeRemovalPlanHasLeft(plan))
      .map((plan) =>
        plan.inJournal && !present.has(plan.inJournal.journalId)
          ? { ...plan, journalGone: true as const }
          : plan,
      );
    await this.dropJournalsNoLongerNamed(kept, plans);
    const response = buildResponse(this.deps, msg, 'forge:history:list:response', {
      history,
      ...(olderRuns.length > 0 ? { olderRuns } : {}),
    });
    this.deps.broker.postToWebview(response);
  }

  /**
   * Remove from its target org the records a past run created, as its history
   * entry names them — never what the request names: the request says which
   * run, the history says what it created, and what earlier removals of it
   * left. A removal that kept some of them, or had some refused, is followed
   * by one of what it left.
   *
   * Refused before anything is read when the entry is gone, was recorded
   * before runs kept what they created, created nothing, had its records all
   * removed already, or is being removed now. Then Production Guard judges the
   * delete — a production org is refused, a missing guard refuses too — and
   * the removal runs on the background registry, listed in Live Operations,
   * where Cancel stops it before its next call to the org — but for giving
   * back a status it set to Draft for a delete, and reading what it left on
   * the records it leaves. The audit trail records it whatever the outcome,
   * and the entry is marked once records went, so the removal is not offered
   * again once none is left.
   *
   * Asked with a sweep, the removal makes one around the run's records
   * (`sweepOfRemoval`): what the target's automation made for the run, as
   * its user, tied to the run's records — what came late or is tied to
   * nothing only when asked too (`sweepLate`, `sweepUntied`). A sweep needs
   * the run's id map, which only the history holds: one asked of a run the
   * history dropped is refused. Asked of a run whose records were all
   * removed already, the sweep runs alone.
   *
   * Asked `again`, the removal takes every record the run created rather
   * than what its removals left: an undo of a checkpoint's rewind brought
   * back what a removal had found gone, and the run, marked as having none
   * left, was refused as removed already. Each is read before it is deleted,
   * as ever, and the undo dated them anew: they are kept as changed since
   * the run unless `includeChanged`.
   *
   * Asked `includeChanged` of a run none of whose own records is left, that
   * kept the user it wrote as and whose last removal kept or had refused
   * records all the same, the removal reads again the sets the target's
   * duplicate rules made of the run's records and takes them
   * (`setsMayBeLeft`), as the command line's `--remove --include-changed`
   * does: those are what no plan names.
   */
  private async handleUndo(msg: InboundRequest): Promise<void> {
    const held: { lock?: { release(): void } } = {};
    try {
      await this.undoUnderItsLock(msg, held);
    } finally {
      held.lock?.release();
    }
  }

  /**
   * {@link handleUndo}, the lock of the run's journal kept in `held` once
   * taken, as a removal's: a run of this window, another or the command line
   * that would take the journal up while the removal deletes what it wrote
   * is refused, the removal named. It read the lock and took none: a resume
   * started meanwhile went on writing under it.
   */
  private async undoUnderItsLock(
    msg: InboundRequest,
    held: { lock?: { release(): void } },
  ): Promise<void> {
    const parsed = parsePayload(undoPayloadSchema, msg, 'forge:undo:error', this.deps);
    if (!parsed) return;
    const { forgeId } = parsed;
    const includeChanged = parsed.includeChanged === true;
    const sweep = parsed.sweep === true;
    const again = parsed.again === true;
    const muteAutomation = parsed.muteAutomation === true;
    // Asked with the sweep: what it lists as made late, or tied to nothing of the run, goes too.
    const sweepLate = sweep && parsed.sweepLate === true;
    const sweepUntied = sweep && parsed.sweepUntied === true;
    const refuse = (message: string, code: string, facts?: ForgeUndoRefusalFacts): void =>
      this.refuseUndo(msg, message, code, facts);

    let entry = this.loadHistory().find((e) => e.forgeId === forgeId);
    // The rows it got no answer for, as it is asked: those its calls are read
    // back for leave its entry below.
    const unanswered = entry ? forgeRunRowsUnanswered(entry) : 0;
    // A run the history no longer lists is taken back from the plan kept of
    // it: the history keeps twenty runs, and the twenty-first could no longer
    // be removed from the panel.
    let kept = entry ? undefined : await this.keptRemovalPlan(forgeId);
    // The insert calls the run had under way when it stopped, their answer
    // never kept, are looked for in the target before the removal is planned,
    // as the command line's `--remove` and the panel's resume look for them:
    // removed from what its journal named alone, a run whose window closed
    // during a call left that call's records in the target.
    let reconciled: InFlightReconciliation | undefined;
    /** What looking for the calls under way read of the journal, said with the removal. */
    let lookedFor: { callsNotLookedFor?: number; journalRead?: true } = {};
    let callsFound: Pick<RunToRemove, 'callsFound'> = {};
    const target = entry?.targetOrgId ?? kept?.targetOrgId;
    const journalId = entry ? entry.journalId : kept?.inJournal?.journalId;
    // A run still writing the journal — a part of it this window runs, or a
    // run of the command line or the MCP server — goes on writing under a
    // removal: refused before the target is read, naming the run at work.
    if (journalId) {
      const busy = this.journalBusy(journalId, 'remove');
      if (busy) {
        refuse(busy.said, RUN_WRITING, { writing: busy.writing });
        return;
      }
      if (this.removing.has(forgeId)) {
        refuse(
          'The records of this run are being deleted already: its result shows under the run once it ends.',
          REMOVAL_RUNNING,
        );
        return;
      }
      const taken = this.lockToRemove(journalId, target);
      if (taken && 'busy' in taken) {
        refuse(taken.busy.said, RUN_WRITING, { writing: taken.busy.writing });
        return;
      }
      if (taken) held.lock = taken;
    }
    if (target && journalId && (!entry || entry.idRemapCreated)) {
      if (this.removing.has(forgeId)) {
        refuse(
          'The records of this run are being deleted already: its result shows under the run once it ends.',
          REMOVAL_RUNNING,
        );
        return;
      }
      this.removing.add(forgeId);
      try {
        const looked = await this.callsLookedForBeforeRemoval({
          forgeId,
          targetOrgId: target,
          journalId,
          removedBefore: (entry ?? kept)?.undo !== undefined,
          entry,
          acceptUnreadJobs: parsed.acceptUnreadJobs,
        });
        if ('unread' in looked) {
          refuse(looked.unread, looked.code ?? 'IN_FLIGHT_UNREAD', looked.facts);
          return;
        }
        reconciled = looked.reconciled;
        lookedFor = looked;
        if (reconciled) {
          const org = orgDisplayName(this.deps.orgManager.getOrg(target), target);
          callsFound = { callsFound: callsLookedForNotices(reconciled, org, 'removal') };
        }
        if (reconciled && tookSome(reconciled)) {
          if (entry) entry = await this.withRowsFoundAfterStop(entry, reconciled);
          else if (kept) kept = await this.planWithRowsFoundAfterStop(kept, reconciled);
        }
        const jobs = jobsStillWriting(reconciled);
        if (jobs.length > 0) {
          refuse(removalWaitsForJobs(jobs), JOB_UNDERWAY, jobsHeldFacts(jobs));
          return;
        }
        const held = heldByItsCalls('removal', reconciled, target, this.deps.orgManager);
        if (held !== undefined) {
          refuse(held.said, CALL_UNDERWAY, { callsRunning: held.calls });
          return;
        }
        // Nothing of them is still to come: the rows looked for are settled.
        if (entry && reconciled && unanswered > 0) {
          entry = await this.keepEntry(withoutRowsSettled(entry, reconciled));
        }
      } finally {
        this.removing.delete(forgeId);
      }
    }
    let run: RunToRemove;
    let plan: ForgeRunObjectRecords[] | RunRecords;
    /** Lets the journal the records are read from go, once the removal is through. */
    let close = (): void => {};
    if (entry) {
      const runEnded = Date.parse(entry.timestamp);
      if (!entry.idRemapCreated || !entry.targetOrgId || Number.isNaN(runEnded)) {
        refuse(
          'This run was recorded before Forge kept what a run created: its records cannot be deleted ' +
            `from the history. ${RECORDS_TAKEN_BACK_BY}`,
          'NOT_RECORDED',
        );
        return;
      }
      const inJournal =
        entry.remapInJournal && entry.journalId && entry.journalPart !== undefined
          ? { journalId: entry.journalId, part: entry.journalPart }
          : undefined;
      const notLookedFor = notLookedForOf(entry.mayHaveBeenWritten, { ...lookedFor, reconciled });
      run = {
        ...entry,
        targetOrgId: entry.targetOrgId,
        unreachable: unreachableAfter(entry.mayHaveBeenWritten, reconciled),
        created: forgeRunCountsCreated(entry),
        ...callsBesideOf(reconciled),
        ...callsFound,
        ...(notLookedFor ? { notLookedFor } : {}),
        ...(inJournal ? { inJournal } : {}),
      };
      if (entry.remapInJournal) {
        // The ids of a run past the bound are read from its journal a page at
        // a time, unless its removals took everything already.
        plan = [];
        if (again || forgeRunCountsLeft(entry).length > 0) {
          const read = await this.journalRecordsOf(inJournal, entry.undo, again);
          if ('gone' in read) {
            refuse(read.gone, JOURNAL_GONE);
            return;
          }
          plan = read.records;
          close = read.close;
        }
      } else {
        // What earlier removals left, when one did: a removal that ended
        // partial marked the run, and the next one was refused as done already.
        plan = again ? forgeRunCreatedRecords(entry) : forgeRunRecordsLeft(entry);
      }
    } else if (kept) {
      if (sweep) {
        refuse(SWEEP_NEEDS_HISTORY, 'SWEEP_UNAVAILABLE');
        return;
      }
      // A plan counts what a call may have written, and names none of it: once
      // the calls under way were looked for, the rows the target may hold.
      run = {
        ...kept,
        unreachable:
          reconciled && reconciled.calls > 0
            ? unnamedUncertainRows(reconciled)
            : (kept.mayHaveBeenWritten ?? 0),
        ...callsBesideOf(reconciled),
        ...callsFound,
        ...(kept.inJournal ? {} : { created: forgeRemovalPlanCreated(kept) }),
        // A plan names no row a call may have written: what it can say is the calls.
        ...(lookedFor.callsNotLookedFor
          ? { notLookedFor: { callsAfterRemoval: lookedFor.callsNotLookedFor } }
          : {}),
      };
      const { inJournal } = kept;
      if (inJournal && (again || forgeRemovalPlanCountsLeft(kept).length > 0)) {
        const read = await this.journalRecordsOf(inJournal, kept.undo, again);
        if ('gone' in read) {
          refuse(read.gone, JOURNAL_GONE);
          return;
        }
        plan = read.records;
        close = read.close;
      } else {
        plan = again
          ? kept.objects.map(({ objectApiName, ids }) => ({ objectApiName, ids: [...ids] }))
          : forgeRemovalPlanLeft(kept);
      }
    } else {
      refuse('This run is no longer in the Forge history.', RUN_NOT_IN_HISTORY);
      return;
    }
    try {
      const total = recordsIn(plan);
      // What the run filled of relations it did not make, emptied again.
      const relations = await relationsToEmptyOf(run, this.runJournal, again);
      if (!relations) {
        refuse(JOURNAL_GONE_MESSAGE, JOURNAL_GONE);
        return;
      }
      // A sweep asked of a run whose records went already runs alone, as does
      // one of a run that only lost the answer of its calls: refused as having
      // nothing to remove, that run held every clone of the same records back.
      const sweepAlone = sweep && (run.undo !== undefined || unanswered > 0);
      // What a removal kept that no plan names: the sets the target's
      // duplicate rules made of the run's records, kept as changed since the
      // run once its own records had all gone. Asked with the records changed
      // since, they are read again and taken, as the command line's
      // `--include-changed` reads them (`setsAgain`). Live, a set kept so
      // stayed in the org, empty, and a second removal was refused as done.
      const setsKept = total === 0 && setsMayBeLeft(run);
      const setsAgain = setsKept && includeChanged;
      if (total === 0 && relations.length === 0 && !sweepAlone && !setsAgain) {
        const others = otherPartsHold(await this.otherPartCountsOf(forgeId, run.targetOrgId));
        if (run.undo) {
          refuse(
            `The records this run created were already deleted, on ${run.undo.removedAt}.` +
              (setsKept
                ? ' What that removal kept as changed since the run, the duplicate record sets ' +
                  "the target's rules made of them, is deleted once the records changed since are included."
                : '') +
              others.words,
            'ALREADY_REMOVED',
            {
              removedAt: run.undo.removedAt,
              ...(setsKept ? { setsKept: true } : {}),
              ...others.facts,
            },
          );
        } else {
          refuse(
            `This run created no record to delete.${others.words}`,
            'NOTHING_TO_REMOVE',
            others.facts,
          );
        }
        return;
      }
      if (this.removing.has(forgeId)) {
        refuse(
          'The records of this run are being deleted already: its result shows under the run once it ends.',
          REMOVAL_RUNNING,
        );
        return;
      }
      // Claimed before Production Guard is consulted: its confirmation waits on
      // a person, and a second click meanwhile would ask, and remove, twice.
      this.removing.add(forgeId);
      const pending = this.deps.infraServices?.backgroundRegistry?.holdUntilStart(msg.id);
      try {
        await this.removeRun(
          msg,
          run,
          plan,
          {
            includeChanged,
            again,
            muteAutomation,
            sweepLate,
            sweepUntied,
            relations,
            ...(setsAgain ? { setsAgain: true as const } : {}),
            // The sweep of a clone of the whole org looks at 300 objects at
            // most, over a window as long as the run, hours of it: it goes
            // only when asked, and its removal says what it leaves when not.
            ...(!sweep && entry?.config?.inputMode === 'org'
              ? { wholeOrgNotSwept: true as const }
              : {}),
          },
          sweep ? entry : undefined,
          pending,
        );
      } finally {
        this.removing.delete(forgeId);
        pending?.release();
      }
    } finally {
      close();
    }
  }

  /**
   * The records a removal of a run past the bound takes, read from the part
   * of its journal the run names a page at a time — what the part created,
   * less what its removals took, or all it created, `again` — and what lets
   * the journal go once the removal is through. `gone` when the journal
   * cannot be read. A journal of 1.50, which keeps its records in lines of a
   * page each, is read whole.
   */
  private async journalRecordsOf(
    inJournal: { journalId: string; part: number } | undefined,
    undo: ForgeRemovalPlan['undo'],
    again = false,
  ): Promise<
    { records: ForgeRunObjectRecords[] | RunRecords; close: () => void } | { gone: string }
  > {
    const journal = this.runJournal;
    if (!journal || !inJournal) return { gone: JOURNAL_GONE_MESSAGE };
    try {
      const read = await journal.recordsOf(inJournal.journalId, inJournal.part, again);
      if (read) return read;
      const whole = await this.planRecordsOf({ inJournal, ...(undo ? { undo } : {}) }, again);
      return 'gone' in whole ? whole : { records: whole.records, close: () => {} };
    } catch (err: unknown) {
      logger.warn(`Forge run journal could not be read: ${extractErrorMessage(err)}`);
      return { gone: JOURNAL_GONE_MESSAGE };
    }
  }

  /** Of the journals `journalIds`, those that are there; all of them when the journals cannot be listed. */
  private async journalsPresent(journalIds: readonly string[]): Promise<Set<string>> {
    const journal = this.runJournal;
    if (journalIds.length === 0) return new Set();
    if (!journal) return new Set();
    try {
      return await journal.present(journalIds);
    } catch (err: unknown) {
      logger.warn(`Forge run journals could not be listed: ${extractErrorMessage(err)}`);
      return new Set(journalIds);
    }
  }

  /**
   * Drop the journals of runs that ended which neither the history nor a
   * removal plan names any longer: kept for a run to be taken up, or for the
   * ids of a run past the bound, they were never dropped once the history let
   * the run go — a journal of a million records weighs some hundred MB. None
   * while a plan kept does not read: which journal it names is not known.
   */
  private async dropJournalsNoLongerNamed(
    history: readonly ForgeExecutionResult[],
    plans: readonly ForgeRemovalPlan[],
  ): Promise<void> {
    const journal = this.runJournal;
    if (!journal) return;
    try {
      const named = new Set(
        [
          ...history.map((entry) => entry.journalId),
          ...plans.map((plan) => plan.inJournal?.journalId),
          ...this.journalsRunning,
        ]
          .filter((journalId): journalId is string => journalId !== undefined)
          .map((journalId) => journal.fileNameOf(journalId)),
      );
      await journal.dropKeysToRetry(history.map((entry) => entry.forgeId));
      const unnamed = (await journal.endedFiles()).filter((file) => !named.has(file));
      if (unnamed.length === 0 || (await this.removalPlans?.readsWhole()) === false) return;
      for (const file of unnamed) {
        // Its run is listed by its plan alone, as how it was set up does not read.
        const plan = plans.find(({ forgeId }) => journal.fileNameOf(forgeId) === file);
        const read = plan && (await journal.read(plan.forgeId));
        if (read && (read.setupUnread !== undefined || read.linesUnread)) continue;
        await journal.forgetFile(file);
      }
    } catch (err: unknown) {
      logger.warn(`Forge run journals could not be dropped: ${extractErrorMessage(err)}`);
    }
  }

  /**
   * A run's entry with its ids: as the history holds them, or, for a run
   * whose ids stayed in its journal (`remapInJournal`), read from the part of
   * the journal it names — what its summary would have held, the records its
   * removals left and what they stamped, beside it. Verify, a retry and the
   * record opened read a run's ids through here, whole; a removal and the Id
   * map saved read them from the journal a page at a time
   * (`journalRecordsOf`, `idMapRowsInJournal`), whole only from a journal of
   * 1.50. `gone` when the journal cannot be read.
   *
   * @param withTheirRecord - Also name the records the part linked to that
   *   the platform wrote with one the run created (`idRemapWithTheirRecord`),
   *   as Verify counts them: the other readers count them from the entry.
   */
  private async withIdsOf(
    entry: ForgeExecutionResult,
    withTheirRecord = false,
  ): Promise<{ entry: ForgeExecutionResult } | { gone: string }> {
    if (!entry.remapInJournal) return { entry };
    const journal = this.runJournal;
    if (!journal || !entry.journalId || entry.journalPart === undefined) {
      return { gone: JOURNAL_GONE_MESSAGE };
    }
    try {
      const ids = await journal.idsOf(entry.journalId, entry.journalPart);
      if (!ids) return { gone: JOURNAL_GONE_MESSAGE };
      const left = await journal.leftOf(entry.journalId, entry.journalPart);
      // What its removals stamped is kept beside the journal too.
      const stamps = {
        ...entry.removalStamps,
        ...(await journal.stampsOf(entry.journalId, entry.journalPart)),
      };
      return {
        entry: {
          ...entry,
          idRemapTable: ids.table,
          idRemapExisting: ids.existing,
          idRemapCreated: ids.createdByObject,
          ...(ids.unattributed ? { unattributed: ids.unattributed } : {}),
          ...(ids.rowsLeft ? { rowsLeft: ids.rowsLeft } : {}),
          ...(left ? { removalLeft: left } : {}),
          ...(Object.keys(stamps).length > 0 ? { removalStamps: stamps } : {}),
          ...(withTheirRecord && ids.withTheirRecord
            ? { idRemapWithTheirRecord: ids.withTheirRecord }
            : {}),
        },
      };
    } catch (err: unknown) {
      logger.warn(`Forge run journal could not be read: ${extractErrorMessage(err)}`);
      return { gone: JOURNAL_GONE_MESSAGE };
    }
  }

  /**
   * What a removal takes now of a run the history dropped whose plan keeps
   * its ids in its journal: what the part created, less what its removals
   * took, or all it created, `again`. `gone` when the journal cannot be read.
   */
  private async planRecordsOf(
    plan: Pick<ForgeRemovalPlan, 'undo'> & {
      inJournal: Pick<NonNullable<ForgeRemovalPlan['inJournal']>, 'journalId' | 'part'>;
    },
    again = false,
  ): Promise<{ records: ForgeRunObjectRecords[] } | { gone: string }> {
    const journal = this.runJournal;
    if (!journal) return { gone: JOURNAL_GONE_MESSAGE };
    try {
      const { journalId, part } = plan.inJournal;
      const ids = await journal.idsOf(journalId, part);
      if (!ids) return { gone: JOURNAL_GONE_MESSAGE };
      const created = {
        idRemapTable: ids.table,
        idRemapExisting: ids.existing,
        idRemapCreated: ids.createdByObject,
        ...(ids.unattributed ? { unattributed: ids.unattributed } : {}),
      };
      if (again) return { records: forgeRunCreatedRecords(created) };
      const left = await journal.leftOf(journalId, part);
      return {
        records: forgeRunRecordsLeft({
          ...created,
          ...(plan.undo ? { undo: plan.undo } : {}),
          ...(left ? { removalLeft: left } : {}),
        }),
      };
    } catch (err: unknown) {
      logger.warn(`Forge run journal could not be read: ${extractErrorMessage(err)}`);
      return { gone: JOURNAL_GONE_MESSAGE };
    }
  }

  /** The removal plan kept of a run, or undefined when none is, or the store cannot be read. */
  private async keptRemovalPlan(forgeId: string): Promise<ForgeRemovalPlan | undefined> {
    try {
      return await this.removalPlans?.get(forgeId);
    } catch (err: unknown) {
      logger.warn(`Forge removal plans could not be read: ${extractErrorMessage(err)}`);
      return undefined;
    }
  }

  /**
   * Look in the target for the rows of the insert calls a run's journal names
   * no answer of, before its records are removed (`reconcileInFlight`): what
   * it finds goes into the journal as the run's, and is removed with the
   * rest; what the target may hold is never guessed at, and stays.
   *
   * Only for the run the journal's last part is — a later part's calls are
   * that part's — while no part of it is under way, and before any removal of
   * it: a removal that marked the run took what it planned, and the plans of
   * a run removed before calls were looked for say so. Of a run a removal
   * marked, the calls still open are counted (`callsNotLookedFor`), for the
   * removal to say what it did not look for. A journal with no call left open
   * reads nothing of the target. `journalRead` once the journal is known to be
   * the run's. `unread` when the target could not be reached: removed without
   * them, the call's records would stay behind.
   */
  private async callsLookedForBeforeRemoval(run: {
    forgeId: string;
    targetOrgId: string;
    journalId: string;
    removedBefore: boolean;
    retry?: true;
    entry?: ForgeExecutionResult;
    /** The jobs a person says have ended: noted before the run's are read back. */
    acceptUnreadJobs?: readonly string[];
  }): Promise<
    | { reconciled?: InFlightReconciliation; callsNotLookedFor?: number; journalRead?: true }
    | { unread: string; code?: typeof JOURNAL_UNAVAILABLE; facts?: RunRemovalRefusalFacts }
  > {
    const journal = this.runJournal;
    const { forgeId, journalId } = run;
    if (!journal || this.journalsRunning.has(journalId)) return {};
    try {
      const end = await journal.lastEnd(journalId);
      if (end?.forgeId !== forgeId) return {};
      const calls = journal.callsInFlight(journalId);
      // Of a run a removal marked, what that removal looked for is not known
      // here: the calls still open are said, and nothing of the rows.
      if (run.removedBefore)
        return calls > 0 ? { journalRead: true, callsNotLookedFor: calls } : {};
      if (calls === 0) return { journalRead: true };
    } catch {
      // A journal that cannot be read has no call to look for: the removal
      // says so of its records in its turn.
      return {};
    }
    const org = orgDisplayName(this.deps.orgManager.getOrg(run.targetOrgId), run.targetOrgId);
    try {
      const conn = await this.connectTo(run.targetOrgId);
      await settleUnreadJobs(run.acceptUnreadJobs, jsforceBulk(conn));
      const heard = heardInEntry(run.entry);
      const target = inFlightTargetOf(conn, this.runsBeside(run.targetOrgId, run));
      const reconciled = await journal.reconcile(journalId, target, heard);
      for (const line of inFlightLines(reconciled, org, 'removal')) {
        logger.info(`Forge removal: ${line.trim()}`);
      }
      return { reconciled, journalRead: true };
    } catch (err: unknown) {
      if (err instanceof JournalUnwrittenError) {
        const { reason, lift } = journalFailureWords(err);
        return {
          code: JOURNAL_UNAVAILABLE,
          facts: { path: journal.pathOf(journalId), reason },
          unread:
            `The run's journal, ${journal.pathOf(journalId)}, could not take what ${org} holds ` +
            `of the calls the run had under way when it stopped (${reason}). Nothing was ` +
            `${run.retry ? 'written' : 'deleted'}. ${lift}, then try again.`,
        };
      }
      if (run.retry) return { unread: targetUnreadForRetry(org, extractErrorMessage(err)) };
      return {
        facts: { reason: extractErrorMessage(err) },
        unread:
          `${org} could not be read for the insert calls this run had under way when it ` +
          `stopped (${extractErrorMessage(err)}): deleted without them, the run's records ` +
          `would leave behind those the calls wrote. Nothing was deleted. Reconnect ${org} on ` +
          'Organizations if its session expired, then run the removal again.',
      };
    }
  }

  /**
   * The calls `entry` never had an answer of looked for in the target, for a
   * retry of it: what was found taken into its entry, what the search settled
   * asked about no more. Refused while another run writes its journal.
   */
  private async lostCallsLookedFor(entry: ForgeExecutionResult): Promise<LostCallsLookedFor> {
    const { forgeId, journalId, targetOrgId } = entry;
    if (!journalId || !targetOrgId || !entry.idRemapCreated) return { entry };
    const lock = this.lockToRemove(journalId, targetOrgId, 'retry');
    if (lock && 'busy' in lock) return { refused: lock.busy.said, writing: lock.busy.writing };
    try {
      const asked = { forgeId, journalId, targetOrgId, entry };
      const run = { ...asked, removedBefore: false, retry: true as const };
      const looked = await this.callsLookedForBeforeRemoval(run);
      if ('unread' in looked) return { refused: looked.unread, code: looked.code };
      const { reconciled } = looked;
      if (!reconciled) return { entry };
      const held = heldByItsCalls('retry', reconciled, targetOrgId, this.deps.orgManager);
      if (held !== undefined) return { refused: held.said, callsRunning: held.calls };
      const settled = withoutRowsSettled(entry, reconciled);
      return { entry: await this.withRowsFoundAfterStop(settled, reconciled), reconciled };
    } finally {
      lock?.release();
    }
  }

  /**
   * When the target dated the writes of the run of the journal `journalId`,
   * read from the journal and the target (`ForgeRunJournal.writtenBetween`);
   * nothing when the run keeps no journal, the journal is gone, or the target
   * does not answer. What a run its history entry does not date is dated by
   * before its removal or its verification: a run a closed window stopped is
   * recorded as of when its part began, for no length of time.
   */
  private async datedByItsJournal(
    run: { journalId?: string; part?: number; scope?: 'run' | 'part' },
    conn: JournalDatesTarget,
  ): Promise<ForgeWrittenBetween | undefined> {
    const journal = this.runJournal;
    const { journalId, part, scope } = run;
    if (!journal || !journalId) return undefined;
    try {
      // Asked of a journal that is gone, the store would open an empty one.
      if (!(await journal.present([journalId])).has(journalId)) return undefined;
      return await journal.writtenBetween(journalId, conn, part, scope);
    } catch (err: unknown) {
      logger.warn(`Forge run not dated from its journal: ${extractErrorMessage(err)}`);
      return undefined;
    }
  }

  /**
   * Keep on the entries of the parts a closed window stopped when the target
   * dated their writes, read from the journal `journalId` right before it
   * goes, the run that took them up having ended. Their entry says when each
   * began, for no length of time: dated by that alone once the journal was
   * gone, a removal kept as changed since the run all they wrote after.
   */
  private async dateInterruptedParts(journalId: string, targetOrgId: string): Promise<void> {
    const undated = this.loadHistory().filter(
      (entry) => entry.journalId === journalId && entry.interrupted && !entry.writtenBetween,
    );
    if (undated.length === 0) return;
    const spans = new Map<string, ForgeWrittenBetween>();
    try {
      const { orgRegistry, orgManager } = this.deps;
      const conn = await getJsforceConnection(targetOrgId, orgRegistry, orgManager);
      for (const { forgeId, journalPart: part } of undated) {
        const span = await this.datedByItsJournal({ journalId, part }, conn);
        if (span) spans.set(forgeId, span);
      }
    } catch (err: unknown) {
      logger.warn(`Forge run parts not dated: ${extractErrorMessage(err)}`);
    }
    if (spans.size === 0) return;
    const history = this.loadHistory().map((entry) => {
      const writtenBetween = spans.get(entry.forgeId);
      return writtenBetween ? { ...entry, writtenBetween } : entry;
    });
    this.saveHistory(history);
    for (const entry of history) if (spans.has(entry.forgeId)) this.keepRemovalPlans(entry, []);
  }

  /**
   * A run's history entry once its journal took in the rows found in the
   * target of the calls it had under way, and the records a job of them wrote
   * that no row was matched to: its ids read again from the journal — or, for
   * a run whose ids stay there, its counts raised — kept in the history and in
   * its removal plan, so that the removal, and every one after it, takes them.
   */
  private async withRowsFoundAfterStop(
    entry: ForgeExecutionResult,
    reconciled: InFlightReconciliation,
  ): Promise<ForgeExecutionResult> {
    const updated = await entryWithRowsFound(entry, this.runJournal, reconciled);
    return updated === entry ? entry : this.keepEntry(updated);
  }

  /** Keep `updated` in the history in place of the run's entry, and in its removal plan. */
  private async keepEntry(updated: ForgeExecutionResult): Promise<ForgeExecutionResult> {
    this.saveHistory(this.loadHistory().map((e) => (e.forgeId === updated.forgeId ? updated : e)));
    const plan = forgeRemovalPlanOf(updated);
    if (plan) {
      await this.removalPlans?.put(plan).catch((err: unknown) => {
        logger.warn(`Forge removal plan not kept: ${extractErrorMessage(err)}`);
      });
    }
    return updated;
  }

  /**
   * The plan kept of a run the history dropped, once its journal took in the
   * rows found in the target of the calls it had under way, and the records a
   * job of them wrote that no row was matched to: what it counts left raised
   * by them — its records are read from the journal — and kept.
   */
  private async planWithRowsFoundAfterStop(
    kept: ForgeRemovalPlan,
    reconciled: InFlightReconciliation,
  ): Promise<ForgeRemovalPlan> {
    const updated = planWithRowsFound(kept, reconciled);
    if (updated === kept) return kept;
    await this.removalPlans?.put(updated).catch((err: unknown) => {
      logger.warn(`Forge removal plan not kept: ${extractErrorMessage(err)}`);
    });
    return updated;
  }

  /**
   * Keep, as runs stopped part way, what the runs a closed window never ended
   * had created, from their journals.
   *
   * A journal that says what its run was started with keeps its run in the
   * history, as interrupted, with what its last part created — removable from
   * there, and to be taken up where it stopped; the journal stays, saying how
   * that part ended. A last part that created nothing leaves the part before
   * it the one to take up, or, the run's only part, nothing to keep. A
   * journal of 1.50, which says nothing of the run's setup, is listed with
   * the runs the history dropped, removable from there, and dropped; one
   * whose setup does not read is listed so too, and kept. One that cannot be
   * read is left for the next listing.
   */
  private async keepRunsLeftOver(): Promise<void> {
    const journal = this.runJournal;
    if (!journal) return;
    try {
      const running = new Set(this.journalsRunning);
      for (const read of await journal.leftOver(running)) {
        // Still written by a run of another process — the command line, the
        // MCP server, another window —: no run a closed window left, and
        // listed so it would be offered to be removed under that run.
        if (this.journalBusy(read.journalId, 'remove') !== undefined) continue;
        const startedWith = read.resume?.startedWith;
        if (!startedWith) {
          const plan = ForgeRunJournal.planOf(read);
          const store = this.removalPlans;
          if (plan && store) await store.putIfAbsent(plan);
          if (read.setupUnread !== undefined || read.linesUnread) {
            // Part of it does not read: kept while it left something in the
            // org, for the version that reads it.
            saySetupUnread(journal.pathOf(read.journalId), read);
            if (plan && store) {
              await journal.stop(read.journalId, 'interrupted', plan.forgeId);
            } else if (!plan && journal.callsInFlight(read.journalId) === 0) {
              await journal.forget(read.journalId);
            }
          } else if (!plan || store) await journal.forget(read.journalId);
          continue;
        }
        // In the history already, its end refused by a full disk: told it again.
        if (await toldItsEndAgain(journal, this.loadHistory(), read)) continue;
        // A window closed during the run's first insert call left no record
        // the journal names, and the call's records in the target: kept, so
        // that the run can be taken up, and the call looked for first.
        const named = [read.created, read.unattributed, read.relationsFilled].some(
          (rows) => (rows ?? []).length > 0,
        );
        if (named || journal.callsInFlight(read.journalId) > 0) {
          // A part that took the run up may link to what an earlier part
          // created: the journal read whole says which.
          const file = journal.pathOf(read.journalId);
          const takenUp = read.parts > 1;
          const everyPart = takenUp ? await journal.readAt(file, 'all') : undefined;
          const lost = journal.rowsUnansweredAt(file, takenUp ? read.partStartedAt : undefined);
          const entry = interruptedRunOf(read, startedWith.graph, everyPart, lost);
          const { sourceSalesforceOrgId, targetSalesforceOrgId } = read.resume ?? {};
          const { files, muteAutomation } = read.resume ?? {};
          this.addToHistory(
            entry,
            forgeRanWith(startedWith.config, {
              choices: {
                anonymizationRules: startedWith.anonymizationRules,
                files,
                muteAutomation,
              },
              sourceOrganizationId: sourceSalesforceOrgId,
              targetOrganizationId: targetSalesforceOrgId,
            }),
          );
          await journal.stop(read.journalId, 'interrupted', entry.forgeId);
        } else if (read.endBefore) {
          await journal.stop(read.journalId, read.endBefore.status, read.endBefore.forgeId);
        } else {
          await journal.forget(read.journalId);
        }
      }
    } catch (err: unknown) {
      logger.warn(`Forge run journals could not be read: ${extractErrorMessage(err)}`);
    }
  }

  /**
   * The runs of `history` that can be taken up where they stopped, by
   * `forgeId`: each the last part of a journal that ended on a cancel, a
   * failure or a closed window, gone on with by no run since, and none of
   * whose parts had its records removed.
   */
  private async resumableRuns(history: readonly ForgeExecutionResult[]): Promise<Set<string>> {
    const resumable = new Set<string>();
    const journal = this.runJournal;
    if (!journal) return resumable;
    for (const entry of history) {
      if (!entry.journalId || this.journalsRunning.has(entry.journalId)) continue;
      if (forgeWentOnSince(entry, history)) continue;
      try {
        const end = await journal.lastEnd(entry.journalId);
        if (end?.forgeId !== entry.forgeId || !RESUMABLE_ENDS.has(end.status)) continue;
      } catch {
        continue;
      }
      if (forgeRemovedInItsLine(entry, history) === undefined) resumable.add(entry.forgeId);
    }
    return resumable;
  }

  /**
   * Take up a run that stopped part way where it stopped: the run its history
   * entry names, set up as its journal says, refused when the org it wrote to
   * is no longer the one it was, or when the run would be set up otherwise —
   * another read ceiling, or, from a page that shows it, another graph or
   * configuration. Then run as `forge:execute` runs it, Production Guard and
   * the run's gate asked as for any run.
   */
  private async handleResumeRun(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(resumeRunPayloadSchema, msg, 'forge:execute:error', this.deps);
    if (!parsed) return;
    const refuse = (
      code: ResumeRefusalCode,
      message: string,
      targetOrgId?: string,
      writing?: ForgeRunWriting,
    ): void => {
      if (targetOrgId) {
        recordWriteRun(this.deps, {
          action: 'forge_execute',
          module: 'forge',
          operationId: msg.id,
          orgId: targetOrgId,
          outcome: 'stopped',
          code,
        });
      }
      sendHandlerError(this.deps, 'forge:execute', 'forge:execute:error', msg, new Error(message), {
        code,
        ...(writing ? { extraPayload: { writing } } : {}),
      });
    };
    const found = await runToResume(parsed.forgeId, {
      history: this.loadHistory(),
      journal: this.runJournal,
      busy: (journalId) => this.journalBusy(journalId, 'resume'),
      rewoundIn: this.rewoundIn,
    });
    if ('refused' in found) {
      refuse(found.code, found.refused, found.targetOrgId, found.writing);
      return;
    }
    const { entry, journalId, head, targetOrgId, end } = found;
    // The org it wrote to: in the registry still, and the same org — a
    // sandbox refreshed under its alias holds none of what the run wrote.
    const target = this.deps.orgManager.getOrg(targetOrgId);
    // Removed from the registry only, the same org added again is registered
    // under its Salesforce org id, as before, and the run is found there:
    // told to run the clone again, the user wrote what the run wrote twice.
    if (!target) {
      refuse(
        'ORG_NOT_FOUND',
        'The org this run wrote to is no longer registered in SandForge: add the same org again ' +
          'on Organizations, then resume — the run checks it is the org it wrote to. Refreshed ' +
          'since, it holds nothing the run wrote: run the clone again. Nothing was read or written.',
        targetOrgId,
      );
      return;
    }
    const { targetSalesforceOrgId: keptId } = head;
    if (wroteToAnotherOrg(this.deps, targetOrgId, { keptId, startedAt: found.startedAt })) {
      refuse(
        'RESUME_TARGET_CHANGED',
        `${orgDisplayName(target, targetOrgId)} is no longer the org this run wrote to — refreshed ` +
          'or replaced since: what the run wrote is not there. Run the clone again from Review into ' +
          'it as it is now. Nothing was read or written.',
        targetOrgId,
      );
      return;
    }
    // The org it reads, held to the same: refreshed since, it answers with
    // other records than those the run copied the first part of.
    const { sourceOrgId, sourceSalesforceOrgId } = head;
    const read = { keptId: sourceSalesforceOrgId, startedAt: found.startedAt };
    if (wroteToAnotherOrg(this.deps, sourceOrgId, read)) {
      const source = orgDisplayName(this.deps.orgManager.getOrg(sourceOrgId), sourceOrgId);
      refuse(
        'RESUME_SOURCE_CHANGED',
        `${source} is no longer the org this run read — refreshed or replaced since: the rest would ` +
          `come from another org than what it wrote; ${RERUN_INSTEAD}`,
        targetOrgId,
      );
      return;
    }
    const { graph, config, anonymizationRules } = head.startedWith;
    // Held to the rule of a clone of the whole org before anything else is
    // asked of it, and refused on the record as every other resume is: the
    // journal's head is read by the loose schema.
    const wholeOrgIssue = wholeOrgConfigIssue(config);
    if (wholeOrgIssue !== undefined) {
      refuse('RESUME_UNAVAILABLE', `${wholeOrgIssue}. Nothing was read or written.`, targetOrgId);
      return;
    }
    const ceiling = this.maxRecordsPerObject();
    /** Whether the run, asked of this graph and configuration, is set up as the part it resumes. */
    const setUpAlike = (asked: { graph: ForgeGraph; config: ForgeConfig }): boolean =>
      sameRunSetup(
        head.fingerprint,
        asked.graph,
        this.runSetupOf(asked.config, anonymizationRules, ceiling, head.targetSalesforceOrgId),
      );
    if (!setUpAlike({ graph, config })) {
      refuse(
        'RESUME_CHANGED',
        'This run would now be set up otherwise than the part it resumes (sandforge.forge.maxRecordsPerObject changed since): put the setting back to take it up, or retry it.',
        targetOrgId,
      );
      return;
    }
    const sent = parsed.graph && takingUp.asItBegan(parsed.graph, entry.graph, graph);
    if (
      sent &&
      parsed.config &&
      // The page's config named the most roots as its run filled them in.
      !setUpAlike({ graph: sent, config: this.withMaxRoots(parsed.config) })
    ) {
      refuse(
        'RESUME_PAGE_CHANGED',
        'The clone on this page is set up otherwise than the run to resume: its objects, filters or ' +
          'decisions changed since. Resume it from its line in Forge → History, which takes it up ' +
          'as it was set up. Nothing was read or written.',
        targetOrgId,
      );
      return;
    }
    await this.handleExecute(msg, {
      forgeId: entry.forgeId,
      journalId,
      head,
      end,
      startedWith: {
        graph,
        config,
        ...(anonymizationRules ? { anonymizationRules } : {}),
        // A run begun muted is taken up muted, whatever page resumes it: the
        // history's Resume and Monitor's send no choice of their own.
        ...(parsed.muteAutomation === true || head.muteAutomation === true
          ? { muteAutomation: true }
          : {}),
        // A run begun copying files copies them as it goes on: taken up
        // without them, the records its resumed part wrote had none.
        ...(head.files ? { files: head.files } : {}),
      },
    });
  }

  /**
   * What a run's journal keeps of how it was set up, for the run to be taken
   * up where it stops: the orgs, what it was started with, and the
   * fingerprint of it all.
   */
  private resumeHeadOf(
    graph: ForgeGraph,
    config: ForgeConfig,
    anonymizationRules: ForgeAnonymizationRules | undefined,
    ceiling: number,
  ): ForgeRunResumeHead {
    const targetSalesforceOrgId = organizationIdNowOf(this.deps, config.targetOrgId);
    const sourceSalesforceOrgId = organizationIdNowOf(this.deps, config.sourceOrgId);
    return {
      sourceOrgId: config.sourceOrgId,
      ...(sourceSalesforceOrgId ? { sourceSalesforceOrgId } : {}),
      fingerprint: this.setupFingerprintOf(graph, config, anonymizationRules, ceiling),
      ...(targetSalesforceOrgId ? { targetSalesforceOrgId } : {}),
      startedWith: { graph, config, ...(anonymizationRules ? { anonymizationRules } : {}) },
    };
  }

  /** What a simulation keeps its plan under, and its run looks for it by (`planFingerprintsOf`). */
  private planFingerprintsOfRun(run: {
    graph: ForgeGraph;
    config: ForgeConfig;
    anonymizationRules: ForgeAnonymizationRules | undefined;
    readCeiling: number;
  }): readonly [string, string] {
    const { graph, config, anonymizationRules, readCeiling } = run;
    const orgId = organizationIdNowOf(this.deps, config.targetOrgId);
    const setup = this.runSetupOf(config, anonymizationRules, readCeiling, orgId);
    return planFingerprintsOf(graph, setup);
  }

  /**
   * The fingerprint of a run's setup, as its journal keeps it
   * (`resumeHeadOf`), whether it simulates left aside.
   */
  private setupFingerprintOf(
    graph: ForgeGraph,
    config: ForgeConfig,
    anonymizationRules: ForgeAnonymizationRules | undefined,
    ceiling: number,
  ): string {
    return this.fingerprintOf(
      graph,
      config,
      anonymizationRules,
      ceiling,
      organizationIdNowOf(this.deps, config.targetOrgId),
    );
  }

  /** See `forgeRunFingerprint`: a run's setup, whether it simulates or not left aside. */
  private fingerprintOf(
    graph: ForgeGraph,
    config: ForgeConfig,
    anonymizationRules: ForgeAnonymizationRules | undefined,
    ceiling: number,
    targetSalesforceOrgId: string | undefined,
  ): string {
    return forgeRunFingerprint(
      graph,
      this.runSetupOf(config, anonymizationRules, ceiling, targetSalesforceOrgId),
    );
  }

  /**
   * What a run is fingerprinted by beside its graph: see `fingerprintOf`.
   *
   * The read ceiling is part of it for a run it cuts: changed between two
   * parts, a run of whole tables would read past where the first part
   * stopped, or short of it. A clone of the whole org reads every row of
   * what it streams, and refuses at its write gate what it would read whole
   * past the setting (`READ_BOUND_EXCEEDED`) rather than cut it: the setting
   * changes nothing it writes, and taking it up after the setting changed is
   * not refused for it.
   */
  private runSetupOf(
    config: ForgeConfig,
    anonymizationRules: ForgeAnonymizationRules | undefined,
    ceiling: number,
    targetSalesforceOrgId: string | undefined,
  ): Record<string, unknown> {
    return {
      config: { ...config, dryRun: undefined },
      anonymizationRules: anonymizationRules ?? {},
      ceiling: config.inputMode === 'org' ? null : ceiling,
      targetSalesforceOrgId: targetSalesforceOrgId?.slice(0, 15) ?? null,
    };
  }

  /**
   * Keep the removal plan of a run put in the history, and of those the
   * history drops for it: a run dropped before plans were kept has its plan
   * kept from its entry as it leaves, and one whose plan is kept already keeps
   * that one, which every removal of it updated. A failure is logged: the run
   * stays in the history, removable from there.
   */
  private keepRemovalPlans(entry: ForgeExecutionResult, dropped: ForgeExecutionResult[]): void {
    const store = this.removalPlans;
    if (!store) return;
    const plan = forgeRemovalPlanOf(entry);
    const keeping = [
      ...(plan ? [store.put(plan)] : []),
      ...dropped.flatMap((old) => {
        const oldPlan = forgeRemovalPlanOf(old);
        return oldPlan && forgeRemovalPlanHasLeft(oldPlan) ? [store.putIfAbsent(oldPlan)] : [];
      }),
    ];
    void Promise.all(keeping).catch((err: unknown) => {
      logger.warn(`Forge removal plan not kept: ${extractErrorMessage(err)}`);
    });
  }

  /** Answer a `forge:undo` that removes nothing, on its error channel. */
  private refuseUndo(
    msg: InboundRequest,
    message: string,
    code: string,
    facts?: ForgeUndoRefusalFacts,
  ): void {
    sendHandlerError(this.deps, 'forge:undo', 'forge:undo:error', msg, new Error(message), {
      code,
      ...(facts ? { extraPayload: { ...facts } } : {}),
    });
  }

  /**
   * Open in the browser the page of a record a past run created, in the org
   * the run wrote to.
   *
   * The results page names the run and the record, and nothing else: the
   * schema refuses any other key, so no address comes from the page. The run's
   * entry in the history says what it created, of which object, and where:
   * a record it does not name as created — one the target already held, which
   * the run linked to, or any other id — is refused, and the address is built
   * from the org's stored instance URL behind the HTTPS gate, with the id the
   * entry holds. Refusals leave on `forge:open-record:error`; the response
   * carries what the browser did.
   *
   * @param msg - The incoming open-record request.
   */
  private async handleOpenRecord(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(openRecordPayloadSchema, msg, 'forge:open-record:error', this.deps);
    if (!parsed) return;
    const refuse = (message: string, code: string): void => {
      sendHandlerError(
        this.deps,
        'forge:open-record',
        'forge:open-record:error',
        msg,
        new Error(message),
        { code },
      );
    };

    const entry = this.loadHistory().find((e) => e.forgeId === parsed.forgeId);
    if (!entry) {
      refuse('This run is no longer in the Forge history.', RUN_NOT_IN_HISTORY);
      return;
    }
    if (!entry.targetOrgId) {
      refuse(ORG_NOT_KEPT, 'NOT_RECORDED');
      return;
    }
    // A run past the bound names what it created in its journal.
    const read = await this.withIdsOf(entry);
    if ('gone' in read) {
      refuse(read.gone, JOURNAL_GONE);
      return;
    }
    // The same record whichever length its id is written in.
    const wanted = parsed.recordId.slice(0, 15);
    let created: { objectApiName: string; id: string } | undefined;
    for (const { objectApiName, ids } of forgeRunCreatedRecords(read.entry)) {
      const id = ids.find((candidate) => candidate.slice(0, 15) === wanted);
      if (id) {
        created = { objectApiName, id };
        break;
      }
    }
    if (!created) {
      refuse('This record is not one this run created.', 'NOT_CREATED');
      return;
    }
    const org = this.deps.orgManager.getOrg(entry.targetOrgId);
    if (!org) {
      refuse(RUN_ORG_UNREGISTERED_MESSAGE, 'ORG_NOT_FOUND');
      return;
    }
    const target = recordPageUrl(org.instanceUrl, created.objectApiName, created.id);
    if (!target.ok) {
      const why =
        target.reason === 'not-https'
          ? `its instance URL must use HTTPS, got "${target.protocol}"`
          : target.reason === 'invalid'
            ? 'its instance URL is not a valid URL'
            : 'the record is not one an address can be built for';
      refuse(
        `Cannot open the record in "${orgDisplayName(org)}": ${why}.`,
        target.reason === 'not-a-record' ? 'NOT_CREATED' : 'INVALID_INSTANCE_URL',
      );
      return;
    }
    try {
      const outcome = await this.externalBrowser.open(target.url);
      const response = buildResponse(this.deps, msg, 'forge:open-record:response', outcome);
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} status=${outcome.status}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'forge:open-record', 'forge:open-record:error', msg, err);
    }
  }

  /**
   * Verify what a past run created, once its target has settled: every record
   * read back, a sample of each object's lookups checked against the ids its
   * parents got, the records changed since the run listed — read until two
   * readings agree (`RunVerifier`).
   *
   * The request names the run, never records: its entry in the history says
   * what it created, less what its removals took, and the orgs it read from
   * and wrote to. Refused when the entry is gone, is a simulation's, was
   * recorded before runs kept what they created, has nothing left to read, or
   * is being verified now. Nothing is written to either org. The verdict is
   * kept on the run's entry and recorded in the audit trail, counts only.
   */
  private async handleVerify(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(verifyPayloadSchema, msg, 'forge:verify:error', this.deps);
    if (!parsed) return;
    const { forgeId } = parsed;
    const refuse = (message: string, code: string): void => {
      sendHandlerError(
        this.deps,
        'forge:verify:request',
        'forge:verify:error',
        msg,
        new Error(message),
        { code },
      );
    };

    const entry = this.loadHistory().find((e) => e.forgeId === forgeId);
    if (!entry) {
      refuse('This run is no longer in the Forge history.', 'VERIFY_NOT_IN_HISTORY');
      return;
    }
    const toRead = await this.recordsToVerify(entry, refuse);
    if (!toRead) return;
    const { targetOrgId, withIds, records } = toRead;
    if (this.verifying.has(forgeId)) {
      refuse(
        'The records of this run are being verified already: its verdict shows under the run once it ends.',
        VERIFY_RUNNING,
      );
      return;
    }
    this.verifying.add(forgeId);
    const operationId = `forge-verify-${this.deps.nextId()}`;
    try {
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const verifier = new RunVerifier({
        target: verifiedOrg(conn, 'forge:verify'),
        source: await this.verificationSource(entry.sourceOrgId),
      });
      const window = await windowOfEntry(entry, (part) => this.datedByItsJournal(part, conn));
      const verification = await verifier.verify({
        records,
        remapTable: withIds.idRemapTable ?? {},
        ...window,
        ...(withIds.removalStamps ? { removalStamps: withIds.removalStamps } : {}),
        ...(entry.config?.fieldExclusions ? { fieldExclusions: entry.config.fieldExclusions } : {}),
        ...(entry.config?.fieldMappings ? { fieldMappings: entry.config.fieldMappings } : {}),
        writtenWithout: writtenWithoutByObject(
          entry.writtenWithoutFields ?? [],
          rowsCreated(forgeRunCountsCreated(entry), entry.updatedCount ?? 0),
        ),
        writtenWithoutUnnamed: refusedOtherThanByFilter(entry.writtenWithoutFields ?? []),
        // A lookup the run left empty on a lookup filter's refusal is no
        // broken lookup, nor one the target's automation set during the run.
        ...(entry.lookupsLeftEmptyByFilter
          ? { leftEmptyByFilter: entry.lookupsLeftEmptyByFilter }
          : {}),
        // Nor one a clone of the whole org leaves empty and says so; and what
        // the platform wrote with the run's records is the run's, never more
        // than it wrote.
        leftEmptyByTheRun: lookupsLeftEmptyByTheRun(entry.config?.inputMode === 'org'),
        ...(withIds.idRemapWithTheirRecord
          ? { withTheirRecord: withIds.idRemapWithTheirRecord }
          : {}),
      });
      this.saveHistory(
        this.loadHistory().map((e) => (e.forgeId === forgeId ? { ...e, verification } : e)),
      );
      recordWriteRun(this.deps, {
        action: 'forge_verify',
        module: 'forge',
        operationId,
        orgId: targetOrgId,
        outcome: verification.verdict === 'verified' ? 'success' : 'partial',
        verdict: verification.verdict,
        details: { forgeId, ...verificationTotals(verification) },
      });
      const response = buildResponse(this.deps, msg, 'forge:verify:response', { verification });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} verdict=${verification.verdict}`);
    } catch (err: unknown) {
      recordWriteRun(this.deps, {
        action: 'forge_verify',
        module: 'forge',
        operationId,
        orgId: targetOrgId,
        outcome: 'failure',
        details: { forgeId },
      });
      sendHandlerError(this.deps, 'forge:verify:request', 'forge:verify:error', msg, err, {
        code: 'VERIFY_ERROR',
        retryable: true,
      });
    } finally {
      this.verifying.delete(forgeId);
    }
  }

  /**
   * What a verification of a past run reads, or nothing once `refuse` said
   * why there is none: a simulation's, a run recorded before runs kept what
   * they created, one whose journal is gone, one with nothing left to read,
   * one whose target is no longer registered. The ids of a run past the bound
   * are read from its journal, with what the platform wrote with its records.
   */
  private async recordsToVerify(
    entry: ForgeExecutionResult,
    refuse: (message: string, code: string) => void,
  ): Promise<
    | { targetOrgId: string; withIds: ForgeExecutionResult; records: ForgeRunObjectRecords[] }
    | undefined
  > {
    if (entry.dryRun === true) {
      refuse('A simulation wrote nothing: there is nothing of it to verify.', 'SIMULATION');
      return undefined;
    }
    const targetOrgId = entry.targetOrgId;
    if (!entry.idRemapCreated || !entry.idRemapTable || !targetOrgId) {
      refuse(
        'This run was recorded before Forge kept what a run created: its records cannot be ' +
          `verified. ${RECORDS_TAKEN_BACK_BY}`,
        'VERIFY_NOT_RECORDED',
      );
      return undefined;
    }
    let withIds = entry;
    if (entry.remapInJournal && forgeRunCountsLeft(entry).length > 0) {
      const read = await this.withIdsOf(entry, true);
      if ('gone' in read) {
        refuse(read.gone, 'VERIFY_JOURNAL_GONE');
        return undefined;
      }
      withIds = read.entry;
    }
    const records = entry.remapInJournal && withIds === entry ? [] : forgeRunRecordsLeft(withIds);
    if (records.length === 0) {
      if (entry.undo) {
        refuse(
          `The records this run created were deleted, on ${entry.undo.removedAt}: there is nothing of it to verify.`,
          'ALREADY_REMOVED',
        );
      } else {
        refuse('This run created no record to verify.', 'NOTHING_TO_VERIFY');
      }
      return undefined;
    }
    if (!this.deps.orgManager.getOrg(targetOrgId)) {
      refuse(RUN_ORG_UNREGISTERED_MESSAGE, 'ORG_NOT_FOUND');
      return undefined;
    }
    return { targetOrgId, withIds, records };
  }

  /**
   * Verify the values of what a past run that anonymized created: each copy
   * of an object it anonymized fields of read in the target and set against
   * its source record, read again in the org the run read from
   * (`verifyCloneMasking`) — a value of the source left in an anonymized
   * field, found in another text field, and a contact point that still
   * reaches someone.
   *
   * The request names the run, never records, as Verify's does, and is
   * refused as Verify's is; besides, for a run that did not anonymize, and
   * for one whose source org is gone from the registry. Nothing is written to
   * either org. The verification is kept on the run's entry, held for its
   * attestation, and recorded in the audit trail, counts only.
   */
  private async handleVerifyMasking(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(verifyPayloadSchema, msg, 'forge:verify-masking:error', this.deps);
    if (!parsed) return;
    const { forgeId } = parsed;
    const refuse = (message: string, code: string): void => {
      sendHandlerError(
        this.deps,
        'forge:verify-masking:request',
        'forge:verify-masking:error',
        msg,
        new Error(message),
        { code },
      );
    };
    const entry = this.loadHistory().find((e) => e.forgeId === forgeId);
    if (!entry) {
      refuse('This run is no longer in the Forge history.', 'VERIFY_NOT_IN_HISTORY');
      return;
    }
    // What its graph selected, what it anonymized as it wrote — a parent read
    // from outside the graph, which no node names the fields of —, and the
    // short texts it read: none of them, and there is nothing to compare.
    const values = valuesToVerify(
      anonymizedOfRun(anonymizedFieldsOfGraph(entry.graph), entry.anonymizedAsWritten),
      entry.shortTexts,
      entry.anonymizedAsWritten,
    );
    if (entry.dryRun !== true && (entry.config?.anonymizePII !== true || !values)) {
      refuse(notAnonymizedMessage(entry.config?.anonymizePII === true), NOT_ANONYMIZED);
      return;
    }
    const toRead = await this.recordsToVerify(entry, refuse);
    if (!toRead || !values) return;
    const { targetOrgId, withIds, records } = toRead;
    // A run recorded before it named what it anonymized as it wrote: what
    // its detector chose on an object no node knows the fields of is unsaid,
    // and its copies are counted apart, never compared.
    const fieldsNotRecorded =
      entry.anonymizedAsWritten === undefined ? objectsNoNodeKnows(entry.graph, records) : [];
    const sourceOrgId = entry.sourceOrgId;
    if (!sourceOrgId || !this.deps.orgManager.getOrg(sourceOrgId)) {
      refuse(
        sourceOrgId
          ? 'The org this run read from is no longer registered: its records are what each ' +
              'copy is set against. Connect it again, then verify the values.'
          : 'This run was recorded before Forge kept the org it read from: its copies cannot be ' +
              'set against their source records.',
        'SOURCE_UNAVAILABLE',
      );
      return;
    }
    if (this.verifyingValues.has(forgeId)) {
      refuse(
        'The values of this run are being verified already: what was found shows under the run once it ends.',
        VERIFY_RUNNING,
      );
      return;
    }
    this.verifyingValues.add(forgeId);
    const operationId = `forge-verify-values-${this.deps.nextId()}`;
    try {
      // What each org is sent for it, the check of its connection among them.
      const tallies = { source: new RequestTally(), target: new RequestTally() };
      const [targetConn, sourceConn] = await Promise.all(
        (
          [
            [targetOrgId, tallies.target],
            [sourceOrgId, tallies.source],
          ] as const
        ).map(([orgId, tally]) =>
          tallied(tally, () =>
            getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager),
          ),
        ),
      );
      const named = (orgId: string): { name: string; type?: string } => {
        const org = this.deps.orgManager.getOrg(orgId);
        return {
          name: orgDisplayName(org, orgId),
          ...(org?.orgType ? { type: org.orgType } : {}),
        };
      };
      const config = entry.config;
      const verification = await verifyCloneMasking(
        {
          source: verifiedOrg(sourceConn!, 'forge:verify-masking source'),
          target: verifiedOrg(targetConn!, 'forge:verify-masking'),
        },
        {
          runId: forgeId,
          records,
          remapTable: withIds.idRemapTable ?? {},
          ...values,
          notNamed: fieldsNoNodeNamed(entry.graph, config?.anonymizationMode),
          mode: config?.anonymizationMode ?? 'standard',
          contactPointsNeutralized: entry.contactPoints
            ? entry.contactPoints.neutralized
            : config?.keepContactPoints !== true,
          ...(keptOwnersByName(entry) ? { ownersKept: true as const } : {}),
          ...(config?.fieldMappings ? { fieldMappings: config.fieldMappings } : {}),
          // Recorded as it ended: it began its duration before.
          startedAt: new Date(Date.parse(entry.timestamp) - entry.duration),
          ...(entry.retryOf !== undefined ? { takenUp: true as const } : {}),
          ...(fieldsNotRecorded.length > 0 ? { fieldsNotRecorded } : {}),
        },
        {
          verificationId: operationId,
          target: named(targetOrgId),
          source: named(sourceOrgId),
          tallies,
        },
      );
      this.saveHistory(
        this.loadHistory().map((e) =>
          e.forgeId === forgeId ? { ...e, maskingVerification: verification } : e,
        ),
      );
      this.maskingsHeld?.keep(verification, targetOrgId);
      // Reads only, named and counted: no value and no record id goes in.
      recordWriteRun(this.deps, {
        action: 'masking_verify',
        module: 'forge',
        operationId,
        orgId: targetOrgId,
        outcome: auditOutcomeOf(verification.verdict),
        objects: [],
        details: { forgeId, ...cloneMaskingAuditDetails(verification) },
      });
      const response = buildResponse(this.deps, msg, 'forge:verify-masking:response', {
        verification,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} verdict=${verification.verdict}`);
    } catch (err: unknown) {
      recordWriteRun(this.deps, {
        action: 'masking_verify',
        module: 'forge',
        operationId,
        orgId: targetOrgId,
        outcome: 'failure',
        objects: [],
        details: { forgeId },
      });
      sendHandlerError(
        this.deps,
        'forge:verify-masking:request',
        'forge:verify-masking:error',
        msg,
        err,
        {
          code: 'VERIFY_ERROR',
          retryable: true,
        },
      );
    } finally {
      this.verifyingValues.delete(forgeId);
    }
  }

  /**
   * Save the Id map of a past run whose ids are in its journal: read from
   * there, as the results page writes the map of a run its history entry
   * holds the ids of — object, source id, target id, outcome — and written a
   * piece at a time where the user picks. The request names the run, never
   * records. Refused when the entry is gone, keeps its ids itself (the page
   * writes those), or its journal is gone.
   */
  private async handleExportIds(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(exportIdsPayloadSchema, msg, 'forge:export-ids:error', this.deps);
    if (!parsed) return;
    const refuse = (message: string, code: string): void => {
      sendHandlerError(
        this.deps,
        'forge:export-ids:request',
        'forge:export-ids:error',
        msg,
        new Error(message),
        { code },
      );
    };
    const entry = this.loadHistory().find((e) => e.forgeId === parsed.forgeId);
    if (!entry) {
      refuse('This run is no longer in the Forge history.', RUN_NOT_IN_HISTORY);
      return;
    }
    if (!entry.remapInJournal) {
      refuse(
        'This run keeps its ids in its results: save its Id map from there.',
        'NOT_IN_JOURNAL',
      );
      return;
    }
    // Read from the journal as they are written, a piece at a time; a journal
    // of 1.50 is read whole.
    const paged = await this.idMapRowsInJournal(entry);
    let rows: Iterable<IdMapRow>;
    let close = (): void => {};
    if (paged) {
      rows = paged.rows;
      close = paged.close;
    } else {
      const read = await this.withIdsOf(entry);
      if ('gone' in read) {
        refuse(read.gone, JOURNAL_GONE);
        return;
      }
      rows = idMapRows(read.entry);
    }
    const day = localDay();
    try {
      const outcome = await this.saveDialog.saveStream(
        `sandforge-forge-id-map-${day}.csv`,
        async (append) => {
          await append(idMapCsv([]));
          let written = 0;
          let piece: IdMapRow[] = [];
          for (const row of rows) {
            piece.push(row);
            if (piece.length < ID_MAP_ROWS_PER_WRITE) continue;
            await append(`\n${idMapCsvLines(piece)}`);
            written += piece.length;
            piece = [];
          }
          if (piece.length > 0) await append(`\n${idMapCsvLines(piece)}`);
          return written + piece.length;
        },
        ['csv'],
      );
      const payload =
        outcome.status === 'saved'
          ? { status: 'saved' as const, path: outcome.path, rows: outcome.result }
          : outcome;
      const response = buildResponse(this.deps, msg, 'forge:export-ids:response', payload);
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} status=${outcome.status}`);
    } finally {
      close();
    }
  }

  /**
   * The rows of the Id map of a run whose ids are in its journal, read from
   * the journal as they are written; undefined when the journal cannot give
   * them so — gone, or a journal of 1.50 — and the run is read whole instead.
   */
  private async idMapRowsInJournal(
    entry: ForgeExecutionResult,
  ): Promise<{ rows: Iterable<IdMapRow>; close: () => void } | undefined> {
    const journal = this.runJournal;
    if (!journal || !entry.journalId || entry.journalPart === undefined) return undefined;
    try {
      return await journal.idMapRowsOf(entry.journalId, entry.journalPart);
    } catch (err: unknown) {
      logger.warn(`Forge run journal could not be read: ${extractErrorMessage(err)}`);
      return undefined;
    }
  }

  /**
   * The org a run read from, for its verification to read there what each
   * record pointed at — or why it cannot be read: the run did not keep it, it
   * is no longer registered, or it could not be reached.
   */
  private async verificationSource(
    sourceOrgId: string | undefined,
  ): Promise<SourceOrg | { unavailable: string }> {
    if (!sourceOrgId) {
      return { unavailable: 'This run was recorded before Forge kept the org it read from.' };
    }
    if (!this.deps.orgManager.getOrg(sourceOrgId)) {
      return { unavailable: 'The org this run read from is no longer registered.' };
    }
    try {
      const conn = await getJsforceConnection(
        sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return verifiedOrg(conn, 'forge:verify source');
    } catch (err: unknown) {
      return {
        unavailable: `The org this run read from could not be reached: ${extractErrorMessage(err)}`,
      };
    }
  }

  /**
   * The removal of {@link handleUndo} once the request is known to name a
   * run whose records can be removed: Production Guard, then, when asked,
   * the sweep — alone when nothing of the run is left — then the run itself.
   *
   * It runs under the request's id, as a Seed or a Sync run's removal does, so
   * that the card that asked for it can stop it (`execution:abort`), during
   * the guard's question too (`pending`). Under an id of its own, only Live
   * Operations could.
   *
   * @param asked - Whether the records changed since the run go too, and
   *   whether `plan` is every record the run created (`again`) rather than
   *   what its removals left.
   * @param sweepOf - The run's history entry, when a sweep was asked.
   * @param pending - The hold on the request's id while the guard asks.
   */
  private async removeRun(
    msg: InboundRequest,
    entry: RunToRemove,
    plan: ForgeRunObjectRecords[] | RunRecords,
    asked: {
      includeChanged: boolean;
      again: boolean;
      muteAutomation?: boolean;
      sweepLate?: boolean;
      sweepUntied?: boolean;
      /** Of a clone of the whole org removed without its sweep: its result says what that leaves. */
      wholeOrgNotSwept?: true;
      /**
       * Nothing of the run's own records left: the sets the target's
       * duplicate rules made of them are read again, and taken changed since
       * the run (see `handleUndo`).
       */
      setsAgain?: true;
      /** The relations of contacts the target held whose empty fields the run filled, to empty again. */
      relations: readonly ForgeRelationFilled[];
    },
    sweepOf?: ForgeExecutionResult,
    pending?: PendingStart,
  ): Promise<void> {
    const { includeChanged, again, relations } = asked;
    const { forgeId, targetOrgId } = entry;
    const total = recordsIn(plan);
    /** What it takes of the run's: its records, its sets read again, the relations it filled. */
    const taken = { records: total, sets: asked.setsAgain === true, relations: relations.length };
    const takesRecords = total > 0 || taken.sets || relations.length > 0;
    const refuse = (message: string, code: string): void => this.refuseUndo(msg, message, code);

    // Production Guard judges the delete before anything is read, as on every
    // write path; without it nothing is deleted.
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) {
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: 'forge',
        operationId: msg.id,
        orgId: targetOrgId,
        outcome: 'stopped',
        code: PRODUCTION_GUARD_MISSING.code,
      });
      refuse(PRODUCTION_GUARD_MISSING.message, PRODUCTION_GUARD_MISSING.code);
      return;
    }
    const targetOrg = this.deps.orgManager.getOrg(targetOrgId);
    // The tier the run that wrote them took the org for: a Developer
    // Edition org it may write to is one it may take its records back from.
    const orgTier = guardTierOf(targetOrg);
    // A sweep alone deletes none of the run's records: Production Guard
    // judges its deletes once it has found them. The sets read again are
    // judged before they are read, their number unknown. A removal that only
    // empties relations the run filled is judged on that update.
    const { check, decision } = takesRecords
      ? await consultProductionGuard(guard, {
          orgId: targetOrgId,
          orgTier,
          ...removalJudgedAs({ ...taken, objects: objectsIn(plan) }),
          module: 'forge',
        })
      : { check: undefined, decision: 'allowed' as const };
    if (check && (decision === 'refused' || decision === 'declined')) {
      // No removal started, so no operation id was minted: the request's stands in.
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: 'forge',
        operationId: msg.id,
        orgId: targetOrgId,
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
          'forge:undo',
          'forge:undo:error',
          msg,
          new Error('Operation cancelled by user (confirmation declined).'),
          { code: 'GUARD_DECLINED', retryable: true },
        );
      }
      return;
    }
    // The card's Stop came while the guard asked: the removal does not start.
    if (pending?.signal.aborted) {
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: 'forge',
        operationId: msg.id,
        orgId: targetOrgId,
        outcome: 'stopped',
        guard: decision,
        code: ABORTED_BEFORE_START,
      });
      const stopped: ForgeUndoResult = {
        forgeId,
        status: 'cancelled',
        includeChanged,
        objects: [],
        finishedAt: new Date().toISOString(),
      };
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:undo:response', {
          result: stopped,
          operationId: msg.id,
        }),
      );
      return;
    }

    const operationId = msg.id;
    const description = removalWords(taken);
    const stop = new AbortController();
    sendOperationStarted(this.deps, operationId, 'forge', description, {
      action: 'cleanup_delete',
      orgId: targetOrgId,
    });
    const releaseRun = this.trackRun(operationId, description, stop);
    this.liveTracker?.register(operationId, 'forge', description, total || relations.length);
    /** What the removal failed on, so the registry lists it as failed. */
    let runError: unknown;
    /** The run's other parts, read as the removal begins; let go once it is through. */
    let parts: OtherParts | undefined;
    /** The sweep asked with the removal, in its parts around the run's records; see `sweepOfRemoval`. */
    let sweeping: RemovalSweep | undefined;
    /** What the removal muted of what it fires, when asked. */
    let mutedAutomation: MutedAutomation | undefined;

    try {
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      // The run's span as the target dated it; this machine's clock is never
      // compared with the org's. A run whose journal says what it wrote — one
      // a closed window stopped — is dated by the target from that journal
      // (`datedByItsJournal`). A run the target did not date otherwise —
      // recorded before runs kept it, or whose dates could not all be read
      // back — is dated by its records and by when it was recorded, read on
      // the org's clock as the removal starts.
      const { inJournal } = entry;
      const span =
        entry.writtenBetween ??
        (await this.datedByItsJournal(
          {
            journalId: entry.journalId ?? inJournal?.journalId,
            part: entry.journalPart ?? inJournal?.part,
          },
          conn,
        ));
      // What earlier removals stamped: on the entry, or, for a run whose ids
      // are in its journal, beside the journal.
      const stampedBefore = {
        ...entry.removalStamps,
        ...(inJournal
          ? await this.runJournal
              ?.stampsOf(inJournal.journalId, inJournal.part)
              .catch((err: unknown) => {
                logger.warn(`Forge removal stamps not read: ${extractErrorMessage(err)}`);
                return {};
              })
          : {}),
      };
      // The sweep comes in parts around the run's own records, as a Frozen
      // load's does. Before them, what neither goes with one of them nor
      // waits for one: a record the target's automation hung under one of
      // them after the run's last write — a task or a feed item its
      // asynchronous path opened — would hold its parent back as a record
      // that stays. The removal makes that part once it has read the run's
      // records: a child it deletes under one of them restamps that record
      // when a roll-up counts it, which read afterwards was a change since
      // the run. With them, what goes in cascade, which holds none of them
      // back (`automationMade`). After them, what one of them points at by a
      // lookup the org refuses the delete for — the asset a case of the run
      // names (`afterRemoval`). A cancel during the sweep stops the removal too.
      // The run's other parts, removed apart from this one: what this
      // removal's deletes restamp of their records is kept on each, and what
      // the removals of each had the org create is read as theirs.
      const relationsFilled = relationsFilledIn(entry, relations);
      if (total > 0 || relationsFilled) {
        parts = await this.otherPartsOf(forgeId, targetOrgId, conn);
      }
      const removalSpans = spansOf(entry.removalSpans, parts?.spans);
      // One for the removal and its sweep: what their reads may cost is counted once.
      const dates = datesIn(targetOrgId, entry.journalId);
      if (sweepOf) {
        sweeping = await this.sweepOfRemoval({
          conn,
          dates,
          entry: sweepOf,
          includeChanged,
          sweepLate: asked.sweepLate === true,
          sweepUntied: asked.sweepUntied === true,
          removalSpans,
          signal: stop.signal,
          guard,
          orgTier,
          operationId,
          muted: () => (takesRecords ? undefined : mutedAutomation),
        });
      }
      const sweepParts = sweeping;
      // The sweep reads what it takes and asks Production Guard here, before
      // the lease: a person answering holds no permission set assigned. It
      // deletes at its turn, once the removal has read the run's records.
      await sweepParts?.ask();
      // Asked to mute, the removal reads what its deletes fire, what the sweep
      // deletes among them, and plans the mute from it before it deletes
      // anything: refused on a production org or for a user who cannot assign,
      // it deletes nothing. Planned before the sweep had read, an asset's Flow
      // that refused its delete was left out of a mute that said it had
      // nothing to do. A sweep that goes alone mutes too.
      const sweptObjects = sweepParts?.takes ?? [];
      const removalMute: RunMute | undefined =
        asked.muteAutomation === true && (takesRecords || sweptObjects.length > 0)
          ? await this.removalMute(
              targetOrgId,
              objectsIn(plan),
              // The sets read again, nothing else of the run's left, are
              // what the removal deletes.
              asked.setsAgain ? [...sweptObjects, DUPLICATE_SET_OBJECT] : sweptObjects,
              parts?.parts.flatMap((part) => part.objects) ?? [],
              // Nothing of the run left, the removal takes no set: the sets
              // a sweep that goes alone takes are among what it names.
              entry.runUserId !== undefined && total > 0,
              relations.length > 0,
            )
          : undefined;
      // The lease, taken right before the first delete, once every question
      // is answered, and given back once the removal ends, whatever it ended
      // on: the removal asks what to do of the records its user may not
      // delete once it has read them, and a lease taken before it kept the
      // sets assigned while the question stayed open, for nothing once it was
      // answered no. A stop before then assigns nothing.
      let held: HeldMute | undefined;
      mutedAutomation = removalMute?.muted;
      const takeLease = async (): Promise<void> => {
        const prepared = removalMute?.prepared;
        if (!prepared || stop.signal.aborted) return;
        held = await prepared.acquire(operationId);
        mutedAutomation = held.outcome;
      };
      const org = dates.watching(removalOrg(conn, 'forge:undo'));
      // Nothing of the run to remove: the sweep alone, and no record of the run goes.
      const sweepAlone = async (): Promise<RunRemovalOutcome> => {
        await takeLease();
        await sweepParts?.first();
        await sweepParts?.afterRemoval();
        return NOTHING_REMOVED;
      };
      const outcome: RunRemovalOutcome = await (
        !takesRecords
          ? sweepAlone()
          : removeRunRecords(org, plan, {
              ...runSpanOf(span, entry),
              ...(Object.keys(stampedBefore).length > 0 ? { removalStamps: stampedBefore } : {}),
              ...(removalSpans.length > 0 ? { removalSpans } : {}),
              ...(parts && parts.laterParts.length > 0 ? { laterParts: parts.laterParts } : {}),
              ...(sweepParts
                ? {
                    // The removal's sizes and smaller calls, which the sweep spends with it.
                    sweep: (splitting) => sweepParts.first(splitting),
                    afterRemoval: (splitting) => sweepParts.afterRemoval(splitting),
                    automationMade: sweepParts.automationMade,
                  }
                : {}),
              ...(entry.runUserId ? { runUserId: entry.runUserId } : {}),
              ...(relationsFilled ? { relationsFilled: [relationsFilled] } : {}),
              sayTakenUnderKept: true,
              readWhoChanged: true,
              ofPart: { part: forgeId, ...(entry.created ? { created: entry.created } : {}) },
              ...(parts && parts.parts.length > 0
                ? { otherParts: parts.parts.map((part) => part.alongside) }
                : {}),
              includeChanged,
              onUndeletable: undeletableAsker(this.deps, targetOrgId, 'forge:undo'),
              beforeFirstWrite: takeLease,
              signal: stop.signal,
              onProgress: (settled, of, objectApiName) => {
                const percent = Math.min(100, Math.round((settled / Math.max(of, 1)) * 100));
                sendOperationProgress(this.deps, operationId, percent, settled, of, objectApiName);
                // A removal cancelled from Live Operations finishes its call to the
                // org; the registry has recorded the stop and hears no more of it.
                if (!stop.signal.aborted) {
                  this.deps.infraServices?.backgroundRegistry?.updateProgress(operationId, percent);
                }
                this.liveTracker?.updateProgress(operationId, percent, settled, of, objectApiName);
              },
            })
      ).finally(async () => {
        if (held) mutedAutomation = await held.release();
      });
      if (parts) await this.keepOnOtherParts(parts.parts, outcome);
      // What the sweep did, in all its parts: recorded beside the removal,
      // and what it found made for the run kept for the next one.
      const sweepResult = await sweeping?.settle();
      // A removal after one that marked the run takes what that one left:
      // the result and the audit trail say so, with when it ended. One taking
      // every record again picks up after none.
      const leftBy = again ? undefined : entry.undo?.removedAt;
      // What a call of the run may have written before its answer was lost:
      // in the org maybe, under ids no one knows, and out of this removal's reach.
      const unreachable = entry.unreachable;
      // Of a run cut and taken up, what one part's removal leaves to another:
      // what it kept for the records of a part no removal was asked for yet,
      // which that part's removal takes first, and what an earlier removal
      // of another part left, which records of this one may have held. Each
      // part is removed from its own entry, after its own confirmation. One
      // takes of another only what a record of its own past Draft locks, which
      // its question says: that part's then counts it no more.
      const heldByOtherParts = parts ? heldByOtherPartsOf(outcome.objects, parts.parts) : [];
      const otherPartsLeft = (parts?.parts ?? []).flatMap((part, at) => {
        // What went with a record of this part that locked it is there no more.
        const records = part.records - (outcome.otherPartsTook?.[at]?.length ?? 0);
        return part.undo && records > 0 ? [{ forgeId: part.forgeId, records }] : [];
      });
      // And what a part no removal was asked for yet holds: its own takes it.
      const otherPartsNotRemoved = (parts?.parts ?? []).flatMap((part, at) => {
        const records = part.records - (outcome.otherPartsTook?.[at]?.length ?? 0);
        return !part.undo && records > 0 ? [{ forgeId: part.forgeId, records }] : [];
      });
      const removed: ForgeUndoResult = {
        forgeId,
        status: removalStatusWithRelations(
          removalStatus(outcome.objects, outcome.cancelled),
          outcome.relations,
        ),
        includeChanged,
        objects: outcome.objects,
        ...(outcome.relations ? { relations: outcome.relations } : {}),
        finishedAt: new Date().toISOString(),
        ...(leftBy ? { leftBy } : {}),
        ...(unreachable > 0 ? { mayHaveBeenWritten: unreachable } : {}),
        ...(entry.callsBeside ? { callsBeside: entry.callsBeside } : {}),
        ...(entry.notLookedFor ? { notLookedFor: entry.notLookedFor } : {}),
        ...(mutedAutomation ? { mutedAutomation } : {}),
        ...(heldByOtherParts.length > 0 ? { heldByOtherParts } : {}),
        ...(otherPartsLeft.length > 0 ? { otherPartsLeft } : {}),
        ...(otherPartsNotRemoved.length > 0 ? { otherPartsNotRemoved } : {}),
      };

      // A sweep alone removed none of the run's records: its own entry says what it did.
      if (takesRecords) {
        recordWriteRun(this.deps, {
          action: 'cleanup_delete',
          module: 'forge',
          operationId,
          orgId: targetOrgId,
          outcome: removalAuditOutcome(removed),
          guard: decision,
          objects: [
            ...removalAuditObjects(removed.objects),
            ...relationsAuditObjects(removed.relations),
          ],
          ...(leftBy ? { leftBy } : {}),
          ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
        });
      }

      const result: ForgeUndoResult = {
        ...removed,
        status: removalStatusWithSweep(removed.status, sweepResult),
        ...(sweepResult ? { sweep: sweepResult } : {}),
        ...(asked.wholeOrgNotSwept ? { wholeOrgNotSwept: true as const } : {}),
      };
      if (asked.wholeOrgNotSwept) {
        logger.info(
          'Forge removal: a clone of the whole org deleted without its sweep; what the ' +
            'target’s automation created during the run stays',
        );
      }

      // Marked once records went, cancelled or not, adding to what the
      // removals before it took. Whatever it ended on, the entry keeps the
      // run's records it did not take, which the next removal sets out to
      // take — offered while there are any — with what it wrote to them and
      // when it ran, which the next one reads as its doing, not as changes
      // since the run.
      // The sets read again and none left to take, the removal settles what
      // the last one kept all the same: offered for them, the run would be
      // offered the same removal for ever.
      const mark =
        removalMark(result, total, entry.undo, again) ??
        (asked.setsAgain && entry.undo && result.status !== 'cancelled'
          ? removalMarkSettled(result, entry.undo)
          : undefined);
      const swept =
        sweepResult &&
        sweepMarkOf(sweepResult, new Date().toISOString(), sweepOf?.sweep, sweeping?.counted);
      const stamped = Object.keys(outcome.stamps).length > 0;
      const ran = outcome.span;
      let left: string[] | undefined;
      let leftCounts: Array<{ objectApiName: string; count: number }> | undefined;
      if (inJournal) {
        // Of a run whose ids are in its journal, what is left is kept beside
        // the journal, read again a page at a time, and counted on its entry
        // and its plan, which hold no id; so is what the removal stamped.
        // Taking every record again, what it left is what is left, though it
        // took none: what an earlier removal left no longer says it.
        const taken =
          outcome.objects.some((object) => object.deleted + object.alreadyGone > 0) ||
          (again && mark !== undefined);
        if (taken) {
          leftCounts = await this.runJournal
            ?.keepLeftPages(inJournal.journalId, inJournal.part, outcome.left())
            .catch((err: unknown) => {
              logger.warn(`Forge removal left not kept: ${extractErrorMessage(err)}`);
              return undefined;
            });
        }
        if (stamped) {
          await this.runJournal
            ?.keepStamps(inJournal.journalId, inJournal.part, outcome.stamps)
            .catch((err: unknown) => {
              logger.warn(`Forge removal stamps not kept: ${extractErrorMessage(err)}`);
            });
        }
      } else if ((outcome.gone.length > 0 || (again && mark)) && !isRunRecords(plan)) {
        const gone = new Set(outcome.gone);
        left = plan.flatMap(({ ids }) => ids.filter((id) => !gone.has(id)));
      }
      if (mark || stamped || ran || left || leftCounts || swept) {
        // The history entry and the plan kept of the run say the same of its
        // removals: either may be the one the next removal reads.
        const marked = <T extends RemovalState>(e: T): T => ({
          ...e,
          ...(mark ? { undo: mark } : {}),
          ...(swept ? { sweep: swept } : {}),
          ...(stamped && !inJournal
            ? { removalStamps: { ...e.removalStamps, ...outcome.stamps } }
            : {}),
          ...(ran ? { removalSpans: [...(e.removalSpans ?? []), ran] } : {}),
          ...(left ? { removalLeft: left } : {}),
        });
        await this.keepRemoval(forgeId, marked, leftCounts);
      }

      // The names are for who reads the answer: the entry and the plan were kept without them.
      const named = await automationNames(removalOrg(conn, 'forge:undo'), [
        ...result.objects,
        ...(sweepResult?.objects ?? []),
      ]);
      const response = buildResponse(this.deps, msg, 'forge:undo:response', {
        result: {
          ...result,
          ...named,
          ...(entry.callsFound?.length ? { notices: entry.callsFound } : {}),
        },
        operationId,
      });
      this.deps.broker.postToWebview(response);
      // A sweep alone ends as the sweep did; a sweep stopped part way stops the operation.
      const failed =
        result.status === 'failure'
          ? 'No record this run created could be deleted.'
          : !takesRecords && sweepResult && sweepResult.status !== 'success'
            ? (sweepResult.refusal ?? 'The sweep left records in the org.')
            : undefined;
      if (result.status === 'cancelled' || sweepResult?.status === 'cancelled') {
        sendOperationCompleted(this.deps, operationId, { aborted: true });
        this.liveTracker?.cancel(operationId);
      } else {
        sendOperationCompleted(this.deps, operationId, {
          status: failed && !takesRecords ? 'failure' : result.status,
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
      await sweeping?.settle().catch((err: unknown) => {
        logger.warn(`Forge sweep not recorded: ${extractErrorMessage(err)}`);
      });
      // A mute refused, or a lease that could not be taken, stopped the
      // removal before its first delete.
      const muteRefused = isMuteRefusedError(error) ? error : undefined;
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: 'forge',
        operationId,
        orgId: targetOrgId,
        outcome: muteRefused ? 'stopped' : 'failure',
        guard: decision,
        ...(muteRefused ? { code: muteRefused.code } : {}),
      });
      // Single error channel (see handleDiscover); the completion ends the
      // operation the panels listed as running.
      sendHandlerError(this.deps, 'forge:undo', 'forge:undo:error', msg, error, {
        code: muteRefused?.code ?? 'UNDO_ERROR',
        retryable: true,
      });
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
      this.liveTracker?.fail(operationId, extractErrorMessage(error));
    } finally {
      parts?.close();
      releaseRun(runError);
    }
  }

  /**
   * The run's other parts, as the removal of one of them reads them: the
   * runs in its line (`runsInItsLine`) — the part it resumed, the part a
   * resume took it up with, a retry — that wrote to the same org and have
   * records left, and that no removal is taking now. Each from its history
   * entry, or from the plan kept of it once the history dropped it: a part
   * found in the history alone left the plan of a dropped one unstamped, and
   * its removal kept as changed since the run the parent the other part's
   * removal had restamped. Each with its records, read from its journal a
   * page at a time when its entry keeps no ids, its span as its own removal
   * dates it, what its earlier removals stamped, and what the parts that took
   * it up wrote to it. A part whose journal cannot be read is left out: its
   * own removal says so. With them, when the removals of every part of the
   * run on that org ran, and the parts that took up the one removed.
   */
  private async otherPartsOf(
    forgeId: string,
    targetOrgId: string,
    conn: JournalDatesTarget,
  ): Promise<OtherParts> {
    const closes: Array<() => void> = [];
    const parts: OtherPart[] = [];
    const history = this.loadHistory();
    const listed = new Set(history.map((entry) => entry.forgeId));
    const plans = (await this.keptRemovalPlans()).filter((plan) => !listed.has(plan.forgeId));
    const laterOf = laterPartsReader(
      { history, plans, targetOrgId, ...(this.runJournal ? { journal: this.runJournal } : {}) },
      (err) =>
        logger.warn(`Forge run journal not read for a later part: ${extractErrorMessage(err)}`),
    );
    const spans: ForgeRemovalSpan[][] = [];
    for (const other of await this.runLineOf(forgeId, history, plans)) {
      const entry = history.find((e) => e.forgeId === other);
      const plan = entry ? undefined : plans.find((kept) => kept.forgeId === other);
      // Whatever it has left, a part's removals ran in the org this one reads.
      if ((entry ?? plan)?.targetOrgId === targetOrgId)
        spans.push((entry ?? plan)?.removalSpans ?? []);
      const part = entry
        ? await this.otherPartFromEntry(entry, targetOrgId, conn, await laterOf(other))
        : await this.otherPartFromPlan(plan, targetOrgId, conn, await laterOf(other));
      if (!part) continue;
      if (part.close) closes.push(part.close);
      parts.push(part.part);
    }
    return {
      parts,
      spans: spansOf(...spans),
      laterParts: await laterOf(forgeId),
      close: () => closes.forEach((close) => close()),
    };
  }

  /**
   * The objects of what the run's other parts left in the target, read from
   * the history and the plans kept, without the org: what the removal's
   * question reads the target's automation on (`objectsRemovedOf`), as the
   * removal hands them over ({@link otherPartsOf}).
   */
  private async otherPartObjectsOf(forgeId: string, targetOrgId: string): Promise<string[]> {
    const counts = await this.otherPartCountsOf(forgeId, targetOrgId);
    return [...new Set(counts.map(({ objectApiName }) => objectApiName))];
  }

  /** What the run's other parts left in the target, counted per part and object, as {@link otherPartObjectsOf} reads them. */
  private async otherPartCountsOf(
    forgeId: string,
    targetOrgId: string,
  ): Promise<ForgeRemovalLeftCount[]> {
    const history = this.loadHistory();
    const listed = new Set(history.map((entry) => entry.forgeId));
    const plans = (await this.keptRemovalPlans()).filter((plan) => !listed.has(plan.forgeId));
    const counts: ForgeRemovalLeftCount[] = [];
    for (const other of await this.runLineOf(forgeId, history, plans)) {
      const entry = history.find((e) => e.forgeId === other);
      const kept = entry ? undefined : plans.find((plan) => plan.forgeId === other);
      if ((entry ?? kept)?.targetOrgId !== targetOrgId) continue;
      counts.push(
        ...(entry ? forgeRunCountsLeft(entry) : kept ? forgeRemovalPlanCountsLeft(kept) : []),
      );
    }
    return counts;
  }

  /**
   * The runs in the line of `forgeId`, itself left out: linked on the history
   * entries and on the plans kept of runs the history dropped, and named by
   * the journals of the line's runs, read one at a time as the line reaches
   * them — what ties a plan kept before plans named the run it resumed.
   */
  private async runLineOf(
    forgeId: string,
    history: readonly ForgeExecutionResult[],
    plans: readonly ForgeRemovalPlan[],
  ): Promise<string[]> {
    const runs = [...history, ...plans].map(forgeRunInLine);
    const journal = this.runJournal;
    const journalParts = new Map<string, string[]>();
    for (;;) {
      const { inLine, journals } = runsInItsLine(forgeId, runs, journalParts);
      const unread = journal ? [...journals].filter((id) => !journalParts.has(id)) : [];
      if (!journal || unread.length === 0) {
        return [...inLine].filter((id) => id !== forgeId);
      }
      for (const journalId of unread) {
        journalParts.set(
          journalId,
          await journal.partsOf(journalId).catch((err: unknown) => {
            logger.warn(`Forge run journal parts not read: ${extractErrorMessage(err)}`);
            return [];
          }),
        );
      }
    }
  }

  /** The plans kept of past runs; none when the store cannot be read. */
  private async keptRemovalPlans(): Promise<ForgeRemovalPlan[]> {
    try {
      return (await this.removalPlans?.list()) ?? [];
    } catch (err: unknown) {
      logger.warn(`Forge removal plans could not be read: ${extractErrorMessage(err)}`);
      return [];
    }
  }

  /** Another part of the run, from its history entry: see {@link otherPartsOf}. */
  private async otherPartFromEntry(
    other: ForgeExecutionResult,
    targetOrgId: string,
    conn: JournalDatesTarget,
    laterParts: readonly RunLaterPart[],
  ): Promise<{ part: OtherPart; close?: () => void } | undefined> {
    if (other.targetOrgId !== targetOrgId || !other.idRemapCreated) return undefined;
    if (this.removing.has(other.forgeId) || forgeRunCountsLeft(other).length === 0) {
      return undefined;
    }
    const inJournal =
      other.remapInJournal && other.journalId && other.journalPart !== undefined
        ? { journalId: other.journalId, part: other.journalPart }
        : undefined;
    let plan: ForgeRunObjectRecords[] | RunRecords;
    let close: (() => void) | undefined;
    if (inJournal) {
      const read = await this.journalRecordsOf(inJournal, other.undo);
      if ('gone' in read) return undefined;
      plan = read.records;
      close = read.close;
    } else {
      plan = forgeRunRecordsLeft(other);
    }
    const span =
      other.writtenBetween ??
      (await this.datedByItsJournal({ journalId: other.journalId, part: other.journalPart }, conn));
    return {
      part: {
        forgeId: other.forgeId,
        ...(other.journalId !== undefined ? { journalId: other.journalId } : {}),
        ...(inJournal ? { inJournal } : {}),
        alongside: await this.alongside(
          plan,
          span,
          other,
          other.removalStamps,
          inJournal,
          laterParts,
        ),
        ...(other.undo ? { undo: other.undo } : {}),
        objects: forgeRunCountsLeft(other).map((object) => object.objectApiName),
        records: forgeRunCountsLeft(other).reduce((sum, object) => sum + object.count, 0),
      },
      ...(close ? { close } : {}),
    };
  }

  /**
   * Another part of the run, from the plan kept of it once the history
   * dropped it, as that plan's own removal reads it: see {@link otherPartsOf}.
   */
  private async otherPartFromPlan(
    kept: ForgeRemovalPlan | undefined,
    targetOrgId: string,
    conn: JournalDatesTarget,
    laterParts: readonly RunLaterPart[],
  ): Promise<{ part: OtherPart; close?: () => void } | undefined> {
    if (!kept || kept.targetOrgId !== targetOrgId) return undefined;
    if (this.removing.has(kept.forgeId) || forgeRemovalPlanCountsLeft(kept).length === 0) {
      return undefined;
    }
    const inJournal = kept.inJournal
      ? { journalId: kept.inJournal.journalId, part: kept.inJournal.part }
      : undefined;
    let plan: ForgeRunObjectRecords[] | RunRecords;
    let close: (() => void) | undefined;
    if (inJournal) {
      const read = await this.journalRecordsOf(inJournal, kept.undo);
      if ('gone' in read) return undefined;
      plan = read.records;
      close = read.close;
    } else {
      plan = forgeRemovalPlanLeft(kept);
    }
    const span =
      kept.writtenBetween ??
      (await this.datedByItsJournal(
        { journalId: inJournal?.journalId, part: inJournal?.part },
        conn,
      ));
    return {
      part: {
        forgeId: kept.forgeId,
        ...(inJournal ? { journalId: inJournal.journalId, inJournal } : {}),
        alongside: await this.alongside(
          plan,
          span,
          kept,
          kept.removalStamps,
          inJournal,
          laterParts,
        ),
        ...(kept.undo ? { undo: kept.undo } : {}),
        objects: forgeRemovalPlanCountsLeft(kept).map((object) => object.objectApiName),
        records: forgeRemovalPlanCountsLeft(kept).reduce((sum, object) => sum + object.count, 0),
      },
      ...(close ? { close } : {}),
    };
  }

  /**
   * What a removal of one part reads of another: its records, its span — or,
   * for a part its target did not date, how long it took and when it was
   * recorded — what its earlier removals stamped, on it and beside its
   * journal, and what the parts that took it up wrote to it.
   */
  private async alongside(
    plan: ForgeRunObjectRecords[] | RunRecords,
    span: ForgeWrittenBetween | undefined,
    run: UndatedRun,
    stamped: Record<string, string> | undefined,
    inJournal: { journalId: string; part: number } | undefined,
    laterParts: readonly RunLaterPart[],
  ): Promise<RunPartAlongside> {
    const removalStamps = {
      ...stamped,
      ...(inJournal
        ? await this.runJournal?.stampsOf(inJournal.journalId, inJournal.part).catch(() => ({}))
        : {}),
    };
    return {
      plan,
      span: runSpanOf(span, run),
      ...(Object.keys(removalStamps).length > 0 ? { removalStamps } : {}),
      ...(laterParts.length > 0 ? { laterParts } : {}),
    };
  }

  /**
   * Keep what a removal did to a run on its history entry and on the plan
   * kept of it, as `marked` says it and, for a run whose ids are in its
   * journal, with the counts of what is left.
   */
  private async keepRemoval(
    forgeId: string,
    marked: <T extends RemovalState>(e: T) => T,
    leftCounts: ForgeRemovalLeftCount[] | undefined,
  ): Promise<void> {
    this.saveHistory(
      this.loadHistory().map((e) =>
        e.forgeId === forgeId
          ? { ...marked(e), ...(leftCounts ? { removalLeftByObject: leftCounts } : {}) }
          : e,
      ),
    );
    // A plan with nothing left to remove is dropped: nothing would offer it.
    await this.removalPlans
      ?.update(forgeId, (kept) => {
        const next: ForgeRemovalPlan = {
          ...marked(kept),
          ...(kept.inJournal && leftCounts
            ? { inJournal: { ...kept.inJournal, left: leftCounts } }
            : {}),
        };
        return forgeRemovalPlanHasLeft(next) ? next : undefined;
      })
      .catch((err: unknown) => {
        logger.warn(`Forge removal plan not updated: ${extractErrorMessage(err)}`);
      });
  }

  /**
   * Keep on each of the run's other parts what a removal of one part did to
   * its records, as that part's own removal keeps it: what it left on them
   * (`RunRemovalOutcome.otherPartStamps`), and which are left once some went
   * with the records that locked them (`leftOfOtherPart`). Beside its journal
   * for a part whose ids are there, on its history entry and its kept plan
   * otherwise. Its removal spans are not touched.
   */
  private async keepOnOtherParts(
    parts: readonly OtherPart[],
    outcome: Pick<RunRemovalOutcome, 'otherPartStamps' | 'otherPartsTook'>,
  ): Promise<void> {
    const unkept = (what: string) => (err: unknown) => {
      logger.warn(`Forge removal ${what} of another part not kept: ${extractErrorMessage(err)}`);
    };
    for (const [at, part] of parts.entries()) {
      const { inJournal } = part;
      const stamps = outcome.otherPartStamps?.[at] ?? {};
      const stamped = Object.keys(stamps).length > 0;
      if (stamped && inJournal) {
        await this.runJournal
          ?.keepStamps(inJournal.journalId, inJournal.part, stamps)
          .catch(unkept('stamps'));
      }
      const left = await leftOfOtherPart(
        { ...part, plan: part.alongside.plan },
        outcome.otherPartsTook?.[at] ?? [],
        new Date(),
        this.runJournal,
        unkept('left'),
      );
      if (!left && (!stamped || inJournal)) continue;
      await this.keepRemoval(
        part.forgeId,
        (e) => ({
          ...e,
          ...(stamped && !inJournal ? { removalStamps: { ...e.removalStamps, ...stamps } } : {}),
          ...(left?.mark ? { undo: left.mark } : {}),
          ...(left?.ids ? { removalLeft: left.ids } : {}),
        }),
        left?.counts,
      );
    }
  }

  /**
   * The sweep of a removal, in its parts around the run's own records: what
   * the target's automation made for the run, as its user, that the run's id
   * map does not hold, found (`sweepParts`) — only what is tied to the run's
   * records, what came late or is tied to nothing listed and kept unless the
   * request asks for it (`sweepLate`, `sweepUntied`) — judged by Production
   * Guard as a delete before the first one — refused on a production org, a
   * Developer Edition counting as development — then deleted, children
   * first, until the removal's Cancel. The audit trail records it beside the
   * removal, as a `cleanup_delete` with a `sweep` detail, whatever it ended
   * on, and what it found made for the run is kept for the next one.
   *
   * Swept after the removal, a run's side effects held its records back: a
   * record the automation created under one of them a few seconds after the
   * run's last write — on an asynchronous path, out of the run's span — was
   * a record that stays, and the removal kept its parent "for records that
   * stay". Swept first, it is gone when the removal reads what hangs from
   * the run's records. What a record of the run points at by a lookup the
   * org refuses the delete for goes last, once that record is gone.
   */
  private sweepOfRemoval(context: {
    conn: Parameters<typeof removalOrg>[0];
    dates: MovedDates;
    entry: ForgeExecutionResult;
    includeChanged: boolean;
    sweepLate: boolean;
    sweepUntied: boolean;
    removalSpans: ForgeRemovalSpan[];
    signal: AbortSignal;
    guard: ProductionGuard;
    orgTier: SafetyTier;
    operationId: string;
    /** What a sweep alone muted, which no entry of the removal's records. */
    muted: () => MutedAutomation | undefined;
  }): Promise<RemovalSweep> {
    const { conn, entry } = context;
    const targetOrgId = entry.targetOrgId ?? '';
    const org = sweepOrgOf(conn, 'forge:undo sweep', context.signal);
    return removalSweepOf({
      input: async () => {
        const input = await this.sweepInputOf(entry, conn, context.signal);
        return 'gone' in input ? { refused: input.gone, reason: { code: 'idsGone' } } : input;
      },
      org: context.dates.watching(org),
      options: {
        includeChanged: context.includeChanged,
        removalSpans: context.removalSpans,
        sweepLate: context.sweepLate,
        sweepUntied: context.sweepUntied,
      },
      guard: context.guard,
      guardOf: {
        orgId: targetOrgId,
        orgTier: context.orgTier,
        operation: 'delete',
        module: 'forge',
      },
      onGuardDecision: (result, guard) => {
        const muted = context.muted();
        recordWriteRun(this.deps, {
          action: 'cleanup_delete',
          module: 'forge',
          operationId: `${context.operationId}-sweep`,
          orgId: targetOrgId,
          outcome: result.status === 'refused' ? 'stopped' : result.status,
          ...(guard ? { guard } : {}),
          ...(result.status === 'refused' ? { code: sweepRefusalCode(guard) } : {}),
          objects: sweepAuditObjects(result),
          details: sweepAuditDetails(result, entry.forgeId),
          ...(muted ? { muted: auditMutedOf(muted) } : {}),
        });
      },
      keepMade: async (made, late, gone) => {
        await this.removalPlans?.keepMade(entry.forgeId, made, late, gone).catch((err: unknown) => {
          logger.warn(`Forge sweep finds not kept: ${extractErrorMessage(err)}`);
        });
      },
    });
  }

  /**
   * When a run its history entry does not date wrote to its target, for its
   * sweep to look there: by the records its journal names, as its removal
   * dates it, or, of a run that created none, by when its calls went
   * (`datedByItsCalls`), which may have written some without a word of it.
   */
  private async sweepDatesOf(
    entry: ForgeExecutionResult,
    created: readonly ForgeRunObjectRecords[],
    conn: Parameters<typeof removalOrg>[0],
  ): Promise<ForgeWrittenBetween | undefined> {
    const { journalId, journalPart: part } = entry;
    const dated = await this.datedByItsJournal({ journalId, part }, conn);
    if (dated || created.length > 0) return dated;
    return datedByItsCalls(entry, this.runJournal, () =>
      removalOrg(conn, 'forge:undo-sweep').serverTime(),
    );
  }

  /**
   * What a sweep of a run is told of it, from its history entry: when the
   * target dated its writes, the user it wrote as, what it created, every
   * record its id map holds — read from its journal for a run past the bound
   * — and the lines the platform copied under a quote it synced, which its
   * removal takes and names (`platformCopies`); what the target's automation
   * creates as the run's objects are written, read now; what ties a record to
   * the run (`SweepTies`); and what the other runs of its line created
   * (`sweepPartsBeside`). `gone` when the journal that holds its ids cannot be
   * read.
   */
  private async sweepInputOf(
    entry: ForgeExecutionResult,
    conn: Parameters<typeof removalOrg>[0],
    signal?: AbortSignal,
    over?: ReactionRead,
  ): Promise<SweepInput | { gone: string }> {
    const read = await this.withIdsOf(entry);
    if ('gone' in read) return read;
    const withIds = read.entry;
    const created = forgeRunCreatedRecords(withIds);
    const writtenBetween =
      entry.writtenBetween ?? (over ? undefined : await this.sweepDatesOf(entry, created, conn));
    const otherParts = await this.sweepPartsBeside(entry);
    const remap = new Set(
      Object.values(withIds.idRemapTable ?? {}).map((recordId) => recordId.slice(0, 15)),
    );
    const reader = over?.automation ?? this.targetAutomation;
    const targetOrgId = entry.targetOrgId ?? '';
    let automation: ForgeTargetAutomation | { error: string };
    if (!reader) {
      automation = { error: 'Target automation reader not configured' };
    } else {
      try {
        automation = await new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout(
          'forge:undo-sweep automation',
          () =>
            reader.read(
              targetOrgId,
              created.map((object) => object.objectApiName),
            ),
        );
      } catch (err: unknown) {
        automation = { error: extractErrorMessage(err) };
      }
    }
    return withoutPlatformCopies(
      {
        writtenBetween,
        created,
        remap,
        automation: sweepAutomationOf(automation),
        ...(entry.runUserId ? { runUserId: entry.runUserId } : {}),
        ...(await callsLeftOpen(withIds, this.runJournal)),
        readWhoChanged: true,
        ofPart: entry.forgeId,
        ties: await this.tiesOf({ ...entry, writtenBetween }),
        ...(otherParts.length > 0 ? { otherParts } : {}),
        ...(signal ? { signal } : {}),
      },
      over?.org ?? removalOrg(conn, 'forge:undo-sweep copies'),
    );
  }

  /** A clone as the read of what its target did because of it is told of it (`run:reaction`). */
  reactionRunOf(forgeId: string): ReturnType<ReactionRunOf> {
    const run = cloneReactionRun(
      this.loadHistory().find((entry) => entry.forgeId === forgeId),
      {
        writing: (journalId) => this.journalBusy(journalId, 'remove') !== undefined,
        openCalls: (journalId) => this.runJournal?.openCalls(journalId) ?? [],
        inputOf: (entry, conn, read) => this.sweepInputOf(entry, conn, read.signal, read),
      },
    );
    return Promise.resolve(run);
  }

  /**
   * The other runs in the line of a run — the part a resume took it up with,
   * the part it resumed, a retry — each with what it created, as its sweep is
   * told them (`SweepInput.otherParts`): what hangs from their records alone
   * is theirs. Each is numbered by its part of the journal, or else by its
   * place in the line. One whose ids cannot be read, or that wrote to another
   * org, is left out.
   */
  private async sweepPartsBeside(
    entry: ForgeExecutionResult,
  ): Promise<NonNullable<SweepInput['otherParts']>> {
    const history = this.loadHistory();
    const listed = new Set(history.map((other) => other.forgeId));
    const plans = (await this.keptRemovalPlans()).filter((plan) => !listed.has(plan.forgeId));
    const parts: Array<NonNullable<SweepInput['otherParts']>[number]> = [];
    let place = 0;
    for (const forgeId of await this.runLineOf(entry.forgeId, history, plans)) {
      place++;
      const other = history.find((run) => run.forgeId === forgeId);
      const plan = other ? undefined : plans.find((kept) => kept.forgeId === forgeId);
      if ((other ?? plan)?.targetOrgId !== entry.targetOrgId) continue;
      let created: ForgeRunObjectRecords[] | undefined;
      if (other) {
        const read = await this.withIdsOf(other);
        if (!('gone' in read)) created = forgeRunCreatedRecords(read.entry);
      } else if (plan?.inJournal) {
        const read = await this.planRecordsOf({ ...plan, inJournal: plan.inJournal }, true);
        if (!('gone' in read)) created = read.records;
      } else if (plan) {
        created = plan.objects;
      }
      if (!created) continue;
      parts.push({
        part: other?.journalPart ?? plan?.inJournal?.part ?? place,
        created,
      });
    }
    return parts;
  }

  /**
   * What ties a record to the run, beside the records it created, as the
   * sweep of its removal is told it (`SweepTies`): the records of the other
   * runs of this machine that wrote to its target in its window, this
   * module's (`localRunsOn`) and the others', what its mute kept quiet and
   * what still ran, when its first removal began, and what the sweeps of its
   * earlier removals found made for it, and made late.
   */
  private async tiesOf(entry: ForgeExecutionResult): Promise<SweepTies> {
    const written = entry.writtenBetween;
    const runs = await this.localRunsOn(entry.targetOrgId, written, entry.forgeId);
    if (entry.targetOrgId !== undefined) {
      runs.push(...(await this.otherModuleRuns(entry.targetOrgId, written).catch(() => [])));
    }
    const muted = entry.mutedAutomation;
    const began = removalBeganOf(entry.removalSpans);
    const madeEarlier = await this.removalPlans?.madeOf(entry.forgeId).catch(() => []);
    const lateEarlier = await this.removalPlans?.lateOf(entry.forgeId).catch(() => []);
    return {
      otherRuns: otherRunsInSweep(written, runs),
      ...(muted?.state === 'muted'
        ? { muted: { silenced: muted.silenced, stillRan: muted.stillRan } }
        : {}),
      ...(began ? { removalBegan: began } : {}),
      ...(madeEarlier && madeEarlier.length > 0 ? { madeEarlier } : {}),
      ...(lateEarlier && lateEarlier.length > 0 ? { lateEarlier } : {}),
      ...(entry.sweep?.lastModified ? { countedEarlier: entry.sweep.lastModified } : {}),
    };
  }

  /** The clones kept here that wrote to an org, for the sweep of another run (`clonesOn.ts`). */
  async localRunsOn(
    targetOrgId: string | undefined,
    written: ForgeWrittenBetween | undefined,
    except?: string,
  ): Promise<LocalRun[]> {
    const { removalPlans: plans, runJournal: journals } = this;
    return clonesOn(targetOrgId, written, { history: this.loadHistory(), plans, journals }, except);
  }

  private connectTo(orgId: string): ReturnType<typeof getJsforceConnection> {
    return getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
  }

  /** The runs beside the calls a clone left open, for what the target holds of them to be told. */
  private runsBeside(orgId: string, run: { forgeId: string; journalId?: string }): RunsDuring {
    return runsDuringCalls(
      (written) => this.localRunsOn(orgId, written, run.forgeId),
      (written) => this.otherModuleRuns(orgId, written, run.journalId),
    );
  }

  /** Where the runs of the other modules on an org are read from, for a sweep to be told of them. */
  setOtherModuleRuns(runs: OtherModuleRuns): void {
    this.otherModuleRuns = runs;
  }

  /**
   * The lock a run holds on its journal while it writes it, by the journal's
   * path: the file the command line, the MCP server and every window read.
   * A run of this window takes it as it begins its journal or takes one up,
   * and lets it go once its part has ended; one held by a run of another
   * process refuses the run. A removal of a run's records, or a resume of
   * it, is refused while it is held: a removal would delete under the run
   * what it goes on writing, and two writers would interleave one journal.
   * The lock files beside the journals unless told (`ForgeRunLock.ts`).
   */
  setJournalLocks(locks: ForgeJournalLocks): void {
    this.journalLocks = locks;
  }

  /**
   * Why the run whose journal is `journalId` may not be removed or taken up
   * now, or nothing: a run of this window still writes that journal — a
   * part that resumes it —, or another process holds its lock. The words
   * name the run at work and how to stop it. A lock that cannot be read
   * refuses too: what writes the journal is not known.
   */
  private journalBusy(journalId: string, act: 'remove' | 'resume'): JournalBusy | undefined {
    const here = this.journalsRunning.has(journalId);
    return journalBusyOf(act, here, this.runJournal?.pathOf(journalId), (path) =>
      this.journalLocks.holder(path),
    );
  }

  /**
   * Take the lock of the journal `journalId` for a removal of its run, held
   * until the removal ends: a run that would take the journal up meanwhile
   * is refused, the removal named. A run that took it since `journalBusy`
   * read it refuses the removal, in the same words. A lock that cannot be
   * written costs the removal its lock, as it costs a run, and is said in
   * the log. Nothing when the window keeps no journals.
   *
   * @param act - What is asked of the run, which says why it waits.
   */
  private lockToRemove(
    journalId: string,
    targetOrgId: string | undefined,
    act: JournalAct = 'remove',
  ): { release(): void } | { busy: JournalBusy } | undefined {
    const journal = this.runJournal;
    if (!journal) return undefined;
    let taken: { release(): void } | { busy: ForgeRunLockHolder };
    try {
      taken = this.journalLocks.take(journal.pathOf(journalId), {
        journalId,
        ...(targetOrgId !== undefined
          ? { target: orgDisplayName(this.deps.orgManager.getOrg(targetOrgId), targetOrgId) }
          : {}),
        removes: true,
      });
    } catch (err: unknown) {
      logger.warn(
        `Forge removal: the lock of the run's journal could not be taken (${extractErrorMessage(err)})`,
      );
      return undefined;
    }
    return 'busy' in taken ? { busy: heldBy(act, taken.busy) } : taken;
  }

  /**
   * Read what a sweep asked with a past run's removal would take, for the
   * removal's confirmation to list before the user types the org's name: per
   * object, what the run's user created during the run that its id map does
   * not hold, a few of each by name, what could not be looked at, and why a
   * sweep would be refused. The run is named, never records. Read only.
   */
  private async handleUndoSweep(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(undoSweepPayloadSchema, msg, 'forge:undo-sweep:error', this.deps);
    if (!parsed) return;
    const refuse = (message: string, code: string, extraPayload?: Record<string, unknown>): void =>
      sendHandlerError(
        this.deps,
        'forge:undo-sweep',
        'forge:undo-sweep:error',
        msg,
        new Error(message),
        { code, ...(extraPayload ? { extraPayload } : {}) },
      );
    const entry = this.loadHistory().find((e) => e.forgeId === parsed.forgeId);
    if (!entry) {
      refuse(SWEEP_NEEDS_HISTORY, RUN_NOT_IN_HISTORY);
      return;
    }
    // What the sweep of a run still writing would list is not what its
    // removal would find: refused as the removal is.
    const busy = entry.journalId ? this.journalBusy(entry.journalId, 'remove') : undefined;
    if (busy) {
      refuse(busy.said, RUN_WRITING, { writing: busy.writing });
      return;
    }
    const targetOrgId = entry.targetOrgId;
    if (!entry.idRemapCreated || !targetOrgId) {
      refuse(
        'This run was recorded before Forge kept what a run created: the sweep can delete nothing of it. ' +
          RECORDS_TAKEN_BACK_BY,
        'NOT_RECORDED',
      );
      return;
    }
    try {
      const listing = await new TimeoutManager(SWEEP_LIST_TIMEOUT_MS).withTimeout(
        'forge:undo-sweep',
        async () => {
          const conn = await this.connectTo(targetOrgId);
          const beside = this.runsBeside(targetOrgId, entry);
          const run = await withCallsFound(entry, this.runJournal, async () => conn, beside);
          const input = await this.sweepInputOf(run, conn);
          if ('gone' in input) return input;
          // What the run's earlier removals changed while they ran is no
          // change since the run, as the sweep they ask reads it.
          const org = datesIn(targetOrgId).reading(sweepOrgOf(conn, 'forge:undo-sweep'));
          return listSweep(org, input, entry.removalSpans ?? []);
        },
      );
      if ('gone' in listing) {
        refuse(listing.gone, JOURNAL_GONE);
        return;
      }
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:undo-sweep:response', {
          forgeId: parsed.forgeId,
          listing,
        }),
      );
    } catch (error: unknown) {
      const isTimeout = error instanceof TimeoutError;
      sendHandlerError(this.deps, 'forge:undo-sweep', 'forge:undo-sweep:error', msg, error, {
        code: isTimeout ? 'TIMEOUT' : 'SWEEP_ERROR',
        retryable: true,
      });
    }
  }

  /** Generate a forge execution plan from a graph. */
  private async handlePlanRequest(msg: InboundRequest): Promise<void> {
    if (!this.planGenerator) {
      sendHandlerError(
        this.deps,
        'forge:plan',
        'forge:plan:error',
        msg,
        new Error('Plan generator not configured'),
        { code: 'NOT_INITIALIZED' },
      );
      return;
    }
    const parsed = parsePayload(planRequestPayloadSchema, msg, 'forge:plan:error', this.deps);
    if (!parsed) return;
    const { graph, config } = parsed;
    const operationId = `forge-plan-${this.deps.nextId()}`;
    sendOperationStarted(this.deps, operationId, 'forge', 'Generating execution plan');
    try {
      logger.info('Forge plan generation started');
      const { described, notRead } = await this.readPersonalFields(graph, config);
      const plan = await new TimeoutManager(PLAN_TIMEOUT_MS).withTimeout('forge:plan', () =>
        Promise.resolve(
          // A clone read page by page writes the accounts before the contacts
          // of their relations, unless it copies files, for which it reads all first.
          this.planGenerator!.generate(
            described,
            ordersOfTheRun(described, {
              fromRecords: isRecordScoped(config),
              wholeOrg: config.inputMode === 'org',
              files: parsed.files === true,
            }),
          ),
        ),
      );
      // The graph goes back only when the read named a personal field the
      // page did not have; otherwise the page keeps the graph it holds.
      const response = buildResponse(this.deps, msg, 'forge:plan:response', {
        plan,
        ...(described === graph ? {} : { graph: described }),
        ...(notRead.length > 0 ? { personalFieldsNotRead: notRead } : {}),
      });
      this.deps.broker.postToWebview(response);
      sendOperationCompleted(this.deps, operationId, { waveCount: plan.waves?.length ?? 0 });
    } catch (error: unknown) {
      const isTimeout = error instanceof TimeoutError;
      // One error shown: `forge:plan:error`, what the screen reads. The
      // operation ends as a completion that says it failed, not as
      // `operation:failed`, which would ask for a fix suggestion on top; with
      // no end at all, the recent operations listed it running for good.
      sendHandlerError(this.deps, 'forge:plan', 'forge:plan:error', msg, error, {
        code: isTimeout ? 'TIMEOUT' : 'PLAN_ERROR',
        retryable: isTimeout,
      });
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
    }
  }

  /**
   * The graph Review is to show, with the personal fields of the nodes that
   * know none of their fields read from the source org.
   *
   * A starter template's graph comes without discovery, so none of its nodes
   * named a personal field, and its "Anonymize PII" toggle had nothing to act
   * on. A read that fails or does not answer in time leaves the graph as it
   * came: the plan does not depend on it, and the run reads those fields
   * again when it writes. The objects not read go with it, for Review to say.
   */
  private async readPersonalFields(
    graph: ForgeGraph,
    config: ForgeConfig,
  ): Promise<{ described: ForgeGraph; notRead: string[] }> {
    const { orchestrator } = this;
    const none = (): { described: ForgeGraph; notRead: string[] } => ({
      described: graph,
      notRead: nodesToDescribe(graph).map((node) => node.objectApiName),
    });
    if (!orchestrator) return none();
    const notRead: string[] = [];
    try {
      const described = await new TimeoutManager(PLAN_TIMEOUT_MS).withTimeout(
        'forge:plan:personal-fields',
        (signal) =>
          orchestrator.readPersonalFields(graph, config, signal, (name) => notRead.push(name)),
      );
      return { described, notRead };
    } catch (error: unknown) {
      logger.warn(`Forge personal fields not read: ${extractErrorMessage(error)}`);
      return none();
    }
  }

  /**
   * Answer `forge:classification:request`: how the source org classifies the
   * fields of a run's objects, which Review asks once the run anonymizes. A
   * read only; a refusal of an object is in the answer, not an error.
   */
  private async handleClassificationRequest(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(
      classificationRequestPayloadSchema,
      msg,
      'forge:classification:error',
      this.deps,
    );
    if (!parsed) return;
    const orchestrator = this.orchestrator;
    try {
      const result = orchestrator
        ? await new TimeoutManager(CLASSIFICATION_TIMEOUT_MS).withTimeout(
            'forge:classification',
            (signal) => orchestrator.readClassification(parsed.sourceOrgId, parsed.objects, signal),
          )
        : undefined;
      if (!result) throw new Error('This session cannot read how the org classifies its fields.');
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:classification:response', { ...result }),
      );
      logger.info('Forge classification read', {
        objects: parsed.objects.length,
        classified: result.objects.length,
        refused: result.refused.length,
        requests: result.requests,
      });
    } catch (error: unknown) {
      const isTimeout = error instanceof TimeoutError;
      sendHandlerError(
        this.deps,
        'forge:classification',
        'forge:classification:error',
        msg,
        error,
        { code: isTimeout ? 'TIMEOUT' : 'CLASSIFICATION_ERROR', retryable: true },
      );
    }
  }

  /**
   * Answer `forge:texts-like-names:request`: which texts of a run's objects
   * hold values that read as someone's full name, by a count over the last
   * records of each. A read only; what the org refuses is in the answer.
   */
  private async handleTextsLikeNamesRequest(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(
      classificationRequestPayloadSchema,
      msg,
      'forge:texts-like-names:error',
      this.deps,
    );
    if (!parsed) return;
    const orchestrator = this.orchestrator;
    try {
      const result = orchestrator
        ? await new TimeoutManager(TEXTS_LIKE_NAMES_TIMEOUT_MS).withTimeout(
            'forge:texts-like-names',
            (signal) => orchestrator.readTextsLikeNames(parsed.sourceOrgId, parsed.objects, signal),
          )
        : undefined;
      if (!result) throw new Error('This session cannot read the records of the source org.');
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:texts-like-names:response', { ...result }),
      );
    } catch (error: unknown) {
      const code = error instanceof TimeoutError ? 'TIMEOUT' : 'TEXTS_LIKE_NAMES_ERROR';
      sendHandlerError(
        this.deps,
        'forge:texts-like-names',
        'forge:texts-like-names:error',
        msg,
        error,
        { code, retryable: true },
      );
    }
  }

  /** Generate a compliance report for a graph and framework. */
  private async handleComplianceRequest(msg: InboundRequest): Promise<void> {
    if (!this.complianceService) {
      sendHandlerError(
        this.deps,
        'forge:compliance',
        'forge:compliance:error',
        msg,
        new Error('Compliance service not configured'),
        { code: 'NOT_INITIALIZED' },
      );
      return;
    }
    const parsed = parsePayload(
      complianceRequestPayloadSchema,
      msg,
      'forge:compliance:error',
      this.deps,
    );
    if (!parsed) return;
    const { framework, graph, config, anonymizationRules } = parsed;
    const operationId = `forge-compliance-${this.deps.nextId()}`;
    sendOperationStarted(this.deps, operationId, 'forge', 'Generating compliance report');
    try {
      logger.info('Forge compliance report generation started');
      const report = await new TimeoutManager(COMPLIANCE_TIMEOUT_MS).withTimeout(
        'forge:compliance',
        () =>
          Promise.resolve(
            this.complianceService!.generate(
              framework as ComplianceFrameworkType,
              graph,
              config,
              anonymizationRules,
            ),
          ),
      );
      const response = buildResponse(this.deps, msg, 'forge:compliance:response', { report });
      this.deps.broker.postToWebview(response);
      sendOperationCompleted(this.deps, operationId, { framework });
    } catch (error: unknown) {
      const isTimeout = error instanceof TimeoutError;
      // One error shown: `forge:compliance:error`, what the screen reads. The
      // operation ends as a completion that says it failed, not as
      // `operation:failed`, which would ask for a fix suggestion on top; with
      // no end at all, the recent operations listed it running for good.
      sendHandlerError(this.deps, 'forge:compliance', 'forge:compliance:error', msg, error, {
        code: isTimeout ? 'TIMEOUT' : 'COMPLIANCE_ERROR',
        retryable: isTimeout,
      });
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
    }
  }

  /** Compare metadata schemas between source and target orgs. */
  private async handleMetadataDiffRequest(msg: InboundRequest): Promise<void> {
    if (!this.metadataDiff) {
      sendHandlerError(
        this.deps,
        'forge:metadata-diff',
        'forge:metadata-diff:error',
        msg,
        new Error('Metadata diff service not configured'),
        { code: 'NOT_INITIALIZED' },
      );
      return;
    }
    const parsed = parsePayload(
      metadataDiffRequestPayloadSchema,
      msg,
      'forge:metadata-diff:error',
      this.deps,
    );
    if (!parsed) return;
    const { objectApiNames } = parsed;
    const operationId = `forge-metadata-diff-${this.deps.nextId()}`;
    const review = reviewComparison(this.metadataDiff, parsed, this.deps);
    sendOperationStarted(this.deps, operationId, 'forge', 'Comparing metadata schemas');
    try {
      logger.info('Forge metadata diff started');
      const compared = await new TimeoutManager(METADATA_DIFF_TIMEOUT_MS).withTimeout(
        'forge:metadata-diff',
        (signal) => review.compare(signal),
      );
      const response = buildResponse(this.deps, msg, 'forge:metadata-diff:response', compared);
      this.deps.broker.postToWebview(response);
      logger.info('Forge metadata diff finished', {
        objects: objectApiNames.length,
        differences: compared.diffs.length,
        objectsMissing: compared.diffs.filter((d) => d.issue === 'object_missing').length,
      });
      sendOperationCompleted(this.deps, operationId, { objectCount: objectApiNames.length });
    } catch (error: unknown) {
      const isTimeout = error instanceof TimeoutError;
      // One error shown: `forge:metadata-diff:error`, what the screen reads. The
      // operation ends as a completion that says it failed, not as
      // `operation:failed`, which would ask for a fix suggestion on top; with
      // no end at all, the recent operations listed it running for good.
      sendHandlerError(this.deps, 'forge:metadata-diff', 'forge:metadata-diff:error', msg, error, {
        code: isTimeout ? 'TIMEOUT' : 'METADATA_DIFF_ERROR',
        retryable: isTimeout,
        extraPayload: await review.failed(),
      });
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
    }
  }

  /**
   * Rehearse a run of the graph: read and prepare its rows as the run would,
   * then, once the user has confirmed the calls it costs, create a sample of
   * them in the target, each call rolled back whole, for the platform's own
   * verdict on every row. Refused against a production target, as a run is;
   * one at a time, and never while a run is under way.
   */
  private async handleRehearseRequest(msg: InboundRequest): Promise<void> {
    const rehearser = this.rehearser;
    const refuse = (error: Error, code: string, retryable = false): void =>
      sendHandlerError(this.deps, 'forge:rehearse', 'forge:rehearse:error', msg, error, {
        code,
        retryable,
      });
    if (!rehearser) {
      refuse(new Error('Forge rehearsal is not initialized'), 'NOT_INITIALIZED');
      return;
    }
    const parsed = parsePayload(
      rehearseRequestPayloadSchema,
      msg,
      'forge:rehearse:error',
      this.deps,
    );
    if (!parsed) return;
    const { graph, config, anonymizationRules } = parsed;
    // A clone of the whole org is not rehearsed: the rehearser holds every
    // row it prepares, and a whole org does not fit in memory. Refused before
    // anything is read, as a malformed message is: nothing to audit.
    if (config.inputMode === 'org') {
      refuse(new Error(WHOLE_ORG_REHEARSAL_MESSAGE), WHOLE_ORG_REHEARSAL);
      return;
    }
    /**
     * The rehearsal's entry in the audit trail: what it judged, or why it
     * stopped or failed. It creates records in the target, rolled back with
     * each call — through the target's automation all the same — and a
     * rehearsal declined, failed or not followed by a run left no trace; one
     * whose call was not rolled back left records in the target and nothing
     * that said so. No source: it carries no record anywhere, and keeps no
     * lineage.
     */
    const audited = (
      operationId: string,
      outcome: AuditOutcome,
      more: Pick<WriteRun, 'code' | 'guard' | 'details' | 'objects'> = {},
    ): void =>
      recordWriteRun(this.deps, {
        action: 'forge_rehearse',
        module: 'forge',
        operationId,
        orgId: config.targetOrgId,
        outcome,
        ...more,
      });
    /** Refused before it started: recorded as the path's own stop, under the request's id. */
    const refuseBefore = (error: Error, code: string, retryable = false): void => {
      audited(msg.id, 'stopped', { code });
      refuse(error, code, retryable);
    };
    // The rehearsal's question goes through the guard's channel: without the
    // guard there is nobody to ask, and nothing is sent.
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) {
      refuseBefore(new Error(PRODUCTION_GUARD_MISSING.message), PRODUCTION_GUARD_MISSING.code);
      return;
    }
    const targetOrg = this.deps.orgManager.getOrg(config.targetOrgId);
    const orgTier = guardTierOf(targetOrg);
    const targetName = orgDisplayName(targetOrg, config.targetOrgId);
    // Rolled back or not, the records go through the target's automation: a
    // platform event it publishes at once, a callout it makes, are not taken
    // back. A production org is never rehearsed against.
    if (orgTier === 'production') {
      refuseBefore(
        new Error(
          `${targetName} is a production org, or an org SandForge cannot tell is a sandbox, a ` +
            'scratch org or a Developer Edition org: a rehearsal creates records in those only. ' +
            'Nothing was read or sent.',
        ),
        'PRODUCTION_TARGET',
      );
      return;
    }
    if (this.rehearseOperationId !== null) {
      refuseBefore(
        new Error('A rehearsal is already under way in this window: rehearse once it has ended.'),
        'REHEARSAL_RUNNING',
        true,
      );
      return;
    }
    if (this.executeOperationId !== null) {
      refuseBefore(
        new Error('A Forge run is under way in this window: rehearse once it has ended.'),
        FORGE_RUNNING,
        true,
      );
      return;
    }
    const operationId = `forge-rehearse-${this.deps.nextId()}`;
    const description = 'Rehearsing a forge run';
    this.rehearseOperationId = operationId;
    sendOperationStarted(this.deps, operationId, 'forge', description);
    // Listed in Live Operations, whose Cancel reaches it through the
    // background registry: it stops before its next call, each call being
    // rolled back whole. Never the shared orchestrator, which a run may hold.
    const stop = new AbortController();
    const releaseRun = this.trackRun(operationId, description, stop);
    this.liveTracker?.register(operationId, 'forge', description);
    /** What the rehearsal failed on, so the registry lists it as failed. */
    let runError: unknown;
    /** Whether the person asked confirmed, for the entry's guard decision. */
    let confirmed = false;
    const post = (progress: ForgeRehearsalProgress): void =>
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:rehearse:progress', { ...progress }),
      );
    /** Live Operations' line, call by call: the calls are what a rehearsal costs. */
    const track = (progress: ForgeRehearsalProgress): void => {
      if (progress.phase !== 'rehearsing' || !progress.call || !progress.calls) return;
      const percent = Math.min(100, Math.round(((progress.call - 1) / progress.calls) * 100));
      if (!stop.signal.aborted) {
        this.deps.infraServices?.backgroundRegistry?.updateProgress(operationId, percent);
      }
      this.liveTracker?.updateProgress(
        operationId,
        percent,
        progress.call - 1,
        progress.calls,
        `call ${progress.call} of ${progress.calls}`,
      );
    };
    // The reading phase says each object as the executor moves on: throttled,
    // as a run's progress is. The question and each call are said at once.
    const reading = throttle(post, 100);
    try {
      const automation = await this.automationBeforeTheRun(config.targetOrgId, graph);
      const recordTypeMappings = await this.loadRecordTypeMappings(
        config,
        new AbortController().signal,
        { requests: 0 },
      );
      const rehearsal = await rehearser.rehearse(graph, config, {
        recordTypeMappings,
        anonymizationRules,
        signal: stop.signal,
        onProgress: (progress) => {
          if (progress.phase === 'reading') {
            reading(progress);
            return;
          }
          reading.flush();
          post(progress);
          track(progress);
        },
        confirm: async (plan) => {
          // What the target runs on a parent it sends of an object the graph
          // does not hold is read here, as the run's gate reads it.
          const past =
            'automation' in automation
              ? await automationPastTheGraph({
                  graph,
                  known: automation.automation,
                  objects: plan.objects.map((object) => object.objectApiName),
                  writes: () => true,
                  read: (names) => this.automationOn(config.targetOrgId, names),
                })
              : undefined;
          const answer = await guard.confirmRun({
            stage: 'rehearsal',
            org: targetName,
            orgTier,
            rows: plan.rows,
            sampled: plan.sampled,
            updates: plan.updates.reduce((sum, object) => sum + object.updates, 0),
            calls: plan.calls,
            maxCalls: plan.maxCalls,
            // The updates it sends fire what the target runs on update, inside
            // each call, as the run's own updates would.
            ...firingAsked(
              past ?? automation,
              plan.updates.map((object) => object.objectApiName),
            ),
          });
          if (answer === 'confirmed') {
            confirmed = true;
            return;
          }
          throw new RehearsalStoppedError(
            answer === 'declined' ? 'REHEARSAL_DECLINED' : 'CONFIRMATION_UNAVAILABLE',
            answer === 'declined'
              ? 'The rehearsal was cancelled at its confirmation. Nothing was sent to the target.'
              : 'The rehearsal needed a confirmation, and there was no one to ask. Nothing was ' +
                  'sent to the target.',
          );
        },
      });
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:rehearse:response', { rehearsal }),
      );
      // The run that follows, of the same case, says it was rehearsed first.
      this.trials.note('rehearsal', forgeCaseKey(graph, config));
      // Counts and codes only: a refusal's message and field stay out of the log.
      logger.info('Forge rehearsal', {
        rows: rehearsal.rows,
        sampled: rehearsal.sampled,
        judged: rehearsal.judged,
        passed: rehearsal.passed,
        notJudged: rehearsal.notJudged,
        calls: rehearsal.calls,
        plannedCalls: rehearsal.plannedCalls,
        codes: [
          ...new Set(
            rehearsal.gaps.flatMap((gap) =>
              typeof gap.detail?.statusCode === 'string' ? [gap.detail.statusCode] : [],
            ),
          ),
        ],
      });
      // A run that creates no row asks nothing and sends nothing: allowed,
      // never confirmed.
      audited(operationId, 'success', {
        guard: confirmed ? 'confirmed' : 'allowed',
        details: rehearsalAuditDetails(rehearsal),
      });
      sendOperationCompleted(this.deps, operationId, { status: 'success' });
      this.liveTracker?.complete(operationId);
    } catch (error: unknown) {
      const stopped = error instanceof RehearsalStoppedError ? error : undefined;
      const cancelled = error instanceof RehearsalCancelledError ? error : undefined;
      const kept = error instanceof RehearsalNotRolledBackError ? error : undefined;
      const message = extractErrorMessage(error);
      refuse(
        error instanceof Error ? error : new Error(message),
        stopped?.code ?? (cancelled ? 'REHEARSAL_CANCELLED' : 'REHEARSAL_ERROR'),
        true,
      );
      if (stopped || cancelled) {
        const decision: GuardDecision | undefined =
          stopped?.code === 'REHEARSAL_DECLINED' ? 'declined' : confirmed ? 'confirmed' : undefined;
        audited(operationId, 'stopped', {
          code: stopped?.code ?? 'REHEARSAL_CANCELLED',
          ...(decision ? { guard: decision } : {}),
          ...(cancelled ? { details: { calls: cancelled.calls } } : {}),
        });
        sendOperationCompleted(this.deps, operationId, { aborted: true });
        this.liveTracker?.cancel(operationId);
      } else {
        runError = error;
        // A call the target committed left its records there: counted, per
        // object, as created — the one rehearsal whose writes stayed.
        audited(operationId, 'failure', {
          ...(confirmed ? { guard: 'confirmed' as const } : {}),
          ...(kept
            ? {
                code: 'REHEARSAL_NOT_ROLLED_BACK',
                details: { recordsLeft: kept.ids.length },
                objects: kept.objects.map(({ objectApiName, created }) => ({
                  objectApiName,
                  created,
                  updated: 0,
                  deleted: 0,
                  failed: 0,
                })),
              }
            : {}),
        });
        sendOperationFailed(this.deps, operationId, message, true, {
          extraPayload: { ...connectionToldOf(error) },
        });
        this.liveTracker?.fail(operationId, message);
      }
    } finally {
      reading.flush();
      releaseRun(runError);
      if (this.rehearseOperationId === operationId) this.rehearseOperationId = null;
    }
  }

  /**
   * Read what the target runs on the objects a run of the graph writes — its
   * record-triggered flows and Apex triggers, and the custom permissions their
   * start conditions name — for Review to say before the run writes. Read
   * only; a part the org refuses comes back named in the answer. The read is
   * kept for the run Review's Execute starts, which puts what fires on insert
   * to the user before it reads anything.
   */
  private async handleAutomationRequest(msg: InboundRequest): Promise<void> {
    if (!this.targetAutomation) {
      sendHandlerError(
        this.deps,
        'forge:automation',
        'forge:automation:error',
        msg,
        new Error('Target automation reader not configured'),
        { code: 'NOT_INITIALIZED' },
      );
      return;
    }
    const parsed = parsePayload(
      automationRequestPayloadSchema,
      msg,
      'forge:automation:error',
      this.deps,
    );
    if (!parsed) return;
    const { targetOrgId, graph } = parsed;
    const operationId = `forge-automation-${this.deps.nextId()}`;
    sendOperationStarted(this.deps, operationId, 'forge', "Reading the target org's automation");
    try {
      const read = new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout('forge:automation', () =>
        this.targetAutomation!.readForGraph(targetOrgId, graph),
      );
      this.keepAutomationRead(targetOrgId, graph, read);
      const automation = await this.withDeliverability(targetOrgId, graph, await read);
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:automation:response', { automation }),
      );
      logger.info('Forge target automation read', {
        objects: automation.objectsRead.length,
        objectsWithAutomation: automation.objects.length,
        flows: automation.objects.reduce((sum, o) => sum + o.flows.length, 0),
        triggers: automation.objects.reduce((sum, o) => sum + o.triggers.length, 0),
        conditionsNotRead: automation.conditionsNotRead,
        unread: automation.unread.map((u) => u.part),
        requests: automation.requests,
      });
      sendOperationCompleted(this.deps, operationId, {
        objectCount: automation.objectsRead.length,
      });
    } catch (error: unknown) {
      const isTimeout = error instanceof TimeoutError;
      // One error shown, as the metadata diff shows its own: the operation
      // ends as a completion that says it failed.
      sendHandlerError(this.deps, 'forge:automation', 'forge:automation:error', msg, error, {
        code: isTimeout ? 'TIMEOUT' : 'AUTOMATION_ERROR',
        retryable: isTimeout,
      });
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
    }
  }

  /**
   * Whether the target delivers its emails, as the user the run writes as:
   * within the read's time, the connection's wait among it, and until the
   * run's Stop, which reaches a run still at its gate.
   */
  private async readDeliverability(
    targetOrgId: string,
    signal?: AbortSignal,
  ): Promise<DeliverabilityRead> {
    let onAbort: () => void = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new Error(ABORTED_BEFORE_START_MESSAGE));
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([
        new TimeoutManager(DELIVERABILITY_TIMEOUT_MS).withTimeout(
          'forge:deliverability',
          async () =>
            readEmailDeliverability(
              await getJsforceConnection(targetOrgId, this.deps.orgRegistry, this.deps.orgManager),
            ),
        ),
        aborted,
      ]);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * What Review says of `automation`: with it, whether the target delivers
   * the emails of what fires, read only when something may send one. The read
   * kept for the run does not hold it: the run reads the org again. No Apex
   * runs in a production org, which Review may be asked to read.
   */
  private async withDeliverability(
    targetOrgId: string,
    graph: ForgeGraph,
    automation: ForgeTargetAutomation,
  ): Promise<ForgeTargetAutomation> {
    const org = this.deps.orgManager.getOrg(targetOrgId);
    const updated = objectsUpdatedAfterInsert(graph, {
      leftOut: new Set(graph.nodes.filter(leftOutByTheUser).map((n) => n.objectApiName)),
    });
    const updatedNames = new Set(updated.map((object) => object.objectApiName));
    const { ofRun } = await runEmailsOf({
      read: automation,
      writes: (objectApiName, write) =>
        write === 'insert' || (write === 'update' && updatedNames.has(objectApiName)),
      readDeliverability: () =>
        guardTierOf(org) === 'production'
          ? Promise.resolve(NO_APEX_IN_PRODUCTION)
          : this.readDeliverability(targetOrgId),
      accepted: false,
      target: orgDisplayName(org, targetOrgId),
      run: 'clone',
    });
    return ofRun.read
      ? {
          ...automation,
          deliverability: ofRun.read.reading,
          requests: automation.requests + ofRun.read.requests,
        }
      : automation;
  }

  /**
   * Read what the target runs on the objects whose records a past run's
   * removal deletes, for the removal's confirmation to list before the user
   * types the org's name: what fires before and after a delete, and as an
   * activated order is set back to Draft for its delete. The objects are the
   * ones the run's entry in the history says are left, as the removal takes
   * them — those of every record it created, `again`; the request names the
   * run alone. Read only.
   */
  private async handleUndoAutomation(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(
      undoAutomationPayloadSchema,
      msg,
      'forge:undo-automation:error',
      this.deps,
    );
    if (!parsed) return;
    const refuse = (error: Error, code: string, writing?: ForgeRunWriting): void =>
      sendHandlerError(
        this.deps,
        'forge:undo-automation',
        'forge:undo-automation:error',
        msg,
        error,
        { code, ...(writing ? { extraPayload: { writing } } : {}) },
      );
    const reader = this.targetAutomation;
    if (!reader) {
      refuse(new Error('Target automation reader not configured'), 'NOT_INITIALIZED');
      return;
    }
    const entry = this.loadHistory().find((e) => e.forgeId === parsed.forgeId);
    if (!entry) {
      refuse(new Error('This run is no longer in the Forge history.'), RUN_NOT_IN_HISTORY);
      return;
    }
    if (!entry.targetOrgId) {
      refuse(new Error(ORG_NOT_KEPT), 'NOT_RECORDED');
      return;
    }
    // The objects of a run still writing are not those its removal would take.
    const busy = entry.journalId ? this.journalBusy(entry.journalId, 'remove') : undefined;
    if (busy) {
      refuse(new Error(busy.said), RUN_WRITING, busy.writing);
      return;
    }
    const targetOrgId = entry.targetOrgId;
    try {
      const run = await new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout(
        'forge:undo-automation calls',
        () =>
          withCallsFound(
            entry,
            this.runJournal,
            () => this.connectTo(targetOrgId),
            this.runsBeside(targetOrgId, entry),
          ),
      );
      // Its objects, counted: a run past the bound counts them without its ids.
      const objects = (
        parsed.again === true ? forgeRunCountsCreated(run) : forgeRunCountsLeft(run)
      ).map((object) => object.objectApiName);
      // What a sweep ticked in the confirmation deletes too, and sets nothing
      // back to Draft: the page names its objects, as the list it shows reads
      // them. So do the copies the platform made of the run's lines on an
      // object the run never wrote, which the removal takes with its own —
      // of a run cut and taken up, under the opportunity of another part —,
      // and the sets the target's duplicate rules made of the run's records,
      // which it takes when the run kept its user.
      const otherParts = await this.otherPartObjectsOf(parsed.forgeId, targetOrgId);
      const read = [
        ...new Set([
          ...objectsRemovedOf(objects, otherParts, { userKept: entry.runUserId !== undefined }),
          // Nothing of the run's own records left, the sets its last removal
          // kept are what a removal with the records changed since takes.
          ...(objects.length === 0 && setsMayBeLeft(entry) ? [DUPLICATE_SET_OBJECT] : []),
          ...(parsed.sweptObjects ?? []),
        ]),
      ];
      // The relations it empties again are updated: their object is read too,
      // and the page told of each write, as a relation's delete is another's.
      const drafted = setBackToDraftOf(objects);
      const steps = removalStepsOf(read, drafted, givesRelationsBack(run, parsed.again === true));
      const automation = await new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout(
        'forge:undo-automation',
        () => reader.read(targetOrgId, [...new Set([...read, ...(steps.giveBack ?? [])])]),
      );
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:undo-automation:response', {
          forgeId: parsed.forgeId,
          automation,
          drafted,
          ...(steps.giveBack ? { steps } : {}),
        }),
      );
    } catch (error: unknown) {
      const isTimeout = error instanceof TimeoutError;
      sendHandlerError(
        this.deps,
        'forge:undo-automation',
        'forge:undo-automation:error',
        msg,
        error,
        {
          code: isTimeout ? 'TIMEOUT' : 'AUTOMATION_ERROR',
          retryable: isTimeout,
        },
      );
    }
  }

  /**
   * Count what the removal of a part of a run takes from under the records of
   * its other parts changed since them, for the removal's confirmation. See
   * `answerUndoBeside`. Read only.
   */
  private async handleUndoBeside(msg: InboundRequest): Promise<void> {
    await answerUndoBeside(this.deps, msg, {
      entryOf: (forgeId) => this.loadHistory().find((entry) => entry.forgeId === forgeId),
      keptPlan: (forgeId) => this.keptRemovalPlan(forgeId),
      otherPartObjects: (...of) => this.otherPartObjectsOf(...of),
      readsOn: (conn, ...of) => ({
        org: datesIn(of[1]).reading(removalOrg(conn, 'forge:undo-beside')),
        journalRecords: (...asked) => this.journalRecordsOf(...asked),
        datedByJournal: (journal) => this.datedByItsJournal(journal, conn),
        otherParts: () => this.otherPartsOf(...of, conn),
        alongside: (records, span, run, ...rest) =>
          this.alongside(records, span, run, run.removalStamps, ...rest),
      }),
    });
  }

  /**
   * Read from the target's metadata what will refuse or surprise a run of the
   * graph — its validation and duplicate rules, the fields only it requires,
   * the lookup filters of what the run writes, its daily API budget — for
   * Review to show before anything is read. Read only, and it never stops a
   * run: a part the org refuses comes back named in the answer.
   */
  private async handleGapsRequest(msg: InboundRequest): Promise<void> {
    if (!this.targetGaps) {
      sendHandlerError(
        this.deps,
        'forge:gaps',
        'forge:gaps:error',
        msg,
        new Error('Target gap reader not configured'),
        { code: 'NOT_INITIALIZED' },
      );
      return;
    }
    const parsed = parsePayload(gapsRequestPayloadSchema, msg, 'forge:gaps:error', this.deps);
    if (!parsed) return;
    const { graph, config } = parsed;
    const reader = this.targetGaps;
    const operationId = `forge-gaps-${this.deps.nextId()}`;
    sendOperationStarted(
      this.deps,
      operationId,
      'forge',
      'Reading what the target org holds against the rows',
    );
    try {
      const gaps = await new TimeoutManager(GAPS_TIMEOUT_MS).withTimeout('forge:gaps', () =>
        reader.read(config.sourceOrgId, config.targetOrgId, graph, config),
      );
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:gaps:response', { gaps }),
      );
      // Kinds and counts only: a rule's name and message stay out of the log.
      logger.info('Forge target gaps read', {
        gaps: gaps.gaps.length,
        blocking: gaps.gaps.filter((gap) => gap.severity === 'blocking').length,
        kinds: [...new Set(gaps.gaps.map((gap) => gap.kind))],
        unread: gaps.unread.map((u) => u.part),
        requests: gaps.requests,
      });
      sendOperationCompleted(this.deps, operationId, { objectCount: graph.nodes.length });
    } catch (error: unknown) {
      const isTimeout = error instanceof TimeoutError;
      // One error shown, as the automation read shows its own.
      sendHandlerError(this.deps, 'forge:gaps', 'forge:gaps:error', msg, error, {
        code: isTimeout ? 'TIMEOUT' : 'GAPS_ERROR',
        retryable: isTimeout,
      });
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
    }
  }

  /**
   * List an org's active users who can own a record, by name, for Review to
   * map the owner of the rows to one of the target's. Read only.
   */
  private async handleUsersRequest(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(usersRequestPayloadSchema, msg, 'forge:users:error', this.deps);
    if (!parsed) return;
    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const answer = await conn.query<Record<string, unknown>>(ACTIVE_USERS_SOQL);
      checkApiLimits(conn.limitInfo, 'forge:users query');
      const { users, truncated } = activeUsersOf(answer.records, answer.done === false);
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:users:response', {
          orgId: parsed.orgId,
          users,
          truncated,
        }),
      );
    } catch (error: unknown) {
      sendHandlerError(this.deps, 'forge:users', 'forge:users:error', msg, error, {
        code: 'USERS_ERROR',
      });
    }
  }

  /**
   * What the target already holds of the objects a clone of the whole org
   * copies, about: the org's own figure of each object's records
   * (`/limits/recordCount`), read in one request, for Review to say before
   * the run adds its records to them — and to point at emptying them first.
   * An object the org gives no figure for, or none above zero, is left out.
   */
  private async handleTargetRecordsRequest(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(
      targetRecordsRequestPayloadSchema,
      msg,
      'forge:target-records:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const conn = await getJsforceConnection(
        parsed.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const answer = await new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout(
        'forge:target-records',
        () => conn.request<unknown>(`/services/data/v${conn.version}/limits/recordCount`),
      );
      const figures = recordCountsOf(answer);
      if (!figures) throw new Error('The target org answered its record counts in no form known.');
      const objects = [...new Set(parsed.objectApiNames)]
        .map((objectApiName) => ({ objectApiName, records: figures.get(objectApiName) ?? 0 }))
        .filter(({ records }) => records > 0)
        .sort((a, b) => b.records - a.records || a.objectApiName.localeCompare(b.objectApiName));
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:target-records:response', {
          targetOrgId: parsed.targetOrgId,
          objects,
        }),
      );
    } catch (error: unknown) {
      sendHandlerError(
        this.deps,
        'forge:target-records',
        'forge:target-records:error',
        msg,
        error,
        {
          code: 'TARGET_RECORDS_ERROR',
        },
      );
    }
  }

  /**
   * What Review says of a sample of the whole org before it is simulated
   * (`forge:sample-budget:request`): what every record takes against what
   * the target has left, what a sample may take with the options asked —
   * their defaults while the config copies every record —, the objects it
   * copies whole of itself, and about what drawing it reads of the source
   * (`sampleBudgetPreviewOf`). Reads the `/limits` of both orgs, one request
   * each; nothing is drawn or written.
   */
  private async handleSampleBudgetRequest(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(
      sampleBudgetPayloadSchema,
      msg,
      'forge:sample-budget:error',
      this.deps,
    );
    if (!parsed) return;
    const { graph, config } = parsed;
    try {
      const [storage, source] = await Promise.all([
        this.readTargetDataStorage(config.targetOrgId),
        this.readSourceApiBudget(config, { requests: 0 }),
      ]);
      const budget = sampleBudgetPreviewOf({
        graph,
        options: config.sample,
        ...(config.excludedObjects ? { excludedObjects: config.excludedObjects } : {}),
        storage,
        source,
        maxRecordsPerObject: this.maxRecordsPerObject(),
      });
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:sample-budget:response', {
          targetOrgId: config.targetOrgId,
          budget,
        }),
      );
    } catch (error: unknown) {
      sendHandlerError(this.deps, 'forge:sample-budget', 'forge:sample-budget:error', msg, error, {
        code: 'SAMPLE_BUDGET_ERROR',
      });
    }
  }

  /**
   * What the query of the SOQL tab chooses as the roots of a clone from
   * records, before Discover (`forge:previewRoots`): read as the run reads
   * them, by its own statement — their ids alone, in the query's order or by
   * Id, to one past the most the run takes, or to the query's LIMIT when the
   * run takes that many. One request of the source, two past a page. A query
   * that cannot choose records is refused before anything is read, in the
   * words its run would be refused in (`ROOTS_QUERY_REFUSED`).
   *
   * The filter Review → Controls may add on the object later is not known
   * yet: the run reads its roots under it too, and may choose fewer.
   */
  private async handlePreviewRoots(msg: InboundRequest): Promise<void> {
    const parsed = parsePayload(
      previewRootsPayloadSchema,
      msg,
      'forge:previewRoots:error',
      this.deps,
    );
    if (!parsed) return;
    const { sourceOrgId, soqlQuery } = parsed;
    const cap = parsed.maxRoots ?? this.maxRoots();
    const asked = rootsQueryOf(soqlQuery);
    if ('issue' in asked) {
      const stop = rootsQueryRefusedStop(asked.issue, undefined);
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:previewRoots:error', {
          code: stop.code,
          message: stop.message,
          retryable: false,
          soqlQuery,
        }),
      );
      return;
    }
    const { objectApiName, query } = asked;
    try {
      const conn = await getJsforceConnection(
        sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const take = query.limit !== undefined && query.limit <= cap ? query.limit : cap + 1;
      const { records, pages } = await new TimeoutManager(ROOTS_PREVIEW_TIMEOUT_MS).withTimeout(
        'forge:previewRoots',
        () =>
          queryAllPages<Record<string, unknown>>(
            {
              query: async (q) => conn.query<Record<string, unknown>>(q),
              queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
            },
            rootsStatement(objectApiName, query, undefined, cap),
            take,
          ),
      );
      checkApiLimits(conn.limitInfo, `forge:previewRoots ${objectApiName}`);
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'forge:previewRoots:response', {
          sourceOrgId,
          soqlQuery,
          objectApiName,
          cap,
          chosen: Math.min(records.length, cap),
          more: records.length > cap,
          ...(query.limit !== undefined ? { limit: query.limit } : {}),
          ...(query.orderBy !== undefined ? { orderBy: query.orderBy } : {}),
          requests: pages,
        }),
      );
    } catch (error: unknown) {
      sendHandlerError(this.deps, 'forge:previewRoots', 'forge:previewRoots:error', msg, error, {
        code: 'ROOTS_PREVIEW_ERROR',
        retryable: true,
        extraPayload: { soqlQuery },
      });
    }
  }

  /**
   * `sandforge.forge.maxRoots`: the most records a clone from a query takes
   * as its roots, 1 to {@link FORGE_ROOTS_MAX}; {@link FORGE_ROOTS_DEFAULT}
   * when the setting is not a number.
   */
  private maxRoots(): number {
    const value = this.deps.services?.getSandforgeSetting?.<unknown>(
      'forge.maxRoots',
      FORGE_ROOTS_DEFAULT,
    );
    return rootsCapOf(typeof value === 'number' ? value : undefined, FORGE_ROOTS_DEFAULT);
  }

  /**
   * `config` with the most roots a clone from a query takes, when it clones
   * the records its query chooses and names none: the setting's, filled in
   * before anything reads the config, so that its discovery, its simulation
   * and its run are set up alike — their cache key and their fingerprint
   * take it in. Any other config as it is.
   */
  private withMaxRoots<C extends ForgeConfig>(config: C): C {
    if (config.inputMode !== 'soql' || config.queryScope !== 'records') return config;
    if (config.maxRoots !== undefined) return config;
    return { ...config, maxRoots: this.maxRoots() };
  }

  /**
   * What a clone from the records a query chooses is handed besides its
   * config (`ForgeRunOptions.roots`), so that what its simulation chose is
   * what its run writes:
   *
   * - a simulation keeps the roots it reads under the fingerprint of its
   *   choices (`forge-roots/<fingerprint>.json` in the extension's storage),
   *   the last read for them, kept a day; a table emptied or filled since,
   *   its objects discovered again, leaves them the same;
   * - a run of the same setup takes them up and writes those ids rather
   *   than read its query again — a record made in between is not written,
   *   one deleted is said gone. One more than a day old is swept as the
   *   run starts, or was as the panels opened: what it held is handed in
   *   its place (`planPastItsDay`), the run reads its query again and says
   *   it (`readAgain`);
   * - a run that resumes another reads its roots from its journal, and is
   *   handed no plan;
   * - a retry writes the roots of the run it retries (`runToRetry`), whatever
   *   their age, rather than its simulation's or its query's: that run wrote
   *   under them, and the records its query chooses now may be others.
   *
   * Every run is handed what the source has left of its daily requests,
   * read once (one request, counted with the run's): its read of what the
   * roots reach is held to a tenth of it. A source that would not say holds
   * it to 2 000. The simulations' roots a day old or more go as a run
   * starts: they are a production's ids.
   *
   * A window that keeps no storage keeps no roots, and its run reads its
   * query again; the run says so in its result as any run that read them.
   */
  private async rootsOfTheRun(run: {
    graph: ForgeGraph;
    config: ForgeConfig;
    anonymizationRules: ForgeAnonymizationRules | undefined;
    readCeiling: number;
    dryRun: boolean;
    resumes: boolean;
    /** Of a retry, the roots the run it retries wrote under. */
    retried?: StoredRoots;
    lookup: { requests: number };
  }): Promise<ForgeRunOptions['roots']> {
    const { config } = run;
    if (!isRecordScoped(config) || config.inputMode !== 'soql') return undefined;
    const source = await this.readSourceApiBudget(config, run.lookup);
    const sourceRequestsLeft = 'unread' in source ? undefined : source.remaining;
    const handed: NonNullable<ForgeRunOptions['roots']> =
      sourceRequestsLeft !== undefined ? { sourceRequestsLeft } : {};
    if (run.retried && !run.resumes) {
      const { objectApiName, ids, sha256, readAt, query } = run.retried;
      return {
        ...handed,
        plan: {
          version: 1,
          sourceOrgId: config.sourceOrgId,
          fingerprint: '',
          objectApiName,
          ...(query ? { query } : {}),
          from: 'query',
          readAt,
          ids,
          sha256,
        },
        planOfTheRunRetried: true,
      };
    }
    const storagePath = this.runJournal?.storagePath;
    if (storagePath === undefined || run.resumes) return handed;
    const now = new Date();
    await this.sweepRootPlansOf(storagePath, now);
    const fingerprints = this.planFingerprintsOfRun(run);
    const [fingerprint] = fingerprints;
    const keepAt = dryRunRootPlanPathOf(storagePath, fingerprint);
    if (run.dryRun) return { ...handed, keepAt, fingerprint };
    const plan = await rootPlanKeptUnder(storagePath, fingerprints);
    // Swept past its day — just now, or as the panels opened —, what the
    // simulation held is handed in its place, for the run to say it as it
    // reads its query again: it read the query again saying nothing. Roots
    // a simulation kept since are written in their place.
    const pastItsDay = fingerprints.map((kept) => this.rootPlansSwept.get(kept)).find(Boolean);
    return {
      ...handed,
      fingerprint,
      ...(plan ? { plan } : pastItsDay ? { planPastItsDay: pastItsDay } : {}),
    };
  }
}
