#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * sandforge-clone — headless clone CLI, of one record or of whole tables.
 *
 * Wraps the production discovery + scoped-execute pipeline so devs can
 * run a Forge from the terminal without opening VSCode. The script
 * delegates org auth to the `sf` CLI (`sf org display`) and reuses the
 * exact same orchestrator/executor as the wizard.
 *
 * `--object` (with `--where`) clones whole tables instead of a record, as the
 * panel runs a query: the executor is handed what the panel's orchestrator
 * hands it for the same config (`forgeExecuteOptions`), and reads and writes
 * each table a page at a time, its journal on disk.
 *
 * A run printed with `--json` and saved to a file can be taken back: `--remove`
 * deletes from the target the records that run created, with the removal the
 * wizard runs from its History.
 *
 * Runs from a checkout of the repository, at its root, after `pnpm install`
 * and `pnpm build:shared`.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
 *     --record <recordId> --source <alias> --target <alias>
 *     [--depth direct|full|custom] [--custom-depth <n>]
 *     [--max <n>] [--anonymize] [--dry-run]
 *   pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
 *     --object Account --where "<condition>" --object Contact --where "<condition>" \
 *     --source <alias> --target <alias> [--dry-run] [--resume <journal>]
 *   pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
 *     --remove <summary.json> --target <alias> [--include-changed] [--accept-automation]
 *       [--leave-undeletable] [--json]
 *       [--preview] [--sweep | --sweep-list] [--sweep-late] [--sweep-untied] [--sweep-user <id>]
 *       [--audit <file>]
 *   pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
 *     --verify <summary.json> --target <alias> [--source <alias>] [--values [--out <file>]
 *       [--max-requests <n>]] [--json] [--audit <file>]
 *
 * Example:
 *   pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
 *     --record 500XX00000000001AAA \
 *     --source SOURCE-UAT --target TARGET-DEV \
 *     --depth custom --custom-depth 5 --max 50 --dry-run
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join as joinPath, resolve as resolvePath, sep } from 'node:path';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import { z } from 'zod';
import { countRequests, loadOrg, makeConn, type SfOrg } from './sfSession.js';
import { journalDirOf } from './journalDir.js';
import { SfSessionError } from './sfFailure.js';
import {
  envWords,
  ownOptionWords,
  relayHoldsToItsPlan,
  relayTakes,
  relayedBy,
  relayedByAnEnvironment,
} from './relayWords.js';
import {
  idsOf,
  laterPartsOf,
  machineSpanOf,
  mergedPreviewObjects,
  mergedUndoObjects,
  runPartsOf,
  spansOf,
  stillLeft,
  type RunPart,
} from './cloneRunParts.js';
import { fileConfigStore } from './fileConfigStore.js';
import { refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { elapsedSince } from './elapsedSince.js';
import { confirm } from './prompt.js';
import { runExitCode } from './exitCodes.js';
import { onStopSignal, sayInterrupted, stopExitCode, type StopSignal } from './stopSignals.js';
import { maxRequestsOf, outOf } from './dataopsVerify.js';
import { valuesOfSummary, verifyValuesOfRun } from './cloneValues.js';
import { auditOutcomeOf } from '../src/modules/dataops/maskingVerification.js';
import { cloneMaskingAuditDetails } from '../src/modules/forge/forgeMaskingVerify.js';

import type {
  EmailSender,
  ForgeAdminChangeGroup,
  ForgeAutomationWrite,
  ForgeBulkJobPastMute,
  ForgeConfig,
  ForgeConfigInput,
  ForgeContactPointKind,
  ForgeContactPointsReport,
  ForgeDecisionApplied,
  ForgeDepth,
  ForgeFieldExclusionUnmatched,
  ForgeFieldRefusal,
  ForgeFilesReport,
  ForgeGap,
  ForgeGraph,
  ForgeLeftOutReason,
  ForgeOrphanParentsCapped,
  ForgeOwnersChoice,
  ForgeOwnersReport,
  ForgePlan,
  ForgeRemovalFilesLeft,
  ForgeRemovalLeftCount,
  ForgeRemovalSpan,
  ForgeRunObjectRecords,
  ForgeSampleDraw,
  ForgeSampleOptions,
  ForgeSampleWindow,
  ForgeSamplingProgress,
  ForgeSweepClasses,
  ForgeSweepLeftClass,
  ForgeSweepListing,
  ForgeSweepMark,
  ForgeSweepResult,
  ForgeTargetAutomation,
  ForgeTemplateInput,
  ForgeUndoObjectResult,
  ForgeUndoStatus,
  ForgeReadRecords,
  ForgeRootsQuery,
  RecordTypeGiven,
  WholeOrgSample,
  WholeOrgSampleBudget,
  WholeOrgSampleDropReason,
  WholeOrgSampleResult,
  WholeOrgSampleRoots,
  WholeOrgSamplePartialMaster,
  WholeOrgSampleWholeReason,
  WithoutRecordTypeWhy,
} from '@sandforge/shared';
import {
  BYTES_PER_MB,
  FORGE_ROOTS_DEFAULT,
  FORGE_ROOTS_MAX,
  FORGE_SAMPLE_DEFAULTS,
  FORGE_SAMPLE_MAX_LAST_DAYS,
  FORGE_SAMPLE_MAX_ROOT_WHERE,
  FORGE_SAMPLE_MAX_STRATA,
  FORGE_SAMPLE_STRATUM_PATTERN,
  FORGE_MAX_RECORDS_PER_OBJECT_BOUND,
  FORGE_READ_CEILING_PER_OBJECT,
  adminChangesOf,
  emailsPerInsertOf,
  forgeGapParts,
  FILE_COPY_CEILING_MB,
  FILE_COPY_DEFAULT_MAX_MB,
  fileCopyRefusal,
  forgeConfigSchema,
  forgeConfigSchemaStrict,
  forgeDepthSchema,
  forgeRemovalPlanLeft,
  forgeRunCreatedRecords,
  forgeRunLinkedKept,
  forgeSampleStrataSchema,
  forgeSampleWindowBound,
  forgeTemplateSchema,
  removalBypassesOf,
  sweepTakenObjects,
  forgeWriteHeaders,
  formatFileSize,
  isDeveloperEdition,
  isFileBodiedObject,
  leftOutAsEmptyTable,
  mergeGaps,
  removalRisksOf,
  soqlRootIssueWords,
  soqlRootQuery,
  soqlRootQueryIssue,
  soqlWhereFragmentSchema,
  withForgeClassification,
  ANONYMIZE_EVERYTHING_FLAG,
  ANONYMIZATION_ENV,
  commandLineRunMode,
  type RunAnonymizationMode,
} from '@sandforge/shared';
import {
  DEFAULT_MAX_NODES,
  GraphDiscoveryService,
  holdsAPlace,
} from '../src/modules/forge/GraphDiscoveryService.js';
import type {
  DiscoveryPhase,
  GraphDiscoveryDeps,
  ObjectDescribe,
} from '../src/modules/forge/GraphDiscoveryService.js';
import { ForgePlanGenerator } from '../src/modules/forge/ForgePlanGenerator.js';
import { forgeExecuteOptions } from '../src/modules/forge/ForgeOrchestrator.js';
import type { GlobalObject } from '../src/modules/checkpoint/checkpointScope.js';
import {
  WholeOrgDryRunStop,
  carriedOf,
  nothingToClone,
  pricedOfTheDryRun,
  wholeOrgConfirmationOf,
  type WholeOrgCarried,
  type WholeOrgPriced,
} from '../src/modules/forge/wholeOrgRun.js';
import type {
  WholeOrgAllowance,
  WholeOrgConfirmation,
} from '../src/core/precheck/ProductionGuard.js';
import { BulkJobLostError, forgeBulkWrite } from '../src/modules/forge/forgeBulkWrite.js';
import { LostBulkJobs, type LostBulkJob } from '../src/modules/forge/lostBulkJobs.js';
import { jsforceBulk } from '../src/core/engine/jsforceBulk.js';
import { bulkJobSeconds } from '../src/core/engine/bulkJobCost.js';
import { OWNER_ONLY_FILE_MODE, shutOwnerOnlySync } from '../src/core/storage/ownerOnlyFiles.js';
import { objectsUnderDuplicateRules } from '../src/modules/seed/seedDuplicateRules.js';
import { ForgeAbortedError, ForgeExecutor } from '../src/modules/forge/ForgeExecutor.js';
import { ownerMapRefusalOf } from '../src/modules/forge/ownerMapRefusal.js';
import { ForgeStops } from '../src/modules/forge/ForgeStops.js';
import { cursorPages, queryAllPages } from '../src/modules/forge/queryAllPages.js';
import { controllersOf, fieldBoundsOf } from '../src/modules/forge/describeBounds.js';
import {
  matchFieldExclusions,
  withObjectsLeftOut,
} from '../src/modules/forge/stages/ScopeResolver.js';
import { isNotFound } from '../src/modules/forge/ForgeMetadataDiff.js';
import {
  runAnonymization,
  type ForgeAnonymizationMethods,
  type PIIFieldInfo,
} from '../src/modules/forge/ForgeAnonymizer.js';
import {
  runDecisionsOf,
  whySkippedRowsIgnored,
  type ForgeRunDecisions,
} from '../src/modules/forge/stages/RunDecisions.js';
import type {
  ExecuteOptions,
  ExecutionSummary,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  ForgeSampleStream,
  ForgeWriteBoundary,
  ForgeWriteGateAnswer,
  WholeOrgBoundary,
  FieldInfo,
  TargetObjectInfo,
} from '../src/modules/forge/ForgeExecutor.js';
import {
  SAMPLE_PLAN_MAX_AGE_MS,
  SamplePlan,
  SamplePlanError,
  adoptSamplePlan,
  dryRunPlanDirOf,
  lastDryRunPlan,
  removeSamplePlan,
  runPlanDirOf,
  sweepSamplePlans,
} from '../src/modules/forge/sample/samplePlanStore.js';
import type { SampleBudgetTerms } from '../src/modules/forge/sample/sampleDrawing.js';
import { automationRoomOf, type RoomPerRecord } from '../src/modules/forge/fitBudget.js';
import {
  sampleBudgetTermsOf,
  type SampleAllowances,
} from '../src/modules/forge/sample/sampleBudget.js';
import {
  RecordTypeMapper,
  namespaceMismatchWarning,
  namespaceMismatches,
} from '../src/modules/sync/RecordTypeMapper.js';
import type { RecordTypeInfo, RecordTypeMapping } from '../src/modules/sync/RecordTypeMapper.js';
import {
  PIIDetector,
  contactPointOf,
  personalFieldsByApiName,
} from '../src/core/precheck/PIIDetector.js';
import {
  readOrgClassification,
  toolingReadOf,
} from '../src/core/precheck/readOrgClassification.js';
import { forgeClassificationLines } from '../src/modules/forge/forgeClassification.js';
import {
  formatSaveError,
  saveErrorDetail,
  toSaveOutcomes,
} from '../src/core/common/existingRecordMatch.js';
import { parseRecordTypeInfos } from '../src/core/metadata/recordTypeAvailability.js';
import { readRecordTypePicklists } from '../src/core/metadata/recordTypePicklists.js';
import { describePicklistChange } from '../src/modules/forge/stages/RecordTypePicklists.js';
import { describeCurrencyReplaced, orgCurrencyOf } from '../src/core/common/recordCurrencies.js';
import { splitAllowanceAnswerOf } from '../src/core/common/governorLimit.js';
import { ForgeFilesRefusedError } from '../src/modules/forge/stages/FileCopier.js';
import {
  insertFile,
  readFileBody,
  remainingFileStorageMB,
} from '../src/modules/forge/fileTransfer.js';
import {
  objectsRemovedOf,
  removalOrg,
  NOTHING_REMOVED,
  removeRunRecords,
  setBackToDraftOf,
  type RemovalPreviewObject,
  type RunPartAlongside,
  type RunRemovalOptions,
  type RunRemovalOutcome,
  type UndeletableObject,
} from '../src/modules/forge/ForgeRunRemoval.js';
import { DUPLICATE_SET_OBJECT } from '../src/modules/forge/duplicateRecordSets.js';
import {
  removalAuditObjects,
  removalAuditOutcome,
  removalStatus,
  removalStatusWithSweep,
} from '../src/modules/forge/removalOutcome.js';
import {
  SWEEP_LEAD_MS,
  SWEEP_LOOK_BOUND,
  SWEEP_TRAIL_MS,
  listSweep,
  sweepAuditDetails,
  sweepAuditObjects,
  sweepAutomationOf,
  sweepCountsOf,
  sweepMarkOf,
  sweepParts,
  type SweepInput,
  type SweepOptions,
  type SweepOrg,
  type SweepParts,
  type SweepTies,
} from '../src/modules/forge/ForgeRunSweep.js';
import { MADE_KEPT_PER_OBJECT, madeKept } from '../src/modules/forge/sweepTies.js';
import {
  compositeConnectionOf,
  compositeReader,
} from '../src/modules/checkpoint/compositeQueries.js';
import { nodeSyncRunCreations, type SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import { readRunUser } from '../src/modules/sync/runUser.js';
import { SEED_RUNS_DIR } from '../src/modules/seed/SeedRunCreations.js';
import {
  ABORTED_BEFORE_START,
  noteRunBegun,
  noteRunWritten,
  recordWriteRun,
} from '../src/modules/audit/auditTrail.js';
import type { AuditDeps, WriteRun } from '../src/modules/audit/auditTrail.js';
import { auditCliRun } from './auditTrail.js';
import {
  cloneOrgReaction,
  observePartOf,
  orgReactionJson,
  orgReactionSaid,
} from './orgReactionCli.js';
import { auditOrgReactionOf, orgReactionHelp } from '../src/modules/audit/orgReaction.js';
import {
  RUN_CANCELLED,
  auditTalliesOf,
  cancelledRunOutcome,
  contactPointsAudit,
  forgeAuditObjects,
  forgeCarried,
} from '../src/modules/forge/forgeAudit.js';
import { refusedFormsLines } from '../src/modules/forge/stages/contactPointForms.js';
import { ForgeRunAudit } from '../src/modules/forge/forgeRunAudit.js';
import { finishedRunStatus, type ForgeRunStatus } from '../src/modules/forge/runResult.js';
import {
  TargetAutomationReader,
  answerOf,
  automationLines,
  targetAutomationQueries,
  toolingAnswersOf,
  toolingCompositeBody,
  toolingRetrievesOver,
  type QueryAnswer,
} from '../src/modules/forge/TargetAutomationReader.js';
import {
  TargetGapReader,
  gapFieldOf,
  gapLines,
  gapsWithAnswers,
  toolingQueriesOver,
  type GapDecisions,
} from '../src/modules/forge/TargetGapReader.js';
import {
  DEFAULT_MAX_TOTAL,
  ForgeRunGateError,
  type ForgeRunGateErrorCode,
  automationRefusal,
  deliverabilityPartOf,
  EMAILS_NOT_ACCEPTED,
  bypassesToAssign,
  countedEmailChecksOf,
  emailCheckLines,
  emailRefusal,
  emailsUncountedOf,
  insertsOf,
  objectsUpdatedAfterInsert,
  removalAutomationLines,
  removalAutomationRefusal,
  runBypassesOf,
  limitsOfOrg,
  readDataStorage,
  readEmailLimits,
  removalRiskLines,
  sendersOfNothingWritten,
  sendersOfNothingWrittenLine,
  automationBytesOf,
  storageCheckOf,
  rowBytesOf,
  storageCountedOf,
  storageCountedWords,
  storageRoomMB,
  storageRefusal,
  storageTakesWords,
  writePlanLines,
  writePlanOf,
  forgeWriteBudgetOf,
  readApiBudget,
  takeCheckpointFirst,
  apiBudgetRefusal,
  API_BUDGET_EXCEEDED,
  CHECKPOINT_REFUSED,
  formatMB,
  readBoundStopOf,
  SAMPLE_PLAN_GONE,
  SAMPLE_PLAN_MISMATCH,
  sampleGateErrorOf,
  sampleGateStopOf,
  sampleStorageUnreadStopOf,
  wholeOrgDryRunOf,
  wholeOrgFilesOf,
  wholeOrgLeftOutOf,
  wholeOrgWritePlanOf,
  type ApiBudget,
  type ApiBudgetCheck,
  type DataStorage,
  type ForgeGateStop,
  type StorageCheck,
  type WholeOrgDryRun,
  type WholeOrgFilesCheck,
  type WritePlan,
} from '../src/modules/forge/ForgeRunGate.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../src/core/engine/lockedRows.js';
import { writtenWithWords } from '../src/core/common/platformRecords.js';
import {
  isExcludedFromCopy,
  isNeverCopied,
  isNeverCopiedWhenPicked,
} from '../src/modules/forge/excludedObjects.js';
import { neverClonedRootWords } from '../src/modules/forge/neverClonedRoot.js';
import {
  noUserCreates,
  readCreateFacts,
  whyNotCreatableOver,
  type CreateFactsDeps,
  type NotCreatableBy,
} from '../src/modules/forge/targetCreators.js';
import { beforeRunFailedWords } from '../src/modules/checkpoint/beforeRunCheckpoint.js';
import {
  CHECKPOINT_FIRST_FLAGS,
  checkpointEstimateLines,
  checkpointFirstArgs,
  checkpointFirstHelp,
  checkpointOrgOf,
  checkpointRefusedWords,
  checkpointSettledLines,
  checkpointStopWords,
  checkpointTakenLines,
  commandCheckpoints,
  type CommandCheckpointAsk,
  type CommandCheckpoints,
} from './beforeRunCheckpoint.js';
import {
  dryRunMuteOf,
  isMuteRefusedError,
  muteForRun,
  muteLeaseRequests,
  muteLines,
  muteOrgOf,
  mutePlannedAgainOf,
  narrowedMuteLines,
  narrowedRunMute,
  planMute,
  type HeldMute,
  type MutePlannedAgain,
  type RunMute,
} from '../src/modules/forge/AutomationMuteLease.js';
import { writesOfTheRows, type RunWrites } from '../src/modules/forge/writesOfTheRows.js';
import { partialSummaryOf } from '../src/modules/forge/interruptedRun.js';
import {
  ForgeRunJournal,
  SUMMARY_IDS_BOUND,
  nodeRunJournal,
  withUnattributed,
} from '../src/modules/forge/ForgeRunJournal.js';
import type { ForgeRunPartEnd, ForgeRunResumeHead } from '../src/modules/forge/ForgeRunJournal.js';
import type { ForgeRunStore } from '../src/modules/forge/ForgeRunStore.js';
import {
  forgeRunStopWords,
  forgeRunWriting,
  forgeRunWritingWords,
  lockForgeRun,
  type ForgeRunLockHolder,
} from '../src/modules/forge/ForgeRunLock.js';
import type { LinkedLock } from '../src/modules/checkpoint/linkedLock.js';
import {
  noRootsStop,
  rootsExceededStop,
  rootsQueryWithLimit,
  rootsStatement,
  rootsThatFit,
  type ForgeRootsOptions,
} from '../src/modules/forge/stages/QueryRoots.js';
import {
  RootPlanError,
  openRootPlan,
  type RootPlan,
} from '../src/modules/forge/roots/rootPlanStore.js';
import {
  inFlightLines,
  inFlightTargetOf,
  uncertainRows,
  unnamedUncertainRows,
  type InFlightReconciliation,
} from '../src/modules/forge/ForgeInFlight.js';
import {
  forgeRunFingerprint,
  sameRunSetup,
  sampleFingerprintOf,
} from '../src/modules/forge/runFingerprint.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { FORGE_CHOICES_FILE_KEYS } from '@sandforge/shared';
import type { ForgeRehearsal } from '@sandforge/shared';
import {
  auditMutedOf,
  gapLiftedBy,
  stillRunningOf,
  type MutedAutomation,
  type MutedAutomationAlsoLifted,
} from '@sandforge/shared';
import {
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
  runEmailsOf,
} from '../src/modules/forge/targetDeliverability.js';
import type {
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunCheckpointRequest,
  RunCheckpointTaken,
} from '@sandforge/shared';
import {
  OTHER_ORG,
  RUN_WRITING,
  refusalOfSummary,
  refusedLine,
  refusedRemovalSummary,
  refusedSummary,
  refusedSummaryWords,
  wouldBeRefusedJson,
  wouldBeRefusedLine,
  type RunRefusal,
} from './runRefused.js';
import { UNDELETABLE_NOT_LEFT, undeletableAnswer } from './undeletableAnswer.js';
import { rehearsalExecutorDeps } from '../src/modules/forge/rehearsal/RehearsalWriter.js';
import { targetRecordTypesOf } from '../src/modules/forge/rehearsal/ForgeRehearser.js';
import { validationRulesOf } from '../src/modules/forge/rehearsal/rehearsalGaps.js';
import {
  RehearsalNotRolledBackError,
  rehearse,
  type RehearsalPlan,
} from '../src/modules/forge/rehearsal/rehearse.js';
import type { ForgeRunVerification } from '@sandforge/shared';
import {
  lookupsLeftEmptyByTheRun,
  RunVerifier,
  verificationTotals,
  verifiedOrg,
  writtenWithoutByObject,
  type SourceOrg,
} from '../src/modules/forge/RunVerifier.js';
import { holdOutputWhole } from './wholeOutput.js';
import { commandOf, typedWord } from './invocation.js';

export interface CliArgs {
  /**
   * The record a clone of one record starts from, the first of those named
   * of a clone of several (`roots.ids`); undefined for a clone of whole
   * tables, of the records a query chooses, or of the whole org.
   */
  record: string | undefined;
  /**
   * Of a clone from records, the records it takes as its roots, each cloned
   * with what the clone of that record copies: those a query chooses
   * (`--query`), or several named one by one (`--record` given more than
   * once). undefined for any other clone.
   */
  roots?: CliRoots;
  /**
   * The tables a clone of whole tables reads (`--object`, each with its
   * `--where`), the first the one discovery starts from; undefined for a
   * clone of one record.
   */
  tables: TableArg[] | undefined;
  source: string;
  target: string;
  /**
   * How far discovery walks from the record or the first table, or `all`:
   * the whole org, every object the target can take, from no record and no
   * table (`--depth all`).
   */
  depth: ForgeDepth;
  customDepth: number;
  /** Discovery node cap; undefined leaves the service default in place. */
  maxNodes: number | undefined;
  maxRecordsPerObject: number | undefined;
  anonymize: boolean;
  /**
   * What the run anonymizes when it does: `everything` with
   * `--anonymize-everything` or `SANDFORGE_ANONYMIZATION=everything`, the
   * names, addresses, birthdates and long texts too; `standard` otherwise.
   */
  anonymizationMode: RunAnonymizationMode;
  /**
   * Whether `--anonymize` or `--no-anonymize` said it. A clone of the whole
   * org that neither says anonymizes when its source is a production org, as
   * its Organization record says it once read.
   */
  anonymizeGiven: boolean;
  /**
   * Write without the question a clone of the whole org asks before its
   * first write (`--yes`). Without it and with no terminal to answer, the
   * clone is refused at its gate, nothing written.
   */
  yes: boolean;
  /**
   * Write email addresses and phone numbers as the source holds them
   * (`--keep-contact-points`). Off, every row has them neutralized first.
   */
  keepContactPoints: boolean;
  dryRun: boolean;
  /** Print the objects discovery reached and stop, without reading a row. */
  listObjects: boolean;
  /** Enable upsert path on objects with externalId fields (skips DUPLICATE_VALUE on re-runs). */
  upsert: boolean;
  /** Single-hop orphan parent expansion when a required FK is out-of-graph. */
  expandOrphans: boolean;
  /**
   * The most parents from outside the run `--expand-orphans` copies
   * (`--max-orphans`); undefined leaves the executor's 20. Past it, the rows
   * that cannot be written without one are refused, and the summary says how
   * many parents were left and of which objects.
   */
  maxOrphans?: number;
  /** Let the target's assignment rules apply to the records the run writes (`Sforce-Auto-Assign: TRUE`). */
  applyAssignmentRules: boolean;
  /** Skip the pre-execute target preflight (counts existing rows on target). */
  skipPreflight: boolean;
  /** Emit JSON summary on stdout (machine-readable for CI integration). */
  json: boolean;
  /** Exit 3, not 0, when the run was partial (`--fail-on-partial`), as Sync and Seed do. */
  failOnPartial: boolean;
  /**
   * Where the run writes its summary as it goes (`--summary`): after each
   * object, then whole once it ends, or once Ctrl-C stopped it. undefined =
   * no file.
   */
  summary: string | undefined;
  /** Per-object field exclusions: { Account: ['Description', 'NumberOfEmployees'] }. */
  fieldExclusions: Record<string, string[]>;
  /** Objects the clone leaves out, whether discovery reaches them or the run would add them. */
  excludedObjects: string[];
  /** Source User Id → target User Id remap for OwnerId. */
  ownerMappings: Record<string, string>;
  /**
   * Whose the records go in as past `--owner-map` (`--owners same|me`), the
   * flag's or the file's; undefined = each kind of clone's own default.
   */
  owners?: ForgeOwnersChoice;
  /** Per-object SOQL WHERE filter: { Case: "Status = 'Open' AND CreatedDate > LAST_N_DAYS:30" }. */
  objectSoqlFilters: Record<string, string>;
  /** Per-object source→target field rename: { Account: { 'Region__c': 'Region__pc' } }. */
  fieldMappings: Record<string, Record<string, string>>;
  /** Output path for the remap-table CSV (sourceId,targetId). undefined = no export. */
  remapCsv: string | undefined;
  /**
   * Copy the files attached to the cloned records (`--files`): the largest
   * file copied, and whether the files were accepted as they are
   * (`--files-as-is`). undefined = no file is read.
   */
  files: { maxFileSizeMB: number; acceptedAsIs: boolean } | undefined;
  /**
   * Write although the target runs automation as the clone inserts its
   * records, or could not say what it runs (`--accept-automation`).
   */
  acceptAutomation: boolean;
  /**
   * Write although the target delivers every email what still runs sends, or
   * would not say whether it does (`--accept-emails`). `--accept-automation`
   * never stands for it: it is the flag a CI script passes on every run.
   */
  acceptEmails: boolean;
  /**
   * Mute the target's automation for the run through its own bypass
   * (`--mute-automation`): the permission sets holding it assigned to the
   * user the run writes as for the run alone, taken back as it ends.
   */
  muteAutomation: boolean;
  /**
   * Take a checkpoint of what the run writes before its first write
   * (`--checkpoint-first`): the days it is kept and the objects left out of
   * it. undefined = none.
   */
  checkpointFirst?: RunCheckpointRequest;
  /** The most records a run may write in all; past it, nothing is written (`--max-total`). */
  maxTotal: number;
  /**
   * The most rows of one object a read takes; past it, the object is said
   * truncated (`--max-records-per-object`).
   */
  readCeiling: number;
  /**
   * Rows a page of a read holds (`SANDFORGE_FORGE_PAGE_SIZE`): a diagnostic,
   * which reads every statement through the org's cursor in pages of it.
   */
  pageSize?: number;
  /**
   * Rehearse the clone instead of writing it (`--rehearse`): a sample of its
   * rows created in the target in calls each rolled back whole, for the
   * platform's verdict on every one. Nothing stays in the target.
   */
  rehearse: boolean;
  /**
   * The decisions taken in Review's Gaps row, from `--config` or `--template`:
   * picklist values mapped, defaults, cuts, record types mapped, rows held
   * back, gaps ignored. undefined = none.
   */
  decisions: ForgeRunDecisions | undefined;
  /** The method of each personal-data category, from `--template`; none given takes the defaults. */
  anonymizationRules: ForgeAnonymizationMethods;
  /** The personal fields `--template` anonymizes on each object; undefined = discovery's choice. */
  anonymizeFields: Array<{ objectApiName: string; fieldNames: string[] }> | undefined;
  /** The file the run's choices were read from, as its output names it. */
  choicesFrom: { flag: ChoicesFlag; path: string } | undefined;
  /**
   * The file the run's entry in the audit trail goes to (`--audit`), the
   * store the panel keeps its trail in; undefined = no entry.
   */
  audit: string | undefined;
  /**
   * The run to take up where it stopped (`--resume`): its journal's file, or
   * its run id in the journal directory. undefined = a run of its own.
   */
  resume: string | undefined;
  /**
   * With `--resume`, write the rows of the calls the run had under way when
   * it stopped that the target may already hold (`--write-uncertain`): each
   * may then be there twice. Without it, such a resume is refused.
   */
  writeUncertain: boolean;
  /**
   * A sample of the whole org that fits the target rather than every record
   * (`--fit share` and its `--fit-*` flags); undefined copies every record.
   */
  sample?: CliSample;
}

/** A sample of the whole org as the line asks it: see {@link sampleArgsOf}. */
export interface CliSample {
  /**
   * The options as the line gives them, `--max-total` among them — its
   * default too, which bounds the sample as it bounds any run — and the
   * folder of the plan `--fit-plan` replays, resolved.
   */
  options: ForgeSampleOptions;
  /**
   * Whether `--max-total` was given rather than left at its default: a
   * target that would not say its storage is drawn against the records
   * asked, never against a default nobody asked for.
   */
  maxTotalGiven: boolean;
}

/** A clone from records as the line asks it: see {@link rootsArgsOf}. */
export interface CliRoots {
  /**
   * The query that chooses the records (`--query`): as typed, its object,
   * and its WHERE, ORDER BY and LIMIT as the run reads them. Absent of
   * records named one by one.
   */
  query?: { soql: string; objectApiName: string; roots: ForgeRootsQuery };
  /** The records named one by one, each once, of one object. Absent of a query. */
  ids?: string[];
  /** The most records the run takes as its roots: `--max-roots`, or {@link FORGE_ROOTS_DEFAULT}. */
  cap: number;
  /**
   * The plan of the roots (`--roots-plan`), resolved: where a dry run keeps
   * the records it chose, and where a run takes them from.
   */
  plan?: string;
  /** The most records the run reads in all before it writes (`--max-read-total`). */
  readTotal?: number;
}

/** The flags that read a run's choices from a file. */
type ChoicesFlag = '--config' | '--template';

const HELP = `sandforge clone — Forge a clone of one record, or of whole tables, from a source org
to a target sandbox, or remove what a run of it created.

Examples (SRC and DEV stand for the sf aliases of your orgs):
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts --record RECORD_ID --source SRC --target DEV --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts --record RECORD_ID --source SRC --target DEV --summary clone-summary.json
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts --remove clone-summary.json --target DEV

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --record <id> --source <alias> --target <alias> [options]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --query "<SOQL>" | --record <id> --record <id>... \\
    --source <alias> --target <alias> [--max-roots <n>] [--roots-plan <file>]
    [--max-read-total <n>] [options]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --object <ApiName> [--where <condition>] [--object <ApiName> [--where <condition>]]... \\
    --source <alias> --target <alias> [options]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --depth all --source <alias> --target <alias> [--fit share] [--dry-run] [--yes]
    [options]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --remove <summary.json> --target <alias> [--include-changed] [--accept-automation]
      [--mute-automation] [--leave-undeletable] [--json]
      [--preview] [--sweep | --sweep-list] [--sweep-late] [--sweep-untied] [--sweep-user <id>]
      [--audit <file>]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --verify <summary.json> --target <alias> [--source <alias>]
      [--values [--out <file>] [--max-requests <n>]] [--json] [--audit <file>]

  Run from the repository root of a checkout, after pnpm install and
  pnpm build:shared.

  The target must be a sandbox or a Developer Edition org (a Trailhead
  playground is one). Its Organization record says which, and any other
  org, an org whose edition it does not say included, is refused as a
  production org before anything is written or deleted. --dry-run and
  --list-objects only read, and run against any org.

  Before it reads a row, the clone says what the target runs on the objects
  it writes: its active record-triggered flows, Apex triggers, Process
  Builder processes and workflow rules, per object and write, with what of
  them sends messages (SENDS MESSAGES) or runs after commit; its assignment
  and duplicate rules; and what keeps a flow from starting for the user the
  run writes as, and whether that user holds it (with --json, under
  targetAutomation). When any of them fires as the clone inserts its
  records, or as it updates those it writes a second time — a lookup
  filled in once its record exists, an order or a contract given back its
  status — or the target would not say what it runs, nothing is written
  unless --accept-automation is given. A bypass the user does not hold is
  given with the permission set of the target that holds it, which
  --mute-automation assigns for the run alone, under a lease.

  It then says what the target holds against the rows, read from its
  metadata: its active validation rules and what keeps them quiet, its
  active duplicate rules and whether each blocks an insert or lets it
  through, the fields only the target requires that the clone does not
  write, the lookup filters of the lookups it writes, and the daily API
  requests the target has left against those the run takes (with --json,
  under targetGaps). A gap a decision of --config or --template answers —
  a default given to a field only the target requires — is said answered
  by it, as Review shows it decided, and no longer BLOCKING (answeredBy,
  with --json). None of it stops the clone. With --dry-run --json,
  adminChanges lists, for whoever administers the target, the changes to its
  metadata that would let the rows go in as they are — a picklist value to
  add to a record type, a field to lengthen, a rule to turn off — grouped by
  object and record type, each with its step in Setup; the clone makes none.

  Once every row is read and before the first is written, the clone counts
  the records it is about to write, per object, and the data storage they
  take by the sizes Salesforce documents, and the daily API requests they
  take, with those of a checkpoint taken first and of the record types read
  back after. It writes nothing past --max-total, nor more than the target's
  data storage or its daily API requests have left. It says the emails the
  target's flows send as the records go in, against the daily limits it has
  left — a Developer Edition's email alerts counted against its single emails
  too — and writes nothing past them: a record whose flow fails in the save
  is refused there, and the org's own emails stop for the day. What sends
  and could not be read — a flow's definition refused or past the read's
  bound, a flow a package installed, which the org lets no one read — is
  said not counted (with --dry-run --json, under writePlan.emailsUncounted),
  and refuses nothing: --accept-automation already covers it.

Required:
  --record <id>          Source record ID (any object a clone writes — prefix detected automatically);
                         may come from --template instead; --query (below)
                         clones the records a query chooses, --object whole
                         tables. A record no clone starts from — users and
                         their access, setup, a file —, or of an object no
                         user can create in the target, is refused before a
                         row is read (ROOT_NEVER_CREATED), exit 1, with what
                         to start from
  --source <alias>       sf CLI alias of the source org
  --target <alias>       sf CLI alias of the target sandbox

Clone records and what each reaches, in place of one --record:
  --query "<SOQL>"       the records a query chooses, each cloned with what the
                         clone of that record copies: a record they share is
                         read and written once, and a record of the query's
                         object they name comes as a parent, as a clone of one
                         record brings it. The query is SELECT Id FROM <Object>
                         [WHERE …] [ORDER BY …] [LIMIT n]; its WHERE chooses
                         the records and filters no other read. They are read
                         by their ids first, ORDER BY Id unless the query
                         orders them: a LIMIT without an order would choose
                         other records each time. A GROUP BY, HAVING, OFFSET,
                         FOR, WITH, USING SCOPE, UPDATE or an aggregate would
                         have the clone read other records than the query
                         returns, and is refused (ROOTS_QUERY_REFUSED), exit 2.
                         Not with --record, --object, --where, --depth all, or
                         --fit and the flags a sample is drawn by.
  --record <id> --record <id>...
                         records named one by one, of one object, each cloned
                         with what the clone of that record copies
  --max-roots <n>        the most records a run takes this way, 1 to 2000
                                                          (default: 200)
                         A query that chooses more, without a LIMIT, is refused
                         before anything else is read (ROOTS_EXCEEDED), exit 1:
                         add ORDER BY CreatedDate DESC, Id DESC LIMIT <n> to
                         take the newest, narrow its WHERE, or raise
                         --max-roots; past
                         2000, copy a sample of the whole org (--depth all
                         --fit share) with a filter on its roots. A query that
                         chooses none is refused too (NO_ROOTS), exit 1.
  --roots-plan <file>    a dry run keeps there the records its query chose, in
                         place of what a dry run before it kept; a run given it
                         writes those records and no other: one the query
                         chooses after the dry run is not written, and one
                         deleted since is said gone. A plan of another org,
                         another query or records, or whose ids changed, is
                         refused (ROOTS_PLAN_MISMATCH), and one that is not
                         there (ROOTS_PLAN_GONE), exit 2; a plan a day old or
                         more has the query read again, and the run says so.
                         Not with --resume: a run taken up writes the records
                         its journal names.
  --max-read-total <n>   the most records the run reads in all before it
                         writes                                (default: 50000)
                         It holds every record it reads until it writes. Past
                         it, refused with nothing written
                         (READ_BOUND_EXCEEDED), exit 1: fewer records, a
                         shallower --depth, --exclude-object, or a higher bound.
                         The read of what the records reach is held besides to
                         a tenth of the requests the source has left today
                         (API_BUDGET_EXCEEDED), exit 1.
                         The run says where its records came from, what its
                         read came to in records and requests of the source,
                         per object how its rows came in — the records, those
                         read under them, those they name —, and the records
                         written of those chosen; with --json, under roots,
                         reads and each object of readByObject (origin,
                         readUnder). --verify says how many of them the target
                         holds.

Clone whole tables, in place of --record:
  --object <ApiName>     a table to clone; repeat for more. The first is where
                         discovery starts, and each other must be in its graph
                         (--depth, --max-nodes): a parent one of them points at,
                         or a child that hangs from one. Every other object
                         discovery reaches is left out. A table no clone
                         writes — users and their access, setup, a record's
                         history, feed or sharing rows, a file — is refused
                         before a row is read (TABLE_NEVER_CLONED), exit 2.
  --where <condition>    the rows of the --object before it: a SOQL condition,
                         written without WHERE         (default: every row)
                         It narrows that table alone: every other --object is
                         read whole, whatever rows the first keeps. For records
                         with what each of them reaches — the accounts of an
                         industry with their contacts, opportunities and cases
                         — give --query "SELECT Id FROM Account WHERE Industry
                         = 'Energy'" instead.
                         The run is the panel's run of a query: each table read
                         with the org's cursor in the order of its ids and
                         written a page at a time, so the run holds a page of
                         rows whatever a table holds, and keeps what it wrote in
                         its journal as it goes; --resume reads each table after
                         the last row the run wrote. Parents go before the tables
                         that point at them, their lookups given the records the
                         run created. With --upsert, every page of a table goes
                         by one external id, the first whose value each row
                         the run reads of it holds and no two share. A run that
                         copies files (--files) reads each table whole. Not
                         with --record, --expand-orphans or --rehearse. With
                         --template, the template's choices go with the
                         tables, its record or query aside.

Clone the whole org, in place of --record:
  --depth all            every object of the source the target can take, from
                         no record and no table, each read a page at a time in
                         the order of its ids and written ten thousand records
                         at a time: as a Bulk API job from 2000 of them, by REST
                         under that and for an object no job writes (an active
                         duplicate rule watches it, the Bulk API refuses it).
                         What it leaves out is said with why: setup, metadata,
                         what only the platform writes, what the target cannot
                         take, an empty table. Past 1950 objects or 20000 pairs
                         of related objects, discovery refuses it, never cuts it.
                         Its dry run stops at the write gate once the source is
                         counted, and reads no row: per object the records it
                         would insert and how many go in jobs, the API requests
                         of both orgs, the Bulk API batches, the data and file
                         storage, what it leaves out and why, the personal
                         fields it copies as they are, and each refusal a real
                         run would meet, exit 1 when there is one (with --json,
                         under wholeOrg and wouldBeRefused).
                         A real run asks before its first write, naming the
                         records and objects, the requests and batches, the
                         objects of managed packages (the mute reaches none of
                         what they run), the phone numbers it writes empty and
                         the personal fields it copies as they are: --yes writes
                         without the question; with no terminal to answer it,
                         the run is refused (CONFIRMATION_UNAVAILABLE). It keeps
                         its journal, which --resume takes it up from and
                         --remove takes it back from, and exits 3 when the
                         target refused part of it. --max-total holds it as any
                         run: give it what the dry run counted. --exclude-object
                         leaves an object out, --filter narrows one; --files,
                         off unless given, copies the org's files. Not with
                         --record, --object, --where, --template, --custom-depth,
                         --max-nodes, --max, --expand-orphans, --rehearse or
                         --upsert.
  --no-anonymize         with --depth all, copy the personal data as the source
                         holds it, a production org's too
  --yes                  with --depth all, write without the question

Copy a sample of the whole org that fits the target, with --depth all:
  --fit share            rather than every record, a sample: roots drawn of
                         each object, each with its children and the records
                         it names, none without a record it cannot be written
                         without; the largest share of the roots that fits
                         what the target has left — 80 % of the data storage
                         its /limits say, half a MB off for their rounding,
                         less what its automation still running creates
                         under the records — and --max-total, its default
                         of 10000 too: raise it to take more. The reference
                         data go whole. Small parents and the price catalog
                         go whole while they fit a quarter of the room the
                         target has, 80 % of what it has left once half a MB
                         is off, whatever --fit-within and --max-total ask;
                         a root that would bring in more than a tenth of that
                         room by itself is set aside and named (heavy roots
                         set aside:). Drawn before the gate, from ids,
                         lookups and the few values that decide what it
                         keeps — record types, creation dates —, the plan
                         is kept on disk, the ids of each object and no
                         value: a dry run's in forge-samples/ under the
                         journal directory for a day, a run's beside its
                         journal. The gate counts the plan, and the run
                         writes its records and no other: a lookup to a
                         record outside it is written empty and said, a
                         record gone from the source since is said apart,
                         one whose parent changed since is held back and
                         failed. The dry run says the sample
                         (sample:), per object what it keeps and how, what
                         goes whole (whole:), the roots set aside (heavy
                         roots set aside:), what it leaves out and why (not
                         in the sample:), the lookups left empty (left
                         empty:) and its plan (sample plan: <folder>); with
                         --json under wholeOrg.sample, a run's under sample,
                         and what it wrote of the plan under result.sample.
                         Not with --files or --list-objects.
  --fit-within <MB>      take no more than this many MB of the target
  --fit-seed <n>         the seed the roots are drawn by        (default: 1)
                         The same seed and setup draw the same records.
  --fit-draw uniform|recent|oldest
                         uniform spreads the roots over each object, reading
                         the id of every root; recent takes the newest and
                         oldest the oldest by creation date, reading only
                         those it keeps                    (default: uniform)
  --fit-window created|modified:<from>..<to> | created|modified:<n>d
                         draw only the roots made (or last modified) in the
                         window, UTC: a date alone starts at 00:00Z and, as
                         the end, takes the whole day; either end may be left
                         out; <n>d is the last n days, fixed when the sample
                         is drawn. The records under or above a root come
                         whatever their date.
  --fit-where <Object>=<WHERE>
                         draw the roots of Object only among the records
                         that match (repeatable, one per object). Unlike
                         --filter, the records under or above the roots come
                         whatever it says, and no lookup is written empty for
                         it.
  --fit-strata <Field>|<Object>.<Field>
                         keep the same share of the roots of each value of a
                         picklist, checkbox or lookup (RecordTypeId, OwnerId),
                         at least --fit-floor of each value (repeatable; Field
                         alone: every object that has it)
                         A draw told which roots to take names them under
                         its sample: line — roots:, per object the roots in
                         the draw of those of the source; strata:, the roots
                         and those kept of each value — and its share is of
                         the roots in the draw: all of them taken, it is
                         limited by the draw; widen them to take more.
                         Refused before any id is read, nothing written,
                         every problem named with its way out, exit 2: a
                         field that cannot stratify the roots, a condition
                         the source refuses, an object with no root of its
                         own or copied whole, more than two semi-joins with
                         its --filter (SAMPLE_DRAW_INVALID); exit 1, only
                         the counts read: no root left in the draw
                         (SAMPLE_DRAW_EMPTY).
  --fit-parents all|required
                         all copies a record outside the sample that an
                         optional lookup names, without its children;
                         required writes such a lookup empty  (default: all)
  --fit-children <n>|all most children a record brings through each relation,
                         the newest; a master record brings every detail
                                                              (default: 100)
  --fit-whole <Object>   copy this object whole (repeatable)
  --fit-floor <n>        roots kept of each object whatever the share
                                                                (default: 1)
  --fit-plan <folder>    write the records of the plan a dry run drew, as its
                         line sample plan: printed it, within a day: refused
                         when drawn of another org or with other flags, or
                         changed since (SAMPLE_PLAN_MISMATCH), or not there
                         (SAMPLE_PLAN_GONE), exit 2. The run moves it beside
                         its journal; one that writes nothing puts it back.
                         Not with --resume, which writes the plan its journal
                         names: gone, SAMPLE_PLAN_GONE, exit 2.
                         Refused, exit 1: a target that would not say its
                         storage, with neither --fit-within nor --max-total
                         (SAMPLE_STORAGE_UNREAD); the objects copied whole
                         and the floors alone past what it may take, the
                         heaviest named (SAMPLE_CANNOT_FIT; with --json,
                         refused.sample names what held it, limitedBy, and
                         of a bound in MB the needMB and budgetMB); more
                         than a million records to hold (SAMPLE_TOO_LARGE); the
                         roots' ids past a tenth of the source's requests
                         left today (API_BUDGET_EXCEEDED); a target that has
                         less room than the plan was fitted to: simulate
                         again (STORAGE_EXCEEDED).

Options:
  --depth <mode>         direct | full | custom | all    (default: custom)
  --custom-depth <n>     traversal depth when --depth is custom (default: 5)
  --max <n>              max records cloned per object          (default: unlimited)
  --list-objects         print the objects discovery reached, then stop
                         Answers "why was my object not cloned?" — an object
                         absent from this list was never in the graph. With
                         --json, stdout carries them as JSON: each object's
                         record count, depth and whether it is included, and
                         whether the graph was truncated.
  --max-nodes <n>        objects discovery may reach            (default: 50)
                         Raise it when the summary says TRUNCATED and an
                         object you expected is missing, e.g. the lines of an
                         Opportunity's quotes. The prices, products, price
                         books and selling models the lines use come whatever
                         the cap, as do the items of an activated order and
                         the schedules of an opportunity's products. Each
                         parent a record reached cannot be written without
                         takes the cap one object further, up to twice it.
                         An empty table takes no place under it, and nothing
                         is reached through it; discovery reads four times
                         the cap in objects at most.
  --anonymize            anonymize PII fields                   (default: off)
                         With --depth all, on unless --no-anonymize when the
                         source's Organization record says a production org.
  --anonymize-everything anonymize, besides the fields the detector names and
                         those the org classifies, the names of people and
                         companies, every part of an address, the birthdates and
                         the long texts, redacted where they stand. ${ANONYMIZATION_ENV}=
                         everything does the same unless --no-anonymize is given
  --keep-contact-points  write emails and phone numbers as read (default: off)
                         Off, every record is written with its email addresses
                         under .invalid and its phone numbers in a fictional
                         range, anonymized or not, so what the target's flows
                         and email alerts send to them reaches no one. On,
                         they may reach the real people the records name.
  --dry-run              skip writes, surface scoped queries    (default: off)
                         It reads the automation and counts the records as a
                         real run does, and says what would stop that run,
                         each under the code that run is refused with: a real
                         run would be refused (CODE): ... With --json, under
                         wouldBeRefused, and the codes under wouldBeRefusedCodes.
  --rehearse             have the target judge the rows, keep none (default: off)
                         Reads and prepares every row as a real run would,
                         then creates a sample of them in the target — every
                         row up to 200, one per object, record type and set of
                         fields given a value past it, with the records they
                         name — in composite calls that each fail on purpose,
                         so that every write is rolled back. Prints each
                         refusal (status code, field, rows) and what could not
                         be judged (with --json, under rehearsal). The target's
                         automation runs inside each call: emails, @future and
                         Queueable jobs, platform events published after
                         commit and the asynchronous paths of Flows never
                         leave it; platform events published immediately and
                         callouts do. Refused against a production org, and,
                         like a real run, without --accept-automation when the
                         target runs automation on insert. Not with --dry-run,
                         --upsert, --files, --remap-csv or --list-objects.
  --accept-automation    write although the target runs flows or Apex
                         triggers as the clone inserts, or as it updates the
                         records it inserted, or could not say what it runs
                                                                (default: off)
  --accept-emails        write although the target delivers every email of
                         what still runs as the clone writes, or would not say
                         whether it does; --accept-automation never stands for
                         it. Asked only when what still runs sends one: flows,
                         processes and workflow rules with an email action,
                         those whose definition was not read, and the
                         assignment rules --apply-assignment-rules applies,
                         whatever --mute-automation leaves. Whether the org
                         delivers them is read with one line of anonymous Apex
                         that sends nothing,
                         Messaging.reserveSingleEmailCapacity(1), as the user
                         the run writes as, never in a production org; on
                         System email only or No access, none of them goes
                         out, the org still counts them against its daily
                         limits, and nothing is asked. What an Apex trigger
                         sends is read nowhere                  (default: off)
  --mute-automation      mute the target's automation for the run through its
                         own bypass: assign the user the run writes as, for the
                         run alone, the permission sets holding the custom
                         permissions its flows, processes and workflow rules
                         test to stay quiet, and take them back as it ends.
                         What no bypass keeps quiet (an Apex trigger, a managed
                         package's flow) still runs, and still needs
                         --accept-automation. Refused on a production org and
                         for a user who cannot assign permission sets, exit 1;
                         a dry run says what would be muted and assigns nothing
                                                                (default: off)
${checkpointFirstHelp({ run: 'the run', simulation: '--dry-run' })}
  --max-total <n>        most records the run may write in all  (default: 10000)
                         Counted once every row is read: past it, nothing is
                         written. --max caps each object, this the whole run.
  --max-records-per-object <n>
                         most records one read of an object takes
                                                                (default: 50000)
                         An object with more is read to it and said
                         TRUNCATED. A clone of a record holds what it reads,
                         so a higher number takes more memory; 1000000 at most.
  --upsert               use external Id upsert when available  (default: insert)
                         Skips DUPLICATE_VALUE on re-runs of the same source records.
  --expand-orphans       single-hop expand orphan parent FKs    (default: off)
                         Clones missing parents (out-of-graph) so child FKs resolve.
  --max-orphans <n>      with --expand-orphans, most parents from outside the
                         run it copies, 1 to 1000                (default: 20)
                         Past it, the rows that cannot be written without one
                         are refused, and the summary says how many parents
                         were left and of which objects.
  --apply-assignment-rules
                         apply the target's assignment rules    (default: off)
                         Off, every write says Sforce-Auto-Assign: FALSE and
                         keeps the owner the run sets. On, the target's active
                         assignment rules may give the Cases, Leads and
                         Accounts the run writes another owner, and mail them.
  --skip-preflight       skip pre-execute target row count      (default: off)
                         The preflight queries each object on target so the user
                         can see existing volume before pressing through.
  --json                 emit JSON summary on stdout (CI mode)  (default: off)
                         stdout then carries the JSON alone, and every other
                         line goes to stderr. Saved to a file, the summary is
                         what --remove takes the run back from. With
                         --list-objects, the JSON is the objects of the graph.
                         A run refused before its first write prints
                         "refused": {"code", "message"} instead, the code its
                         line names: refused (MAX_TOTAL_EXCEEDED): ..., each
                         other reason under "alsoRefused", on a line of its own.
                         How a run ended is under result.status: success,
                         partial or failure, as its status: line says it.
  --fail-on-partial      exit 3, not 0, when the run wrote some records and
                         the target refused others        (default: off)
  --summary <file>       write the summary to <file> as the run goes
                         The JSON --json prints, written after each object
                         with what the run has created so far ("running":
                         true), then whole once it ends. Ctrl-C stops the run
                         between two calls to the org and writes what it had
                         created by then ("interrupted": true), as --json then
                         prints it: --remove takes the run back from either.
                         A file already there is not overwritten. Not with
                         --list-objects or --rehearse.
  --resume <journal|id>  take up where it stopped a run that did not end — a
                         Ctrl-C, a failure, a process killed — from its journal:
                         its file, or its run id in the journal directory. Each
                         record that run wrote is linked to and never written
                         again, the lookups and statuses it still owed are
                         given, and the rest is written. The same record, orgs,
                         depth, choices and flags as the run it takes up, or it
                         is refused; a run that ended is refused too. Every run
                         that writes keeps its journal there (see
                         SANDFORGE_JOURNAL_DIR), and says where as it starts.
                         The calls the run had under way when it stopped are
                         looked for in the target first: a row found there is
                         kept as written by the run, never sent again; one the
                         target may hold already stops the resume before it
                         writes (see --write-uncertain).
                         Not with --dry-run, --rehearse or --list-objects.
  --write-uncertain      with --resume: write all the same the rows of a call
                         under way when the run stopped that the target may
                         already hold, records the resume cannot tell from
                         them being there — each may then be there twice.
  --exclude <obj.field>  skip a field on an object during clone (repeatable)
                         e.g. --exclude Account.Description --exclude Account.NumberOfEmployees
                         Matched whatever its case. One that names no object
                         or field of the source refuses the run before a row
                         is read, exit 2, naming the field nearest it
                         (FIELD_EXCLUSION_UNMATCHED); a dry run says it, as
                         the summary's result.fieldExclusionsUnmatched does.
  --exclude-object <obj> leave an object out of the clone (repeatable)
                         e.g. --exclude-object PricebookEntry
                         Out whether discovery reaches it or the run would
                         add it past the cap. What it costs is said, not
                         written: the records that cannot be written without
                         one of its records, and the orders left drafts.
  --owner-map <src=tgt>  remap OwnerId from source User Id to target User Id (repeatable)
                         e.g. --owner-map 005AB...=005XY...
                         Useful when source records were authored by users
                         that don't exist on the target sandbox (ex-employees).
                         A target user the target holds inactive is refused
                         before anything is read (OWNER_MAP_INACTIVE), and
                         one it holds no user of (OWNER_MAP_UNKNOWN).
  --owners <same|me>     whose the records go in as, past --owner-map, which
                         comes first. same: each keeps its owner where the
                         target holds the same active user — by Id, else by
                         username once a sandbox's name is taken off — or a
                         queue of the same Id, else of the same developer
                         name, that takes the object; a team member and any
                         other lookup at a user go for the same user, or a
                         member is held back, the lookup left empty. me:
                         every record goes to the user the clone writes as.
                         By default me for a clone of a record or from
                         --query, same for whole tables and --depth all.
                         The summary counts them: owners kept, and given to
                         the user the clone writes as, with why; a dry run
                         of --depth all reads no record, and counts none.
  --filter <obj=where>   per-object SOQL WHERE filter (repeatable)
                         e.g. --filter "Case=Status = 'Open' AND CreatedDate > LAST_N_DAYS:30"
                         Lets BAs narrow a clone to a subset without changing
                         graph topology. Filter is appended via AND (...) to
                         the scope-derived clause. Max 512 chars per filter,
                         max 50 filters total.
  --map <obj.src=tgt>    per-object source→target field rename (repeatable)
                         e.g. --map Account.Region__c=Region__pc
                         Handles schema drift between source and target
                         (managed-package re-key, namespace change). The
                         source field is dropped and the value written to
                         the target field name on insert.
  --config <file.json>   the run's choices from a JSON file: the decisions
                         taken in Review's Gaps row (picklistValueMappings,
                         recordTypeMappings, defaultValues, truncateFields,
                         skippedRows, ignoredGaps), the fields and objects
                         left out (fieldExclusions, excludedObjects), the
                         filters (objectSoqlFilters), the mappings
                         (ownerMappings, fieldMappings) and whose the records
                         go in as (owners), as a Forge config names them.
                         Checked as the panel checks a run's config; any
                         other key is refused. The flags above win over the
                         file: their exclusions are added, their filters and
                         mappings replace the file's for the same object,
                         user or field, and --owners the file's owners.
  --template <file.json> a template the Template tab exported: its decisions,
                         exclusions, filters and mappings, as --config takes
                         them, and its depth, caps, anonymization — every
                         personal field when saved from a run in that mode,
                         as --anonymize-everything —, contact points and
                         orphan parents, each unless its flag is
                         given. Its record is cloned when --record is not
                         given; a template of a query needs --record, or
                         --object. Not with --config.
  --remap-csv <file>     write the source→target ID remap table to a CSV
                         file (header: sourceId,targetId). BA reconciliation:
                         "where did source X go on the target sandbox?"
  --files                copy the files of the cloned records   (default: off)
                         Salesforce Files (the latest version of each) and
                         attachments, after the records they hang on. The
                         total is checked against the target's file storage
                         before anything is written: past it, refused
                         (FILE_STORAGE_EXCEEDED), as when that storage could
                         not be read (FILE_STORAGE_UNREAD) or the files not
                         all looked up (FILES_UNREAD).
  --max-file-size <MB>   largest file --files copies, 1 to 35   (default: 10)
                         A larger file is left out and listed, never cut.
  --files-as-is          accept that files are copied as they are: their
                         content cannot be anonymized. Required with --files
                         when --anonymize is on.
  --audit <file>         keep a copy of the run's entry in <file>: every run
                         adds it to this machine's audit trail, flag or not
                         (sandforge audit). The entry the panel keeps in
                         Reports -> Audit trail:
                         per object the records created, updated and lost,
                         the orgs, the outcome, the user as a hash of the
                         username, and, for a run refused before it wrote,
                         the code of what refused it. Counts only, never a
                         value of a record. Each run adds its entry to the
                         file; a dry run, --list-objects and --rehearse write
                         nothing, and add none.
  -h, --help             show this help and exit

${orgReactionHelp()}

Remove what a run created:
  --remove <file>        the summary a run printed with --json, saved to a file,
                         or the journal of a run: every part of it, the run it
                         took up and each time it was taken up
                         Deletes from --target the records that run created,
                         as the wizard removes a run from History: children
                         first, never a record the target already held, and a
                         record kept while records that stay depend on it. The
                         target must be the org the run wrote to. A dry run's
                         summary is refused: it created nothing. So is a run
                         that still writes its journal, from a terminal or
                         from VS Code, and the preview of its removal
                         (RUN_WRITING), the run named: stop it, or let it end.
                         The removal holds the journal while it deletes: a
                         --resume of it meanwhile is refused (RUN_WRITING).
                         What a removal wrote to the records it left is kept
                         beside the summary, clone-summary.removals.json for
                         clone-summary.json, and the next --remove of that
                         summary reads it: what a removal wrote is no change
                         since the run. Keep that file with the summary.
                         A summary of a run past 50 000 records keeps their ids
                         in its journal, which the removal reads them from.
                         Of a run stopped and taken up with --resume, one
                         summary per part, it is kept beside the journal too:
                         the removal of any part, or of the journal, reads what
                         the others wrote, and once a part's own records are
                         gone, takes what an earlier removal of another part
                         left. What the run wrote to a record of another part
                         is no change since the run. The journal's removal
                         takes the parts the last first, each read against
                         its own span: what someone changed, or made, between
                         two parts stays.
  --include-changed      remove also the records changed since the run, and
                         what was added to them since           (default: kept)
  --accept-automation    delete although the target runs flows, Apex triggers,
                         processes or workflow rules as the records go, those
                         --sweep deletes included — before or after a delete,
                         or as an activated order is set back to Draft for
                         its delete — or could not say what it runs
                                                                (default: off)
  --mute-automation      mute the target's automation for the removal through
                         its own bypass, as for a run: the permission sets
                         holding the bypasses of what fires as the records go,
                         those --sweep deletes included, assigned to the user
                         it deletes as, for the removal alone, and taken back
                         as it ends; what no bypass keeps quiet still needs
                         --accept-automation                    (default: off)
  --leave-undeletable    remove the rest when the user the removal runs as
                         may not delete the records of some objects of the
                         run, leaving those with what they hang from; without
                         it the removal stops before its first delete and
                         names them                             (default: off)
  --preview              say what the removal would do, and do nothing: per
                         object the records it would delete, those gone
                         already, those changed since the run and who changed
                         them, those it could not see, and what a removal run
                         now would be refused for, each under the code it is
                         refused with: a removal would be refused (CODE): ...,
                         with --json the codes under "refusalCodes", in the
                         order of "refusals". It reads the records, as
                         the removal reads them before its first delete, and
                         writes nothing: not to the org, not beside the
                         summary. With --sweep, it lists what the sweep would
                         take, and reads what fires on it with the run's own.
                         Not with --sweep-list or --audit.
                         A removal takes no --dry-run: one that did not read
                         it would delete for real.
  --sweep                before the run's records go, delete too what the
                         target's automation made for the run, that the run's
                         id map does not hold: what the run's user created
                         under the run's records, what they point at, or what
                         hangs from those, three links at most, at most a
                         minute after the record it is tied to — in the
                         objects the run wrote and their children, tasks,
                         events, feed, email messages, notes, case comments,
                         and the objects the target's flows create. What a
                         record of the run points at by a lookup the org
                         refuses the delete for (an asset its case names)
                         goes once that record is gone. Listed and kept: what
                         is tied to the run but came later, up to 15 minutes,
                         or as the org's Automated Process user; and what the
                         run's user created in the run's window, a second
                         before its first write to a minute after its last,
                         tied to nothing of it.
                         What anyone changed more than 2 s after the run's
                         last write, and after its own creation, stays — the
                         run's user and its automation too — unless
                         --include-changed, and the sweep then ends partial,
                         exit 3; a change made before the run's last write
                         reads as unchanged. Runs alone when an earlier
                         --remove took every record of the run. Of a clone of
                         the whole org, the removal says the sweep is off
                         unless given: the run's window spans hours, and a
                         sweep looks at 300 objects at most
                                                                (default: off)
  --sweep-late           with --sweep, take too what it lists as made late;
                         with --sweep-list, say what it would take
  --sweep-untied         with --sweep, take too what it lists as tied to
                         nothing of the run; with --sweep-list, say what it
                         would take; refused when another run of this
                         machine wrote to the target in the run's window, or
                         when that user created records there on objects
                         neither the run nor the automation reaches (hand
                         work, likely)
  --sweep-user <id>      with --sweep or --sweep-list, the user the run wrote as,
                         for a run whose summary does not keep it: the sweep
                         reads it otherwise from the run's records, and is
                         refused when none is left or several users made them
  --sweep-list           list what --sweep would delete, per object with a few
                         names and how many it ties to the run, and delete
                         nothing, the run's records included; exit 3, as a
                         refused --sweep, when it says the sweep is refused
                         What a sweep leaves, and why: what another user
                         created, a colleague's or an integration's; what is
                         tied to nothing, unless --sweep-untied; what came
                         more than 15 minutes after its record, or after the
                         removal began, which cannot be told from work done
                         by hand; what anyone changed after the run's last
                         write, the run's own user included, unless
                         --include-changed; what the
                         automation changed or deleted rather than created,
                         which a checkpoint taken before the run takes back;
                         what left the org (emails, outbound messages); more
                         than 10 000 records of one object; and what the
                         panel, another machine or a CI wrote meanwhile, which
                         a sweep does not see
  --json                 print what became of the records as JSON on stdout,
                         every other line on stderr; refused before its first
                         delete, "refused": {"code", "message"}, the code its
                         line names: refused (CODE): ... — a production org
                         (PRODUCTION_TARGET), what fires as it deletes
                         (AUTOMATION_NOT_ACCEPTED), its mute (MUTE_PRODUCTION,
                         MUTE_NO_RIGHT, MUTE_FAILED), objects its user may not
                         delete (UNDELETABLE_NOT_LEFT), an org that is not the
                         one the run wrote to (OTHER_ORG, its --preview too)
  --audit <file>         keep a copy of the removal's entry, and the sweep's,
                         in <file>, beside this machine's audit trail

Verify what a run created:
  --verify <file>        the summary a run printed with --json, saved to a file,
                         or the journal of a run, every part of it
                         Reads back from --target every record the run created,
                         after a pause and again until two readings agree (three
                         at most, two seconds apart): those there, those in the
                         recycle bin, those neither, out of the user's sight;
                         checks on twenty records of each object that the
                         lookups the run set point at the ids their parents got,
                         reading the source records in --source; and lists the
                         records changed since the run, which --remove keeps
                         unless --include-changed. Only reads, from either org.
                         Exits 0 when VERIFIED, 3 when PARTIAL (a record not
                         there, a lookup that does not hold, or a part that could
                         not be checked) and 4 when UNSTABLE (no two readings
                         agreed: something still writes to the records).
  --source <alias>       the org the run read from      (default: the summary's)
                         A lookup the clone left out with --exclude reads as
                         one left empty.
  --values               of a run that anonymized, read the values too: each
                         copy of an object it anonymized fields of, read in
                         --target and set against its source record, read
                         again in --source by Id. Names per object and field
                         a value of the source left in an anonymized field, one
                         found in another text field (an address, a number by
                         its last 8 digits, a full name), and an address or a
                         number of a copy that still reaches someone; counts
                         apart the copies whose source is gone or changed since
                         the run. A field --map renamed is compared under the
                         name the run wrote it. Exits 1 when any is found, a
                         copy's source is gone or changed since the run, a copy
                         was not read or a field not compared, as sandforge
                         dataops verify does; refused, exit 2, for a run that
                         did not anonymize or a summary that does not name
                         what it anonymized (anonymizedFields).
  --out <file.md|.json>  with --values, write its attestation there: counts,
                         objects and fields, no value and no record id; the
                         Markdown quotes the SHA-256 of the JSON
  --max-requests <n>     with --values, the most requests both orgs are sent,
                         half each                             (default: 1000)
  --json                 print the verification as JSON on stdout, every other
                         line on stderr; refused for an org that is not the
                         one the run wrote to, exit 1, "refused": {"code",
                         "message"}, the code its line names: refused
                         (OTHER_ORG): ...
  --audit <file>         keep a copy of the verification's entry in <file>,
                         beside this machine's audit trail

Environment:
  SANDFORGE_FORGE_PAGE_SIZE=<n>
                         a diagnostic: read every statement through the org's
                         cursor and hand it on in pages of <n> rows, as a run of
                         whole tables reads, to see a clone's paged read against
                         a real org. Not a setting: an org answers in pages of
                         200 to 2000 rows, and a page of <n> is cut from them.
  SANDFORGE_JOURNAL_DIR=<dir>
                         where every run that writes keeps its journal, in
                         <dir>/forge-runs/        (default: ~/.sandforge)
                         What the run wrote, read and still owes, line by line
                         as it goes, ids only: what --resume takes a run up
                         from, and what --remove takes it back from however it
                         ended.

Exit codes:
  0  the clone ran, a run the target refused some records of too unless
     --fail-on-partial; the rehearsal ran, whatever it found refused; the removal
     took every record it set out to take; the preview said what a removal
     would do, refusals included
  1  the clone or the removal could not run; the clone produced only failures,
     or its files were refused; --resume could not take the run up
     (RESUME_UNAVAILABLE, RESUME_TARGET_CHANGED, RESUME_CHANGED,
     RESUME_UNCERTAIN); the target is a production org; the target
     runs automation on insert or on the updates the clone makes after its
     inserts, or the removal's deletes fire automation, and
     --accept-automation was not given; the target delivers the emails of
     what still runs, or would not say whether it does, and --accept-emails
     was not given (EMAILS_NOT_ACCEPTED); the checkpoint asked first was
     refused or could not be taken (CHECKPOINT_REFUSED); the run would write
     more than --max-total records, more than the target's data storage
     has left or more emails than it has left today, or would take more API
     requests than it has left today (nothing is written or deleted then);
     a clone of the whole org nobody answered the question of
     (CONFIRMATION_UNAVAILABLE) or that was declined (WRITE_DECLINED), or
     whose dry run says a real run would be refused; a sample of it that
     could not be drawn (SAMPLE_STORAGE_UNREAD, SAMPLE_CANNOT_FIT,
     SAMPLE_TOO_LARGE), or whose draw leaves no root (SAMPLE_DRAW_EMPTY);
     a query that chooses no record (NO_ROOTS) or more than --max-roots
     (ROOTS_EXCEEDED), a --record or a --query no clone starts from
     (ROOT_NEVER_CREATED), records that reach more than --max-read-total
     (READ_BOUND_EXCEEDED); a removal of a run that still
     writes its journal, or its preview, and a --resume of it, or of a run
     whose removal is under way (RUN_WRITING)
  2  a bad command line, an --exclude that names no field of the source
     (FIELD_EXCLUSION_UNMATCHED), an --object no clone writes
     (TABLE_NEVER_CLONED), or a summary --remove cannot take a run back from, or
     a file beside it that is not what a removal kept there; the plan of a
     sample --fit-plan gives or --resume takes up gone, or drawn of another
     org or setup (SAMPLE_PLAN_GONE, SAMPLE_PLAN_MISMATCH); a draw whose
     --fit-window, --fit-where or --fit-strata the source cannot take
     (SAMPLE_DRAW_INVALID); a query that cannot choose the records it
     clones (ROOTS_QUERY_REFUSED); the plan of roots --roots-plan gives
     gone, or of another org, query or records
     (ROOTS_PLAN_GONE, ROOTS_PLAN_MISMATCH), and a run taken up whose journal
     names none of the roots it read (ROOTS_PLAN_GONE)
  3  the run was partial and --fail-on-partial was given, or was a clone of
     the whole org; the removal left
     records of the run in the org: kept, or refused, or found neither in the
     org nor in its recycle bin, as the user it ran as sees them; or the sweep
     was refused, or did not take all it was asked to (a --sweep-untied
     refused included)
  130  Ctrl-C stopped the clone: the summary says what it created by then
  143  a SIGTERM stopped it — a CI job cancelled or timed out —, 129 a SIGHUP:
       as Ctrl-C does, the summary and the journal say what it created
`;

/** A 15- or 18-character Salesforce ID. */
const SF_ID_RE = /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/;

/** An SObject or field API name — the pattern the ForgeConfig schema enforces. */
const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/**
 * The daily API requests the run takes of the target, against what it has
 * left, as a sync says them: a clone's and an Autopilot run's, every part
 * together. Exported so it can be tested.
 */
export function apiRequestsLine(api: ApiBudgetCheck, target: string): string {
  if (api.verdict === 'unread') {
    return `  API requests: about ${api.estimate}; what ${target} has left today could not be read (${api.unread})`;
  }
  return (
    `  API requests: about ${api.estimate}, of the ${api.remaining} ${target} has left ` +
    `of its ${api.max} a day` +
    (api.verdict === 'exceeds'
      ? ': more than it has left'
      : api.verdict === 'near'
        ? ': it would leave less than a tenth of them'
        : '')
  );
}

/** What refused a field rows were written again without, as the summary says it. */
const REFUSED_IT: Readonly<Record<ForgeFieldRefusal, string>> = {
  'validation-rule': 'a validation rule refused it',
  'restricted-picklist': 'a restricted picklist refused its value',
  'lookup-filter': 'a lookup filter refused the record it names',
  'inactive-owner': 'the target holds the owner it names inactive',
};

/** The flag each ForgeConfig field is read from, to name it in an error. */
const FLAG_OF_FIELD: Readonly<Record<string, string>> = {
  inputMode: '--record',
  recordId: '--record',
  depth: '--depth',
  customDepth: '--custom-depth',
  maxRecordsPerObject: '--max',
  sourceOrgId: '--source',
  targetOrgId: '--target',
  fieldExclusions: '--exclude',
  ownerMappings: '--owner-map',
  owners: '--owners',
  objectSoqlFilters: '--filter',
  fieldMappings: '--map',
  soqlQuery: '--object',
  sample: '--fit',
};

/**
 * The keys of a Forge config `--config` takes: what decides, leaves out,
 * filters and maps. The panel writes the choices of a clone of the whole org
 * it copies as a line under the same keys.
 */
const CONFIG_FILE_KEYS = FORGE_CHOICES_FILE_KEYS;

/**
 * What `--config` reads: those keys of a Forge config, checked as the schema
 * checks them, and nothing else. A key it does not take is refused rather
 * than dropped: a depth or a cap written there and ignored would read, in the
 * file, as one the run used.
 */
const configFileSchema = z.strictObject(
  forgeConfigSchema.pick(
    Object.fromEntries(CONFIG_FILE_KEYS.map((key) => [key, true])) as {
      [K in (typeof CONFIG_FILE_KEYS)[number]]: true;
    },
  ).shape,
);

/**
 * The object a query reads from: the name after its FROM, its subqueries set
 * aside. Exported so it can be tested.
 */
export function queryRootOf(soql: string): string | undefined {
  let flat = soql;
  for (let before = ''; before !== flat;) {
    before = flat;
    flat = flat.replace(/\([^()]*\)/g, ' ');
  }
  return /\bFROM\s+([A-Za-z][A-Za-z0-9_]*)/i.exec(flat)?.[1];
}

/** A table a clone of whole tables reads: its object, and the condition its rows are read under. */
export interface TableArg {
  objectApiName: string;
  /** The SOQL condition given with `--where`, written without WHERE; every row when absent. */
  where?: string;
}

/**
 * The tables `--object` names, each with the `--where` that follows it, in
 * the order given; undefined when none is named. Exits 2 on a name that is
 * not an API name, an object named twice, and a `--where` with no object
 * before it, a second one for the same object, or no condition.
 */
function tableArgs(args: readonly string[]): TableArg[] | undefined {
  const tables: TableArg[] = [];
  function refuse(line: string): never {
    process.stderr.write(`${line}\n`);
    process.exit(2);
  }
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag !== '--object' && flag !== '--where') continue;
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) {
      refuse(
        flag === '--object'
          ? '--object takes the API name of a table to clone.'
          : '--where takes a SOQL condition, written without WHERE.',
      );
    }
    i++;
    if (flag === '--object') {
      if (!API_NAME_RE.test(value)) {
        refuse(`Invalid --object value "${value}" (must match SObject API name pattern)`);
      }
      if (tables.some((table) => table.objectApiName === value)) {
        refuse(`--object ${value} is named twice.`);
      }
      tables.push({ objectApiName: value });
      continue;
    }
    const last = tables.at(-1);
    if (!last) refuse('--where filters the --object before it: name the table first.');
    else if (last.where !== undefined) {
      refuse(`--object ${last.objectApiName} is given two --where: join them with AND.`);
    } else if (value.trim() === '') {
      refuse(`--where for ${last.objectApiName} is empty.`);
    } else last.where = value.trim();
  }
  return tables.length > 0 ? tables : undefined;
}

/**
 * The query a clone of whole tables is discovered from, as the panel's query
 * mode sends one: the first table, under its condition. Exported so it can be
 * tested.
 */
export function tablesQueryOf(tables: readonly TableArg[]): string {
  const [root] = tables;
  return `SELECT Id FROM ${root.objectApiName}${root.where ? ` WHERE ${root.where}` : ''}`;
}

/**
 * The objects of the graph a clone of whole tables leaves out: every one
 * discovery reached that the command line does not name. Read whole, a table
 * nobody named would go to the target with every row it holds — the parents
 * the named tables point at are named with them, and written first.
 * Exported so it can be tested.
 */
export function tablesLeftOut(
  graph: Pick<ForgeGraph, 'nodes'>,
  tables: readonly TableArg[],
): string[] {
  const named = new Set(tables.map((table) => table.objectApiName));
  return graph.nodes.map((node) => node.objectApiName).filter((name) => !named.has(name));
}

/**
 * The tables the command line names that discovery did not reach from the
 * first: none of their rows could be read. Exported so it can be tested.
 */
export function tablesNotReached(
  graph: Pick<ForgeGraph, 'nodes'>,
  tables: readonly TableArg[],
): string[] {
  const reached = new Set(graph.nodes.map((node) => node.objectApiName));
  return tables.map((table) => table.objectApiName).filter((name) => !reached.has(name));
}

/**
 * Why a table named with `--object` is one no clone writes, or nothing when a
 * clone may write it: users and their access, metadata, a record's history,
 * feed or sharing rows, the platform's own records — and a file, which goes
 * with the record it hangs on. Exported so it can be tested.
 */
export function neverClonedTableRefusal(objectApiName: string): string | undefined {
  if (!isNeverCopiedWhenPicked(objectApiName)) return undefined;
  // An environment names its tables in its file, and copies no file.
  const env = relayedByAnEnvironment();
  const named = env ? `the table ${objectApiName}` : `--object ${objectApiName}`;
  if (isFileBodiedObject(objectApiName)) {
    return (
      `${named}: a file goes with the record it hangs on, never as a table of its own. Leave ` +
      `it out${env ? '' : ', and give --files to copy the files of the records cloned'}.`
    );
  }
  return (
    `${named}: no clone writes it — users and their access, metadata, a ` +
    "record's history, feed or sharing rows, and the records the platform keeps for itself " +
    'are not data a copy carries. Leave it out.'
  );
}

/** The deepest walk `--custom-depth` takes, as discovery bounds it. */
const MAX_CUSTOM_DEPTH = 10;

/**
 * Why the tables `notReached` names were not reached by discovery from the
 * first, and what reaches them: the namespace of a managed package discovery
 * never walks into, which only starting from one of them reaches; a walk
 * short of the deepest, or a graph cut at its cap, which more of either may
 * reach; and otherwise no path from the first, which another first table or a
 * run of its own does. "raise --depth or --max-nodes" was said of every one,
 * a package's objects and an object no lookup joins to the first among them.
 * Exported so it can be tested.
 */
export function tablesNotReachedWords(
  notReached: readonly string[],
  run: {
    root: string;
    objects: number;
    depth: ForgeDepth;
    customDepth: number;
    truncated: boolean;
    /** Relayed by an environment, whose file names its tables, depth and maxNodes. */
    env: boolean;
  },
): string {
  const ofAPackage = notReached.filter(
    (name) => isExcludedFromCopy(name) && !isNeverCopiedWhenPicked(name),
  );
  const others = notReached.filter((name) => !ofAPackage.includes(name));
  const named = (names: readonly string[]): string =>
    run.env
      ? `the table${names.length === 1 ? '' : 's'} ${names.join(', ')}`
      : `--object ${names.join(', ')}`;
  const lines: string[] = [];
  if (others.length > 0) {
    const one = others.length === 1;
    const deeper = run.depth !== 'custom' || run.customDepth < MAX_CUSTOM_DEPTH;
    const raise = [
      ...(deeper ? [run.env ? "the resource's depth" : '--depth'] : []),
      ...(run.truncated ? [run.env ? "the resource's maxNodes" : '--max-nodes'] : []),
    ];
    const depthSaid = run.depth === 'custom' ? String(run.customDepth) : run.depth;
    lines.push(
      `${named(others)}: discovery from ${run.root} did not reach ${one ? 'it' : 'them'} ` +
        `(${run.objects} object(s), depth ${depthSaid}${run.truncated ? ', cut at its cap' : ''}): ` +
        'name first a table it hangs from or points at' +
        (raise.length > 0
          ? `, or raise ${raise.join(' or ')}.`
          : `; no lookup joins ${one ? 'it' : 'them'} to ${run.root} within the deepest walk, ` +
            `so clone ${one ? 'it' : 'them'} in a run of ${one ? 'its' : 'their'} own.`),
    );
  }
  if (ofAPackage.length > 0) {
    lines.push(
      `${named(ofAPackage)}: discovery does not walk into the objects of a managed package's ` +
        'namespace, whose configuration hangs off standard records: name ' +
        `${ofAPackage.length === 1 ? 'it' : 'one of them'} first, the table discovery starts ` +
        'from, or clone it in a run of its own.',
    );
  }
  return lines.join('\n');
}

/**
 * Why a template the line gives clones nothing the line can run, and what
 * does: a template of a record that names none takes `--record`; one of a
 * query is run as tables, its root under its condition, which the line gives
 * with `--object` and `--where`. It said "give --record" of a query too.
 * Exported so it can be tested.
 */
export function templateWithoutInputWords(
  inputMode: string,
  queryRoot: string | undefined,
  queryWhere: string | undefined,
): string {
  if (inputMode === 'record') {
    return '--template: the template clones from a record it does not name: give --record.';
  }
  const table =
    queryRoot !== undefined
      ? `--object ${queryRoot}${queryWhere !== undefined ? ` --where "${queryWhere}"` : ''}`
      : '--object <ApiName> --where <condition>';
  return (
    '--template: the template clones from a query, which the command runs as whole tables: ' +
    `give ${table} with --template, its root under the query's condition, and an --object ` +
    'for each other table to clone; or --record to clone one record with its choices.'
  );
}

/**
 * What a line that lacks a flag a clone needs is told: which of them, and
 * the three things a clone starts from. It said "Missing required flag",
 * none named. Exported so it can be tested.
 *
 * @param missing - `what to clone`, `--source`, `--target`: those the line lacks.
 */
export function missingFlagsWords(missing: readonly string[]): string {
  const said = [
    ...(missing.includes('what to clone')
      ? [
          'what to clone: --record <id> for one record, --object <ApiName> for whole tables, ' +
            'or --depth all for the whole org',
        ]
      : []),
    ...missing.filter((what) => what.startsWith('--')).map((flag) => `${flag} <alias>`),
  ];
  return `Missing ${said.join('; ')}. Run with --help for usage.`;
}

/** The most parents from outside a run `--max-orphans` lets `--expand-orphans` copy. */
const MAX_ORPHANS_MOST = 1_000;

/**
 * The most parents `--expand-orphans` copies from outside the run
 * (`--max-orphans`), or nothing when the line does not give it; exits 2 on
 * one given without `--expand-orphans`, which copies none, and on a value
 * that is not a whole number from 1 to {@link MAX_ORPHANS_MOST}. The cap
 * was 20 with nothing to raise it, and said nowhere when reached.
 */
function maxOrphansArg(
  value: string | undefined,
  line: { given: boolean; expands: boolean },
): number | undefined {
  if (!line.given) return undefined;
  if (!line.expands) {
    process.stderr.write(
      '--max-orphans goes with --expand-orphans: it bounds the parents from outside the run ' +
        'that one copies.\n',
    );
    process.exit(2);
  }
  const n = Number(value);
  if (value === undefined || !/^\d{1,4}$/.test(value) || n < 1 || n > MAX_ORPHANS_MOST) {
    process.stderr.write(
      `--max-orphans takes a whole number of parents, 1 to ${MAX_ORPHANS_MOST}, not ` +
        `"${value ?? ''}".\n`,
    );
    process.exit(2);
  }
  return n;
}

/**
 * The Forge config of a clone of whole tables, as the panel's query mode
 * sends one: its query, each table's condition as that object's filter, and
 * every choice of the command line in the fields the panel's run reads them
 * from. The objects discovery reached and the command line does not name are
 * left out. Exported so it can be tested.
 */
export function tablesRunConfig(args: CliArgs, graph: Pick<ForgeGraph, 'nodes'>): ForgeConfig {
  const tables = args.tables ?? [];
  const excludedObjects = [...new Set([...args.excludedObjects, ...tablesLeftOut(graph, tables)])];
  return {
    inputMode: 'soql',
    soqlQuery: tablesQueryOf(tables),
    depth: args.depth,
    ...(args.depth === 'custom' ? { customDepth: args.customDepth } : {}),
    sourceOrgId: args.source,
    targetOrgId: args.target,
    anonymizePII: args.anonymize,
    ...modeOfRun(args),
    skipEmpty: true,
    batchSize: 'auto',
    ...(args.maxRecordsPerObject !== undefined
      ? { maxRecordsPerObject: args.maxRecordsPerObject }
      : {}),
    ...(Object.keys(args.fieldExclusions).length > 0
      ? { fieldExclusions: args.fieldExclusions }
      : {}),
    ...(excludedObjects.length > 0 ? { excludedObjects } : {}),
    ...(Object.keys(args.ownerMappings).length > 0 ? { ownerMappings: args.ownerMappings } : {}),
    ...(args.owners !== undefined ? { owners: args.owners } : {}),
    ...(Object.keys(args.objectSoqlFilters).length > 0
      ? { objectSoqlFilters: args.objectSoqlFilters }
      : {}),
    ...(Object.keys(args.fieldMappings).length > 0 ? { fieldMappings: args.fieldMappings } : {}),
    ...(args.keepContactPoints ? { keepContactPoints: true } : {}),
    ...(args.applyAssignmentRules ? { applyAssignmentRules: true } : {}),
    ...(args.dryRun ? { dryRun: true } : {}),
    ...args.decisions,
  };
}

/**
 * What the executor is asked to do by a clone of whole tables: what the
 * panel's orchestrator asks of it for the same config (`forgeExecuteOptions`),
 * read page by page to the ceiling of each object — the diagnostic's pages
 * when it is set — and upserted by external id under `--upsert`, which the
 * panel never does. The journal and the gate are added as for a clone of one
 * record (`withTheJournal`, `beforeWrite`). Exported so it can be tested.
 */
export function tablesExecuteOptions(
  args: CliArgs,
  config: ForgeConfig,
  graph: ForgeGraph,
  recordTypeMappings: RecordTypeMapping[],
  personalFieldsOf: (fields: PIIFieldInfo[]) => string[],
): ExecuteOptions {
  const options =
    forgeExecuteOptions(
      graph,
      config,
      {
        recordTypeMappings,
        anonymizationRules: args.anonymizationRules,
        ...(args.files ? { files: args.files } : {}),
        stream: {
          ceiling: args.readCeiling,
          ...(args.pageSize !== undefined ? { pageSize: args.pageSize } : {}),
        },
      },
      personalFieldsOf,
    ) ?? {};
  return args.upsert ? { ...options, upsertMode: 'auto' } : options;
}

/**
 * The input of a run, as a Forge config holds it: the record a clone of one
 * record starts from — the first named, of a clone of several —, the query
 * a clone of whole tables is discovered from, or the query whose records a
 * clone takes as its roots (`queryScope: 'records'`, at most `maxRoots`).
 * Exported so it can be tested.
 */
export function cloneInputOf(
  args: Pick<CliArgs, 'record' | 'tables'> & Partial<Pick<CliArgs, 'depth' | 'roots'>>,
): Pick<ForgeConfig, 'inputMode' | 'recordId' | 'soqlQuery' | 'queryScope' | 'maxRoots'> {
  if (args.depth === 'all') return { inputMode: 'org' };
  if (args.roots?.query) {
    return {
      inputMode: 'soql',
      soqlQuery: args.roots.query.soql,
      queryScope: 'records',
      maxRoots: args.roots.cap,
    };
  }
  return args.tables
    ? { inputMode: 'soql', soqlQuery: tablesQueryOf(args.tables) }
    : { inputMode: 'record', recordId: args.record };
}

/**
 * The run's first line names what it clones: its record, the records it
 * names or the query that chooses them, each table under its condition, or
 * the whole org.
 */
export function cloneInputLine(
  args: Pick<CliArgs, 'record' | 'tables'> & Partial<Pick<CliArgs, 'depth' | 'roots'>>,
): string {
  if (args.depth === 'all') return 'the whole org';
  if (args.roots?.query) return `query=${args.roots.query.soql}`;
  if (args.roots?.ids) return `records=${args.roots.ids.join(', ')}`;
  if (!args.tables) return `record=${args.record ?? ''}`;
  return `tables=${args.tables
    .map((table) => (table.where ? `${table.objectApiName} (${table.where})` : table.objectApiName))
    .join(', ')}`;
}

/** The most objects a run's line names by name: a clone of the whole org copies hundreds. */
const SUBJECT_OBJECTS_NAMED = 12;

/** What a run's summary says it cloned, as {@link cloneSubjectOf} takes it. */
function subjectOfSummary(summary: RunSummary): Parameters<typeof cloneSubjectOf>[0] {
  const { roots, result, ...rest } = summary;
  return {
    ...(rest.record !== undefined ? { record: rest.record } : {}),
    ...(rest.objects ? { objects: rest.objects } : {}),
    ...(rest.wholeOrg ? { wholeOrg: true as const } : {}),
    ...(roots
      ? {
          roots: {
            ...roots,
            ...(result.roots !== undefined ? { count: result.roots.read } : {}),
          },
        }
      : {}),
  };
}

/**
 * What a run's lines and summary call what it cloned: the records it took as
 * its roots — "37 Account records (query)" —, its record, or the tables it
 * read — the first of them by name, and how many more, past
 * {@link SUBJECT_OBJECTS_NAMED} — or the whole org.
 */
export function cloneSubjectOf(run: {
  record?: string;
  objects?: ReadonlyArray<{ objectApiName: string }>;
  wholeOrg?: true;
  roots?: { objectApiName: string; from: 'query' | 'records'; count?: number };
}): string {
  if (run.roots) {
    const { objectApiName, from, count } = run.roots;
    const how = from === 'query' ? 'query' : 'named';
    return count !== undefined
      ? `${count} ${objectApiName} record${count === 1 ? '' : 's'} (${how})`
      : `the ${objectApiName} records ${from === 'query' ? 'a query chose' : 'named'}`;
  }
  if (run.record) return run.record;
  const objects = (run.objects ?? []).map((object) => object.objectApiName);
  const named =
    objects.length <= SUBJECT_OBJECTS_NAMED
      ? objects.join(', ')
      : `${objects.slice(0, SUBJECT_OBJECTS_NAMED).join(', ')} and ` +
        `${objects.length - SUBJECT_OBJECTS_NAMED} more object(s)`;
  if (run.wholeOrg) return objects.length > 0 ? `the whole org (${named})` : 'the whole org';
  return objects.length > 0 ? named : 'the run';
}

/**
 * The line a clone says of what it anonymizes, before it reads the source:
 * on, every personal field in the mode `everything`; off, the personal data
 * copied as the source holds it.
 *
 * @param why - Why it is on, when the line has to say it: a production source.
 */
export function anonymizeLine(
  args: Pick<CliArgs, 'anonymize' | 'anonymizationMode' | 'source'>,
  why?: string,
): string {
  if (!args.anonymize) return `anonymize: off, the personal data copied as ${args.source} holds it`;
  return (
    'anonymize: on' +
    (args.anonymizationMode === 'everything' ? ', every personal field' : '') +
    (why !== undefined ? `, ${why}` : '')
  );
}

/**
 * The fields a clone anonymizes, per object it writes: those discovery named
 * personal on each node in the run's mode, the fields the source org
 * classifies among them. A dry run said "anonymize: on" and named the
 * classified fields alone, so a clone into a client's org could not show what
 * it anonymized, nor what the mode everything added.
 */
export function anonymizedFieldsOf(graph: Pick<ForgeGraph, 'nodes'>): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const node of graph.nodes) {
    if (!node.included) continue;
    const names = [...new Set(node.anonymizeFields ?? [])].sort();
    if (names.length > 0) fields[node.objectApiName] = names;
  }
  return fields;
}

/** The line a clone that anonymizes says of {@link anonymizedFieldsOf}: how many, of which objects. */
export function anonymizedFieldsLine(fields: Record<string, string[]>): string {
  const objects = Object.entries(fields).sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  const total = objects.reduce((sum, [, names]) => sum + names.length, 0);
  if (total === 0)
    return 'anonymizes no field: discovery named none personal on the objects it writes';
  return (
    `anonymizes ${total} field(s) of ${objects.length} object(s) it writes: ` +
    `${objects.map(([object, names]) => `${object} ${names.length}`).join(', ')} (--json names each)`
  );
}

/**
 * What `--json` says of a clone's anonymization: whether it anonymizes, in
 * which mode, and, given the graph it runs, the fields it anonymizes per
 * object; and the fields `--map` renamed, which the anonymized values were
 * written under. Without them `--verify --values` compared each field under
 * its source name, a field the run never wrote when the target has one.
 */
export function anonymizationJson(
  args: Pick<CliArgs, 'anonymize' | 'anonymizationMode' | 'fieldMappings'>,
  graph?: Pick<ForgeGraph, 'nodes'>,
): {
  anonymize: boolean;
  anonymizationMode: RunAnonymizationMode;
  anonymizedFields?: Record<string, string[]>;
  fieldMappings?: Record<string, Record<string, string>>;
} {
  return {
    anonymize: args.anonymize,
    anonymizationMode: args.anonymize ? args.anonymizationMode : 'standard',
    ...(args.anonymize && graph ? { anonymizedFields: anonymizedFieldsOf(graph) } : {}),
    ...(args.anonymize && Object.keys(args.fieldMappings).length > 0
      ? { fieldMappings: args.fieldMappings }
      : {}),
  };
}

/**
 * The mode a run's config says, `everything` alone: a config of a standard
 * run keeps the shape it always had.
 */
function modeOfRun(args: Pick<CliArgs, 'anonymizationMode'>): {
  anonymizationMode?: RunAnonymizationMode;
} {
  return args.anonymizationMode === 'everything' ? { anonymizationMode: 'everything' } : {};
}

/**
 * The Forge config of a clone of the whole org (`--depth all`), as the
 * panel's run of the whole org sends one: no record, no query, no depth to
 * walk, and every choice of the command line in the fields the run reads
 * them from. Exported so it can be tested.
 */
export function wholeOrgRunConfig(args: CliArgs): ForgeConfig {
  return {
    inputMode: 'org',
    depth: 'all',
    sourceOrgId: args.source,
    targetOrgId: args.target,
    anonymizePII: args.anonymize,
    ...modeOfRun(args),
    skipEmpty: true,
    batchSize: 'auto',
    ...(Object.keys(args.fieldExclusions).length > 0
      ? { fieldExclusions: args.fieldExclusions }
      : {}),
    ...(args.excludedObjects.length > 0 ? { excludedObjects: args.excludedObjects } : {}),
    ...(Object.keys(args.ownerMappings).length > 0 ? { ownerMappings: args.ownerMappings } : {}),
    ...(args.owners !== undefined ? { owners: args.owners } : {}),
    ...(Object.keys(args.objectSoqlFilters).length > 0
      ? { objectSoqlFilters: args.objectSoqlFilters }
      : {}),
    ...(Object.keys(args.fieldMappings).length > 0 ? { fieldMappings: args.fieldMappings } : {}),
    ...(args.keepContactPoints ? { keepContactPoints: true } : {}),
    ...(args.applyAssignmentRules ? { applyAssignmentRules: true } : {}),
    ...(args.dryRun ? { dryRun: true } : {}),
    ...args.decisions,
    // A sample rather than every record, its options as the line gives them;
    // the plan it replays is the run's to hand over, a path of this machine.
    ...(args.sample ? { sample: sampleOptionsOfTheLine(args.sample) } : {}),
  };
}

/** The options of the line's sample, without the folder of the plan it replays. */
function sampleOptionsOfTheLine(sample: CliSample): ForgeSampleOptions {
  const options = { ...sample.options };
  delete options.plan;
  return options;
}

/**
 * What the executor is asked to do by a clone of the whole org: what the
 * panel's orchestrator asks of it for the same config (`forgeExecuteOptions`)
 * — every node read page by page and written ten thousand rows at a time as
 * Bulk API jobs, no cap on any object — the objects it reads whole held to
 * `--max-records-per-object`. The journal and the gate are added as for any
 * run. Of a sample (`--fit share`), how it is drawn or taken up, which the
 * run reads its records by (`sample`). Exported so it can be tested.
 */
export function wholeOrgOptions(
  args: CliArgs,
  config: ForgeConfig,
  graph: ForgeGraph,
  recordTypeMappings: RecordTypeMapping[],
  personalFieldsOf: (fields: PIIFieldInfo[]) => string[],
  sample?: ForgeSampleStream,
): ExecuteOptions {
  const options =
    forgeExecuteOptions(
      graph,
      config,
      {
        recordTypeMappings,
        anonymizationRules: args.anonymizationRules,
        ...(args.files ? { files: args.files } : {}),
        stream: {
          wholeReadBound: args.readCeiling,
          ...(args.pageSize !== undefined ? { pageSize: args.pageSize } : {}),
          ...(sample ? { sample } : {}),
        },
      },
      personalFieldsOf,
    ) ?? {};
  return options;
}

/**
 * The graph of a clone of the whole org with the objects the command line
 * leaves out (`--exclude-object`) out of it, each said left out by the user
 * as the page says an object unchecked on Review: what its dry run lists among
 * what it leaves, beside what discovery left. Exported so it can be tested.
 */
export function wholeOrgGraphOf(graph: ForgeGraph, excluded: ReadonlySet<string>): ForgeGraph {
  if (excluded.size === 0) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      excluded.has(node.objectApiName) ? { ...node, included: false, leftOutByUser: true } : node,
    ),
  };
}

/** The largest file read as a run's choices: a template with every decision a graph holds stays well under it. */
const CHOICES_FILE_MAX_BYTES = 1_000_000;

/** What a choices file holds, read and checked. */
export type ChoicesFile =
  | { kind: 'config'; config: Pick<ForgeConfigInput, (typeof CONFIG_FILE_KEYS)[number]> }
  | { kind: 'template'; template: ForgeTemplateInput };

/**
 * Read a run's choices from `text`, the content of the file `flag` names:
 * a config subset for `--config`, a template the Template tab exported for
 * `--template`. Returns the reasons the file is refused, one per line, when
 * it is. Exported so it can be tested.
 */
export function readChoicesFile(
  flag: ChoicesFlag,
  text: string,
): { file: ChoicesFile } | { refusal: string[] } {
  if (text.length > CHOICES_FILE_MAX_BYTES) {
    return { refusal: [`${flag}: the file is larger than ${CHOICES_FILE_MAX_BYTES} bytes`] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { refusal: [`${flag}: the file is not JSON`] };
  }
  const issues = (error: z.ZodError): string[] =>
    error.issues.map((issue) => {
      const at = issue.path.map(String).join('.');
      return `${flag}${at ? ` (${at})` : ''}: ${issue.message}`;
    });
  if (flag === '--template') {
    const checked = forgeTemplateSchema.safeParse(parsed);
    return checked.success
      ? { file: { kind: 'template', template: checked.data } }
      : { refusal: issues(checked.error) };
  }
  const checked = configFileSchema.safeParse(parsed);
  if (checked.success) return { file: { kind: 'config', config: checked.data } };
  return {
    refusal: [
      ...issues(checked.error),
      `${flag} takes ${CONFIG_FILE_KEYS.join(', ')}; the other choices have flags of their own.`,
    ],
  };
}

/**
 * The flags that set how a sample of the whole org is drawn, beside
 * `--fit share` itself, which asks for one: each goes with it alone.
 */
const SAMPLE_FLAGS = [
  '--fit-within',
  '--fit-seed',
  '--fit-draw',
  '--fit-window',
  '--fit-where',
  '--fit-strata',
  '--fit-parents',
  '--fit-children',
  '--fit-whole',
  '--fit-floor',
  '--fit-plan',
] as const;

/**
 * What the line of a clone reads; a removal's and a verification's read their
 * own (`REMOVE_FLAGS`, `VERIFY_FLAGS`).
 */
const CLONE_FLAGS: CommandFlags = {
  switches: [
    '--list-objects',
    '--anonymize',
    ANONYMIZE_EVERYTHING_FLAG,
    '--keep-contact-points',
    '--dry-run',
    '--rehearse',
    '--accept-automation',
    '--accept-emails',
    '--mute-automation',
    '--upsert',
    '--expand-orphans',
    '--apply-assignment-rules',
    '--skip-preflight',
    '--json',
    '--fail-on-partial',
    '--write-uncertain',
    '--files',
    '--files-as-is',
    // A clone of the whole org's own, refused with any other depth below.
    '--no-anonymize',
    '--yes',
    ...CHECKPOINT_FIRST_FLAGS.switches,
    // A removal's, refused with its own words below.
    '--include-changed',
  ],
  values: [
    '--record',
    '--source',
    '--target',
    '--object',
    '--where',
    '--depth',
    '--custom-depth',
    '--max',
    '--max-nodes',
    '--max-total',
    '--max-records-per-object',
    '--max-orphans',
    '--summary',
    '--resume',
    '--exclude',
    '--exclude-object',
    '--owner-map',
    '--owners',
    '--filter',
    '--map',
    '--config',
    '--template',
    '--remap-csv',
    '--max-file-size',
    '--audit',
    // A sample of the whole org's own, refused with any other depth below.
    '--fit',
    ...SAMPLE_FLAGS,
    // A clone from records' own, refused on any other line below.
    '--query',
    '--max-roots',
    '--roots-plan',
    '--max-read-total',
    ...CHECKPOINT_FIRST_FLAGS.values,
  ],
};

/**
 * Why a flag does not go with a clone of the whole org (`--depth all`), by
 * flag: what walks from a root, cuts a table, or holds every row.
 */
const NOT_WITH_THE_WHOLE_ORG: ReadonlyArray<readonly [string, string]> = [
  ['--record', 'it starts from no record'],
  ['--object', 'it starts from no table: --exclude-object leaves one out'],
  [
    '--where',
    'it starts from no table: --filter narrows an object, and --fit-where, with --fit share, ' +
      'draws the roots of a sample among the records that match',
  ],
  [
    '--template',
    'a template holds the choices of a walk from its record or query: give them with --config',
  ],
  ['--custom-depth', 'it walks no depth'],
  ['--max-nodes', 'it takes every object it can, and is refused past 1950 rather than cut'],
  [
    '--max',
    'it copies every row of what it takes: --filter narrows an object, and --fit share copies ' +
      'a sample of the org that fits the target, none of its records without those they name',
  ],
  ['--expand-orphans', 'every parent it reaches is in the org it copies'],
  ['--max-orphans', 'every parent it reaches is in the org it copies'],
  [
    '--rehearse',
    'a rehearsal holds every row it prepares: --dry-run counts what a real run would write ' +
      'and says what would refuse it, writing nothing',
  ],
  [
    '--upsert',
    'its writes go as Bulk API jobs that insert. To copy the org again without its records ' +
      'twice: --resume <journal> takes up a run that stopped, writing nothing it wrote; ' +
      '--remove <summary> takes back a run that ended before the copy is made again; or ' +
      `${commandOf('empty')} --target <alias> --objects <A,B> --dry-run says what emptying ` +
      "the target's objects would delete, every record of them",
  ],
];

/**
 * Exit 2 on a flag that does not go with the depth the line gives: one of a
 * walk from a root with `--depth all`, said each in its words, and one only a
 * clone of the whole org reads (`--yes`, `--no-anonymize`) with any other.
 */
function wholeOrgArgs(has: (flag: string) => boolean, wholeOrg: boolean): void {
  if (!wholeOrg) {
    const only = ['--yes', '--no-anonymize'].filter((flag) => has(flag));
    if (only.length === 0) return;
    process.stderr.write(
      `${only.join(' and ')} ${only.length === 1 ? 'goes' : 'go'} with --depth all: no other ` +
        'clone asks before it writes, and none anonymizes unless --anonymize is given.\n',
    );
    process.exit(2);
  }
  const refused = NOT_WITH_THE_WHOLE_ORG.filter(([flag]) => has(flag));
  if (has('--anonymize') && has('--no-anonymize')) {
    refused.push(['--anonymize', 'it is given --no-anonymize too: give one of them']);
  }
  if (refused.length === 0) return;
  for (const [flag, why] of refused) {
    process.stderr.write(
      `--depth all clones the whole org, and does not go with ${flag}: ${why}.\n`,
    );
  }
  process.exit(2);
}

/** The flags of a sample that each name one object or field, and are given once for each. */
const SAMPLE_FLAGS_REPEATED: readonly string[] = ['--fit-whole', '--fit-where', '--fit-strata'];

/** The flags of a sample given once at most: each sets one option. */
const SAMPLE_FLAGS_ONCE: readonly string[] = SAMPLE_FLAGS.filter(
  (flag) => !SAMPLE_FLAGS_REPEATED.includes(flag),
);

/** The fields of a window, as `--fit-window` names them. */
const WINDOW_FIELDS: Readonly<Record<string, ForgeSampleWindow['field']>> = {
  created: 'CreatedDate',
  modified: 'LastModifiedDate',
};

/** What `--fit-window` takes, as its refusals say it. */
const FIT_WINDOW_WORDS =
  '--fit-window takes created or modified, a colon, then <from>..<to>, each a date, as ' +
  '2025-06-30, or an instant in UTC, as 2025-06-30T12:00:00Z, either left out but not both; ' +
  `or <n>d, the last n days, 1 to ${FORGE_SAMPLE_MAX_LAST_DAYS}`;

/**
 * The window `--fit-window` gives, as a sample takes it: its field, and its
 * bounds as instants in UTC — a date alone at 00:00Z, and as the end the
 * next day's, which the window leaves out — or its last days, fixed when the
 * sample is drawn. A refusal in its words for anything else.
 */
function sampleWindowOf(raw: string): ForgeSampleWindow | { refusal: string } {
  const colon = raw.indexOf(':');
  const field = colon > 0 ? WINDOW_FIELDS[raw.slice(0, colon)] : undefined;
  const span = raw.slice(colon + 1);
  const refused = (why: string): { refusal: string } => ({
    refusal: `${FIT_WINDOW_WORDS}, not "${raw}"${why}.`,
  });
  if (field === undefined) return refused('');
  const days = /^(\d{1,6})d$/.exec(span);
  if (days) {
    const lastDays = Number(days[1]);
    if (lastDays < 1 || lastDays > FORGE_SAMPLE_MAX_LAST_DAYS) {
      return refused(`: ${lastDays} days is out of 1 to ${FORGE_SAMPLE_MAX_LAST_DAYS}`);
    }
    return { field, lastDays };
  }
  const dots = span.indexOf('..');
  if (dots < 0) return refused('');
  const fromRaw = span.slice(0, dots);
  const toRaw = span.slice(dots + 2);
  if (fromRaw === '' && toRaw === '') return refused(': give a start, an end or both');
  const from = fromRaw === '' ? undefined : forgeSampleWindowBound(fromRaw, false);
  const to = toRaw === '' ? undefined : forgeSampleWindowBound(toRaw, true);
  if (fromRaw !== '' && from === undefined) return refused(`: "${fromRaw}" is no such date`);
  if (toRaw !== '' && to === undefined) return refused(`: "${toRaw}" is no such date`);
  if (from !== undefined && to !== undefined && from >= to) {
    return refused(
      `: it starts at ${from} and ends before ${to}, so no root is made in it; ` +
        'the end is left out of the window, a date there taking the whole day',
    );
  }
  return {
    field,
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
  };
}

/**
 * The condition each `--fit-where Object=WHERE` draws that object's roots
 * among, cut at the first `=` as `--filter` is, and held to what a filter
 * takes: 512 characters, no comment marker, no semicolon at its end. A
 * refusal in its words for one that does not read, an object named twice
 * — two conditions of its roots are one, joined with AND or OR —, more
 * objects than a sample filters the roots of, or an object the sample
 * copies whole (`--fit-whole`), every record of which comes whatever the
 * condition, or one the run leaves out (`--exclude-object`).
 */
function sampleRootWhereOf(
  raws: readonly string[],
  run: { whole: readonly string[]; excludedObjects: readonly string[] },
): { where: Record<string, string> } | { refusal: string } {
  const where: Record<string, string> = {};
  const named = new Set<string>();
  for (const raw of raws) {
    const eq = raw.indexOf('=');
    const object = eq > 0 ? raw.slice(0, eq) : '';
    const condition = eq > 0 ? raw.slice(eq + 1) : '';
    if (!API_NAME_RE.test(object) || condition.trim() === '') {
      return {
        refusal:
          `Invalid --fit-where value "${raw}": it takes <Object>=<WHERE>, the condition the ` +
          "roots of Object are drawn among, as Account=BillingCountry = 'France'.",
      };
    }
    if (!soqlWhereFragmentSchema.safeParse(condition).success) {
      return {
        refusal:
          condition.length > 512
            ? `--fit-where condition for "${object}" exceeds 512 chars`
            : `--fit-where condition for "${object}" contains forbidden tokens (--, /*, */, trailing ;)`,
      };
    }
    if (named.has(object.toLowerCase())) {
      return {
        refusal:
          `--fit-where names ${object} twice: give one condition of its roots, the two joined ` +
          'with AND or OR.',
      };
    }
    named.add(object.toLowerCase());
    where[object] = condition;
  }
  const objects = Object.keys(where);
  if (objects.length > FORGE_SAMPLE_MAX_ROOT_WHERE) {
    return {
      refusal: `--fit-where filters the roots of ${FORGE_SAMPLE_MAX_ROOT_WHERE} objects at most, not ${objects.length}.`,
    };
  }
  const among = (names: readonly string[]): string[] => {
    const lower = new Set(names.map((name) => name.toLowerCase()));
    return objects.filter((object) => lower.has(object.toLowerCase()));
  };
  const copiedWhole = among(run.whole);
  if (copiedWhole.length > 0) {
    return {
      refusal:
        `--fit-where filters the roots of ${copiedWhole.join(', ')}, which --fit-whole copies ` +
        'whole: every record of it comes, whatever the condition. Leave it out of --fit-whole, ' +
        'or narrow the object itself with --filter, which leaves records out of the copy.',
    };
  }
  const leftOut = among(run.excludedObjects);
  if (leftOut.length > 0) {
    return {
      refusal:
        `--fit-where and --exclude-object both name ${leftOut.join(', ')}: the run would leave ` +
        'out an object whose roots it draws. Give each to one of them.',
    };
  }
  return { where };
}

/**
 * The fields `--fit-strata` stratifies the roots by, each `Field`, of every
 * object drawn that has it, or `Object.Field`, of that object. A refusal in
 * its words for one that does not read as a field, one given twice, two
 * fields of one object or of every object — the roots of an object are
 * stratified by one field at most —, or more than a sample takes.
 */
function sampleStrataOf(raws: readonly string[]): { strata: string[] } | { refusal: string } {
  const strata: string[] = [];
  for (const raw of raws) {
    if (!FORGE_SAMPLE_STRATUM_PATTERN.test(raw)) {
      return {
        refusal:
          `Invalid --fit-strata value "${raw}": it takes a field, as RecordTypeId, of every ` +
          'object drawn that has it, or an object and its field, as Account.RecordTypeId.',
      };
    }
    if (strata.some((stratum) => stratum.toLowerCase() === raw.toLowerCase())) {
      return { refusal: `--fit-strata ${raw} is given twice: give it once.` };
    }
    strata.push(raw);
  }
  if (strata.length > FORGE_SAMPLE_MAX_STRATA) {
    return {
      refusal: `--fit-strata stratifies the roots by ${FORGE_SAMPLE_MAX_STRATA} fields at most, not ${strata.length}.`,
    };
  }
  const checked = forgeSampleStrataSchema.safeParse(strata);
  if (!checked.success) {
    return {
      refusal:
        `--fit-strata ${checked.error.issues.map((issue) => issue.message).join('; ')}: give ` +
        'each object one field, its own (Object.Field) or the one every object takes (Field).',
    };
  }
  return { strata };
}

/** The most records a sample takes of each object whatever its share (`--fit-floor`), as a config takes it. */
const SAMPLE_FLOOR_MOST = 10_000;

/** The most children a record brings through a relation (`--fit-children`), as a config takes it. */
const SAMPLE_CHILDREN_MOST = 1_000_000;

/** The most MB a sample may be asked to take (`--fit-within`), as a config takes it. */
const SAMPLE_WITHIN_MOST_MB = 1_000_000;

/** The file of a plan's folder that says what it holds: what `--fit-plan` may name besides the folder. */
const SAMPLE_MANIFEST = 'sample.json';

/**
 * The sample of the whole org the line asks (`--fit share` and its `--fit-*`
 * flags), or nothing when it asks none; exits 2, nothing reached, on a line
 * that does not read: a `--fit-*` flag without `--fit share`, `--fit share`
 * without `--depth all` — a walk reads what it reaches —, with `--files`,
 * whose files no sample copies yet, or with `--list-objects`, which draws
 * nothing; `--fit-plan` with `--resume`, which writes the plan its journal
 * names; an object asked whole and left out at once; a flag given twice, or
 * a value out of its range; a window that does not read or holds no instant
 * (`--fit-window`); a filter of the roots that does not read, given twice
 * for an object, or of an object copied whole or left out (`--fit-where`);
 * a field the roots are stratified by twice, or two of one object
 * (`--fit-strata`). Each in its words. Exported so it can be tested.
 *
 * What only the source can say — a field it does not hold or cannot group
 * by, a condition it refuses, an object with no root — is refused as the
 * sample is drawn, before any id is read (`SAMPLE_DRAW_INVALID`, exit 2).
 *
 * `--max-total` is a bound of the sample as of any run, its default too: a
 * sample past it would be refused at its gate, so none is drawn past it.
 */
export function sampleArgsOf(
  args: readonly string[],
  run: {
    wholeOrg: boolean;
    maxTotal: number;
    maxTotalGiven: boolean;
    excludedObjects: readonly string[];
  },
): CliSample | undefined {
  const refuse = (line: string): never => {
    process.stderr.write(`${line}\n`);
    return process.exit(2);
  };
  const values = (flag: string): string[] =>
    args.flatMap((arg, i) => (arg === flag && i + 1 < args.length ? [args[i + 1]] : []));
  const asked = (flag: string): boolean => args.includes(flag);
  const fitted = SAMPLE_FLAGS.filter((flag) => asked(flag));
  if (!asked('--fit')) {
    if (fitted.length === 0) return undefined;
    return refuse(
      `${fitted.join(', ')} ${fitted.length === 1 ? 'goes' : 'go'} with --depth all --fit share: ` +
        `${fitted.length === 1 ? 'it sets' : 'they set'} how a sample of the whole org is drawn, ` +
        'and the line asks for none.',
    );
  }
  const share = values('--fit');
  if (share.length !== 1 || share[0] !== 'share') {
    return refuse(`--fit takes share, once, not "${share.join(' ')}".`);
  }
  if (!run.wholeOrg) {
    return refuse(
      '--fit share goes with --depth all: it copies a sample of the whole org that fits the ' +
        'target. A clone of a record or of tables reads what it reaches: --max caps each object.',
    );
  }
  // A sample is asked where the whole org does not fit the target: a copy of
  // every record with its files, named here as the other way, met there the
  // refusal of the data storage the sample was asked to stay under.
  if (asked('--files')) {
    return refuse(
      '--fit share copies no files: the sample goes without the files of its records, and ' +
        '--files does not go with it. Leave out --files.',
    );
  }
  if (asked('--list-objects')) {
    return refuse(
      '--list-objects lists the objects of the graph and draws no sample: leave out --fit share.',
    );
  }
  if (asked('--fit-plan') && asked('--resume')) {
    return refuse(
      '--fit-plan does not go with --resume: a run taken up writes the plan its journal names, ' +
        'the one it began with.',
    );
  }
  for (const flag of SAMPLE_FLAGS_ONCE) {
    if (values(flag).length > 1) refuse(`${flag} is given twice: give it once.`);
  }
  const one = (flag: string): string | undefined => values(flag)[0];
  const options: ForgeSampleOptions = { maxTotal: run.maxTotal };
  const within = one('--fit-within');
  if (within !== undefined) {
    const mb = Number(within);
    if (!/^\d+(?:\.\d+)?$/.test(within) || mb <= 0 || mb > SAMPLE_WITHIN_MOST_MB) {
      refuse(
        `--fit-within takes a number of MB above 0, up to ${SAMPLE_WITHIN_MOST_MB}, not "${within}".`,
      );
    }
    options.withinMB = mb;
  }
  const seed = one('--fit-seed');
  if (seed !== undefined) {
    if (!/^\d{1,15}$/.test(seed)) {
      refuse(`--fit-seed takes a whole number, 0 or more, not "${seed}".`);
    }
    options.seed = Number(seed);
  }
  const draw = one('--fit-draw');
  if (draw !== undefined) {
    if (draw !== 'uniform' && draw !== 'recent' && draw !== 'oldest') {
      refuse(
        `--fit-draw takes uniform, the roots spread over each object by the seed, recent, ` +
          `the newest by their creation date, or oldest, the oldest by it, not "${draw}".`,
      );
    }
    options.draw = draw as ForgeSampleDraw;
  }
  const windowRaw = one('--fit-window');
  if (windowRaw !== undefined) {
    const window = sampleWindowOf(windowRaw);
    if ('refusal' in window) refuse(window.refusal);
    else options.window = window;
  }
  const parents = one('--fit-parents');
  if (parents !== undefined) {
    if (parents !== 'all' && parents !== 'required') {
      refuse(
        `--fit-parents takes all, the records an optional lookup names copied without their ` +
          `children, or required, such a lookup left empty, not "${parents}".`,
      );
    }
    options.parents = parents as 'all' | 'required';
  }
  const children = one('--fit-children');
  if (children !== undefined) {
    const n = Number(children);
    if (children === 'all') options.children = 'all';
    else if (/^\d{1,7}$/.test(children) && n >= 1 && n <= SAMPLE_CHILDREN_MOST) {
      options.children = n;
    } else {
      refuse(
        `--fit-children takes a whole number of children from 1 to ${SAMPLE_CHILDREN_MOST}, or ` +
          `all, not "${children}".`,
      );
    }
  }
  const whole: string[] = [];
  for (const name of values('--fit-whole')) {
    if (!API_NAME_RE.test(name)) {
      refuse(`Invalid --fit-whole value "${name}" (must match SObject API name pattern)`);
    }
    if (!whole.includes(name)) whole.push(name);
  }
  const both = whole.filter((name) => run.excludedObjects.includes(name));
  if (both.length > 0) {
    refuse(
      `--fit-whole and --exclude-object both name ${both.join(', ')}: the sample would copy ` +
        'whole an object the run leaves out. Give each to one of them.',
    );
  }
  if (whole.length > 0) options.whole = whole;
  const rootWhere = sampleRootWhereOf(values('--fit-where'), {
    whole,
    excludedObjects: run.excludedObjects,
  });
  if ('refusal' in rootWhere) refuse(rootWhere.refusal);
  else if (Object.keys(rootWhere.where).length > 0) options.rootWhere = rootWhere.where;
  const strata = sampleStrataOf(values('--fit-strata'));
  if ('refusal' in strata) refuse(strata.refusal);
  else if (strata.strata.length > 0) options.strata = strata.strata;
  const floor = one('--fit-floor');
  if (floor !== undefined) {
    const n = Number(floor);
    if (!/^\d{1,5}$/.test(floor) || n > SAMPLE_FLOOR_MOST) {
      refuse(
        `--fit-floor takes a whole number of records from 0 to ${SAMPLE_FLOOR_MOST}, not "${floor}".`,
      );
    }
    options.floor = n;
  }
  const plan = one('--fit-plan');
  if (plan !== undefined) {
    // The folder its dry run printed, or the manifest in it.
    const given = resolvePath(plan);
    options.plan = basename(given) === SAMPLE_MANIFEST ? dirname(given) : given;
  }
  return { options, maxTotalGiven: run.maxTotalGiven };
}

/** The flags of a clone from records, besides `--record` given more than once. */
const ROOTS_FLAGS = ['--query', '--max-roots', '--roots-plan', '--max-read-total'] as const;

/**
 * What `--query` does not go with: what reads a record, whole tables, or the
 * whole org and the sample of it — `--fit` and every flag a sample is drawn
 * by (`SAMPLE_FLAGS`), those to come with it.
 */
const NOT_WITH_A_QUERY: readonly string[] = [
  '--record',
  '--object',
  '--where',
  '--fit',
  ...SAMPLE_FLAGS,
];

/**
 * The records a clone from records takes as its roots, as the line asks
 * them, or nothing for any other clone: the records a query chooses
 * (`--query`), or several named one by one (`--record` given more than
 * once); the most it takes (`--max-roots`); the plan of them a dry run keeps
 * and a run takes (`--roots-plan`); and the most records it reads in all
 * before it writes (`--max-read-total`).
 *
 * Exits 2, nothing reached, on a line that does not read, each in its words:
 * `--query` with a flag of another clone, or a query that cannot choose the
 * records it clones (`ROOTS_QUERY_REFUSED`); a LIMIT past the most the run
 * takes; records named of two objects, or more of them than it takes;
 * `--roots-plan` with `--resume`, which takes its roots from its journal, or
 * with a line that reads no record; a flag of a clone from records on any
 * other line. Exported so it can be tested.
 */
export function rootsArgsOf(args: readonly string[]): CliRoots | undefined {
  const has = (flag: string): boolean => args.includes(flag);
  const valuesOf = (flag: string): Array<string | undefined> =>
    args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []));
  const refuse = (line: string): never => {
    process.stderr.write(`${line}\n`);
    return process.exit(2);
  };
  const queries = valuesOf('--query');
  const records = valuesOf('--record');
  if (queries.length === 0 && records.length < 2) {
    const given = ROOTS_FLAGS.filter((flag) => has(flag));
    if (given.length > 0) {
      refuse(
        `${given.join(', ')} ${given.length === 1 ? 'goes' : 'go'} with --query, or with ` +
          '--record given more than once: a clone of one record, of tables or of the whole ' +
          'org takes no roots of its own.',
      );
    }
    return undefined;
  }
  const whole = (flag: string, raw: string | undefined, most: number): number => {
    const n = Number(raw);
    if (raw === undefined || raw.startsWith('--') || !Number.isInteger(n) || n < 1 || n > most) {
      return refuse(`${flag} takes a whole number, 1 to ${most.toLocaleString('en-US')}.`);
    }
    return n;
  };
  const once = (flag: string): string | undefined => {
    const given = valuesOf(flag);
    if (given.length > 1) refuse(`${flag} is given ${given.length} times: give it once.`);
    return given[0];
  };
  const capRaw = once('--max-roots');
  const cap =
    capRaw === undefined && !has('--max-roots')
      ? FORGE_ROOTS_DEFAULT
      : whole('--max-roots', capRaw, FORGE_ROOTS_MAX);
  const totalRaw = once('--max-read-total');
  const readTotal =
    totalRaw === undefined && !has('--max-read-total')
      ? undefined
      : whole('--max-read-total', totalRaw, Number.MAX_SAFE_INTEGER);
  const planRaw = once('--roots-plan');
  if (has('--roots-plan')) {
    if (planRaw === undefined || planRaw.startsWith('--')) {
      refuse('--roots-plan takes the file a dry run keeps the records it chooses in.');
    }
    const without: Array<[string, string]> = [
      ['--resume', 'a run taken up writes the roots its journal names'],
      ['--list-objects', 'it reads no record'],
      ['--rehearse', 'a rehearsal keeps nothing of what it reads'],
    ];
    const refused = without.filter(([flag]) => has(flag));
    if (refused.length > 0) {
      refuse(
        `--roots-plan does not go with ${refused.map(([flag, why]) => `${flag}: ${why}`).join('; ')}.`,
      );
    }
  }
  const plan = planRaw !== undefined ? resolvePath(planRaw) : undefined;
  const bounds = {
    cap,
    ...(plan !== undefined ? { plan } : {}),
    ...(readTotal ? { readTotal } : {}),
  };

  if (queries.length > 0) {
    const others = [
      ...NOT_WITH_A_QUERY.filter((flag) => has(flag)),
      ...(valuesOf('--depth').includes('all') ? ['--depth all'] : []),
    ];
    if (others.length > 0) {
      refuse(
        `--query clones the records a query chooses, each with what the clone of that record ` +
          `copies: it does not go with ${others.join(', ')} (--record names records one by one, ` +
          '--object reads whole tables, --depth all copies the whole org or a sample of it).',
      );
    }
    const soql = once('--query');
    if (soql === undefined || soql.trim() === '' || soql.startsWith('--')) {
      return refuse('--query takes a SOQL query, as SELECT Id FROM Account WHERE …');
    }
    const issue = soqlRootQueryIssue(soql);
    const read = soqlRootQuery(soql);
    if (issue !== undefined || !read) {
      return refuse(
        refusedLine({
          code: 'ROOTS_QUERY_REFUSED',
          message: `${soqlRootIssueWords(issue ?? { kind: 'noObject' })}. Nothing was read or written.`,
        }),
      );
    }
    if (read.limit !== null && read.limit > cap) {
      refuse(
        `--query: its LIMIT ${read.limit} is past the ${cap} records a run clones: give ` +
          `--max-roots ${read.limit} (up to ${FORGE_ROOTS_MAX.toLocaleString('en-US')}), or a ` +
          'lower LIMIT.',
      );
    }
    return {
      query: {
        soql: soql.trim(),
        objectApiName: read.objectApiName,
        roots: {
          ...(read.where !== null ? { where: read.where } : {}),
          ...(read.orderBy !== null ? { orderBy: read.orderBy } : {}),
          ...(read.limit !== null ? { limit: read.limit } : {}),
        },
      },
      ...bounds,
    };
  }

  // Several records named one by one: one object's, each once, no more than
  // the run takes. The line says it all, and is refused before any org is
  // reached.
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const id of records) {
    if (id === undefined || !SF_ID_RE.test(id)) {
      refuse(`--record takes the 15- or 18-character id of a record: "${id ?? ''}" is none.`);
    }
    const key = (id ?? '').slice(0, 15);
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(id ?? '');
  }
  const prefixes = [...new Set(ids.map((id) => id.slice(0, 3)))];
  if (prefixes.length > 1) {
    refuse(
      `--record names records of ${prefixes.length} objects (${prefixes.map((p) => `${p}…`).join(', ')}): ` +
        'a clone from records takes the records of one object; clone each object’s apart, or ' +
        'choose them with --query.',
    );
  }
  if (ids.length > cap) {
    refuse(
      `--record names ${ids.length} records, past the ${cap} a run clones: give --max-roots ` +
        `${Math.min(ids.length, FORGE_ROOTS_MAX)} (up to ${FORGE_ROOTS_MAX.toLocaleString('en-US')}), ` +
        'or name fewer.',
    );
  }
  return { ids, ...bounds };
}

/** The command line read and checked; exits on `--help` or a bad flag. Exported so it can be tested. */
export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliArgs {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  // `--dry-run=true`, the way a pipeline writes `--dry-run=$DRY_RUN`, or a
  // misspelt `--dryrun`, was dropped without a word, and the clone wrote.
  refuseUnreadArguments(args, CLONE_FLAGS);
  const get = (flag: string, fallback?: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
  };
  const has = (flag: string): boolean => args.includes(flag);

  // The choices a file brings, read before anything else is checked: a
  // template may name the record to clone.
  if (has('--config') && has('--template')) {
    process.stderr.write('--config and --template: give one of them.\n');
    process.exit(2);
  }
  const choicesFlag: ChoicesFlag | undefined = has('--template')
    ? '--template'
    : has('--config')
      ? '--config'
      : undefined;
  const choicesPath = choicesFlag ? get(choicesFlag) : undefined;
  let choices: ChoicesFile | undefined;
  if (choicesFlag) {
    if (!choicesPath || choicesPath.startsWith('--')) {
      process.stderr.write(`${choicesFlag} takes the path of a JSON file.\n`);
      process.exit(2);
    }
    let text: string;
    try {
      text = readFileSync(choicesPath, 'utf8');
    } catch (err: unknown) {
      process.stderr.write(
        `${choicesFlag}: cannot read ${choicesPath}: ${extractErrorMessage(err)}\n`,
      );
      process.exit(2);
    }
    const read = readChoicesFile(choicesFlag, text);
    if ('refusal' in read) {
      for (const line of read.refusal) process.stderr.write(`${line}\n`);
      process.exit(2);
    }
    choices = read.file;
  }
  const template = choices?.kind === 'template' ? choices.template : undefined;
  // The records a query chooses, or several named one by one: what goes with
  // neither is refused before anything else is read.
  const roots = rootsArgsOf(args);
  // The whole org instead of a record or tables: what goes with a walk from
  // a root is refused before anything else is read, each flag in its words.
  const wholeOrg = get('--depth') === 'all';
  wholeOrgArgs(has, wholeOrg);
  /** What the file decides, leaves out, filters and maps: the template's config, or the config. */
  const fileChoices: Partial<ForgeConfigInput> =
    choices?.kind === 'template' ? { ...choices.template.config } : (choices?.config ?? {});
  // A template of a query holds the query's WHERE clause as its root's filter:
  // the command clones a record, and held to that clause, the record's own
  // object could read nothing. The panel leaves it to the query too.
  const queryRoot =
    template?.config.soqlQuery !== undefined ? queryRootOf(template.config.soqlQuery) : undefined;
  /** The condition of a template's query, the filter of its root: what `--where` gives it. */
  const queryWhere =
    queryRoot !== undefined ? fileChoices.objectSoqlFilters?.[queryRoot] : undefined;
  if (queryRoot !== undefined && fileChoices.objectSoqlFilters?.[queryRoot] !== undefined) {
    const filters = { ...fileChoices.objectSoqlFilters };
    delete filters[queryRoot];
    fileChoices.objectSoqlFilters = filters;
  }

  // Whole tables instead of a record: the objects named, each through its
  // filter, read and written as the panel runs a query.
  const tables = tableArgs(args);
  if (tables) {
    const refused = ['--record', '--expand-orphans', '--max-orphans', '--rehearse'].filter((flag) =>
      has(flag),
    );
    if (refused.length > 0) {
      // A rehearsal is asked to know what the target would refuse: the dry
      // run of the tables says what a real run would be refused for.
      const instead = refused.includes('--rehearse')
        ? ' --dry-run reads the tables and counts what a real run would write, and says what ' +
          'would refuse it, writing nothing.'
        : '';
      process.stderr.write(
        `--object clones whole tables, as the panel runs a query: it does not go with ` +
          `${refused.join(', ')}, which ${refused.length === 1 ? 'goes' : 'go'} with a clone ` +
          `of one record (--record).${instead}\n`,
      );
      process.exit(2);
    }
    // A template's choices go with the tables, its record or query aside: the
    // tables are the line's. Its orphan parents are refused as the flag is.
    if (template?.config.expandOrphanParents === true) {
      process.stderr.write(
        '--template: the template brings orphan parents (expandOrphanParents), which go with ' +
          'a clone of one record (--record), not with --object.\n',
      );
      process.exit(2);
    }
  }
  const templateRecord =
    template?.config.inputMode === 'record' ? template.config.recordId : undefined;
  if (template && !tables && !roots?.query && !has('--record') && !templateRecord) {
    process.stderr.write(
      `${templateWithoutInputWords(template.config.inputMode, queryRoot, queryWhere)}\n`,
    );
    process.exit(2);
  }
  const record =
    tables || wholeOrg || roots?.query ? undefined : (get('--record') ?? templateRecord);
  const source = get('--source');
  const target = get('--target');
  const missing = [
    ...(!record && !tables && !wholeOrg && !roots ? ['what to clone'] : []),
    ...(!source ? ['--source'] : []),
    ...(!target ? ['--target'] : []),
  ];
  if (missing.length > 0 || !source || !target) {
    process.stderr.write(`${missingFlagsWords(missing)}\n`);
    process.exit(2);
  }
  // The flag says what a removal takes; on a clone it would do nothing, and is
  // refused rather than ignored.
  if (has('--include-changed')) {
    process.stderr.write('--include-changed goes with --remove.\n');
    process.exit(2);
  }
  // A rehearsal creates rows and keeps none: a dry run writes none to judge,
  // an upsert writes over records a rehearsal cannot judge, and there is no
  // file copied nor id kept to export.
  const withRehearse = ['--dry-run', '--upsert', '--files', '--remap-csv', '--list-objects'].filter(
    (flag) => has(flag),
  );
  if (has('--rehearse') && withRehearse.length > 0) {
    process.stderr.write(`--rehearse does not go with ${withRehearse.join(', ')}.\n`);
    process.exit(2);
  }
  const summary = summaryArg(args);
  // A checkpoint of what the run writes, taken before its first write: of a
  // run that writes, and keeps, what it writes.
  const checkpointFirst = checkpointFirstArgs(args, [
    {
      flag: '--rehearse',
      why: 'a rehearsal keeps nothing it creates in the target, and there is nothing to take back.',
    },
    { flag: '--list-objects', why: 'it lists the objects of the graph, and writes nothing.' },
    {
      flag: '--resume',
      why:
        'a run taken up is the run its first part began, and a checkpoint taken now would hold ' +
        'what that part wrote: rewind to the one it took, if it took one.',
    },
  ]);

  // A template's depth and caps, each unless its flag is given.
  const depthRaw = get('--depth') ?? template?.config.depth ?? 'custom';
  const customDepthRaw =
    get('--custom-depth') ??
    (template?.config.customDepth !== undefined ? String(template.config.customDepth) : '5');
  const maxRaw =
    get('--max') ??
    (template?.config.maxRecordsPerObject !== undefined
      ? String(template.config.maxRecordsPerObject)
      : undefined);
  const maxNodesRaw =
    get('--max-nodes') ??
    (template?.config.maxNodes !== undefined ? String(template.config.maxNodes) : undefined);
  const maxTotalRaw = get('--max-total');
  const readCeilingRaw = get('--max-records-per-object');
  // Repeatable flags: scan all positions for matches.
  const collectRepeated = (flag: string): string[] => {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === flag && i + 1 < args.length) out.push(args[i + 1]);
    }
    return out;
  };
  // The file's exclusions, filters and mappings first; the flags' are added
  // to them, or put in place of theirs for the same object, user or field.
  const fieldExclusions: Record<string, string[]> = Object.fromEntries(
    Object.entries(fileChoices.fieldExclusions ?? {}).map(([obj, fields]) => [obj, [...fields]]),
  );
  for (const raw of collectRepeated('--exclude')) {
    const dotIdx = raw.indexOf('.');
    if (dotIdx <= 0 || dotIdx === raw.length - 1) {
      process.stderr.write(`Invalid --exclude value "${raw}" (expected Object.field)\n`);
      process.exit(2);
    }
    const obj = raw.slice(0, dotIdx);
    const field = raw.slice(dotIdx + 1);
    if (!API_NAME_RE.test(obj) || !API_NAME_RE.test(field)) {
      process.stderr.write(
        `Invalid --exclude name in "${raw}" (must match SObject API name pattern)\n`,
      );
      process.exit(2);
    }
    const fields = (fieldExclusions[obj] ??= []);
    if (!fields.includes(field)) fields.push(field);
  }
  const excludedObjects: string[] = [...(fileChoices.excludedObjects ?? [])];
  for (const obj of collectRepeated('--exclude-object')) {
    if (!API_NAME_RE.test(obj)) {
      process.stderr.write(
        `Invalid --exclude-object value "${obj}" (must match SObject API name pattern)\n`,
      );
      process.exit(2);
    }
    if (!excludedObjects.includes(obj)) excludedObjects.push(obj);
  }
  const ownerMappings: Record<string, string> = { ...fileChoices.ownerMappings };
  for (const raw of collectRepeated('--owner-map')) {
    const eqIdx = raw.indexOf('=');
    if (eqIdx <= 0 || eqIdx === raw.length - 1) {
      process.stderr.write(`Invalid --owner-map value "${raw}" (expected sourceId=targetId)\n`);
      process.exit(2);
    }
    const src = raw.slice(0, eqIdx);
    const tgt = raw.slice(eqIdx + 1);
    if (!SF_ID_RE.test(src) || !SF_ID_RE.test(tgt)) {
      process.stderr.write(
        `Invalid --owner-map IDs in "${raw}" (must be 15 or 18 char Salesforce IDs)\n`,
      );
      process.exit(2);
    }
    ownerMappings[src] = tgt;
  }
  // Whose the records go in as past the owners mapped: the flag's, else the
  // file's, else each kind of clone's own default, the line saying nothing.
  const ownersRaw = get('--owners') ?? fileChoices.owners;
  if (ownersRaw !== undefined && ownersRaw !== 'same' && ownersRaw !== 'me') {
    process.stderr.write(
      `--owners takes same, each record keeping its owner where the target holds the same ` +
        `active user or queue, or me, the user the clone writes as: not "${ownersRaw}".\n`,
    );
    process.exit(2);
  }
  const owners: ForgeOwnersChoice | undefined = ownersRaw;
  const objectSoqlFilters: Record<string, string> = { ...fileChoices.objectSoqlFilters };
  for (const raw of collectRepeated('--filter')) {
    const eqIdx = raw.indexOf('=');
    if (eqIdx <= 0 || eqIdx === raw.length - 1) {
      process.stderr.write(`Invalid --filter value "${raw}" (expected Object=where-clause)\n`);
      process.exit(2);
    }
    const obj = raw.slice(0, eqIdx);
    const where = raw.slice(eqIdx + 1);
    if (where.length > 512) {
      process.stderr.write(`--filter where-clause for "${obj}" exceeds 512 chars\n`);
      process.exit(2);
    }
    if (/--|\/\*|\*\/|;\s*$/.test(where)) {
      process.stderr.write(
        `--filter where-clause for "${obj}" contains forbidden tokens (--, /*, */, trailing ;)\n`,
      );
      process.exit(2);
    }
    objectSoqlFilters[obj] = where;
  }
  // The condition given with an --object is that table's filter, over the
  // file's; given with --filter too, the run could not say which one it read.
  const filtered = new Set(
    collectRepeated('--filter').map((raw) => raw.slice(0, raw.indexOf('='))),
  );
  for (const table of tables ?? []) {
    if (table.where === undefined) continue;
    if (filtered.has(table.objectApiName)) {
      process.stderr.write(
        `--where and --filter both filter ${table.objectApiName}: give one of them.\n`,
      );
      process.exit(2);
    }
    if (table.where.length > 512) {
      process.stderr.write(`--where for "${table.objectApiName}" exceeds 512 chars\n`);
      process.exit(2);
    }
    if (/--|\/\*|\*\/|;\s*$/.test(table.where)) {
      process.stderr.write(
        `--where for "${table.objectApiName}" contains forbidden tokens (--, /*, */, trailing ;)\n`,
      );
      process.exit(2);
    }
    objectSoqlFilters[table.objectApiName] = table.where;
  }
  const fieldMappings: Record<string, Record<string, string>> = Object.fromEntries(
    Object.entries(fileChoices.fieldMappings ?? {}).map(([obj, renames]) => [obj, { ...renames }]),
  );
  for (const raw of collectRepeated('--map')) {
    const dotIdx = raw.indexOf('.');
    const eqIdx = raw.indexOf('=');
    if (dotIdx <= 0 || eqIdx <= dotIdx + 1 || eqIdx === raw.length - 1) {
      process.stderr.write(
        `Invalid --map value "${raw}" (expected Object.sourceField=targetField)\n`,
      );
      process.exit(2);
    }
    const obj = raw.slice(0, dotIdx);
    const src = raw.slice(dotIdx + 1, eqIdx);
    const tgt = raw.slice(eqIdx + 1);
    if (!API_NAME_RE.test(src) || !API_NAME_RE.test(tgt)) {
      process.stderr.write(
        `Invalid --map field name in "${raw}" (must match SObject API name pattern)\n`,
      );
      process.exit(2);
    }
    (fieldMappings[obj] ??= {})[src] = tgt;
  }
  const customDepth = customDepthRaw ? Number(customDepthRaw) : 5;
  const maxRecordsPerObject = maxRaw ? Number(maxRaw) : undefined;
  // Discovery stops at fifty objects by default, which a CRM graph exceeds
  // long before it has reached everything the clone could hold: an
  // Opportunity's fifty-odd children fill it before its quotes' lines are
  // reached. The catalog the lines price from comes whatever the cap.
  const maxNodes = maxNodesRaw ? Number(maxNodesRaw) : undefined;
  if (maxNodes !== undefined && (!Number.isInteger(maxNodes) || maxNodes < 1)) {
    process.stderr.write('--max-nodes takes a whole number of objects, 1 or more.\n');
    process.exit(2);
  }
  const maxOrphans = maxOrphansArg(get('--max-orphans'), {
    given: has('--max-orphans'),
    expands: has('--expand-orphans') || template?.config.expandOrphanParents === true,
  });
  // A run of one record whose scope widened wrote 34 216 records into a
  // sandbox where its dry run had said 37: no run writes past this many.
  const maxTotal = maxTotalRaw === undefined ? DEFAULT_MAX_TOTAL : Number(maxTotalRaw);
  if (!Number.isInteger(maxTotal) || maxTotal < 1) {
    process.stderr.write('--max-total takes a whole number of records, 1 or more.\n');
    process.exit(2);
  }
  const readCeiling =
    readCeilingRaw === undefined ? FORGE_READ_CEILING_PER_OBJECT : Number(readCeilingRaw);
  if (
    !Number.isInteger(readCeiling) ||
    readCeiling < 1 ||
    readCeiling > FORGE_MAX_RECORDS_PER_OBJECT_BOUND
  ) {
    process.stderr.write(
      `--max-records-per-object takes a whole number of records, 1 to ` +
        `${FORGE_MAX_RECORDS_PER_OBJECT_BOUND}.\n`,
    );
    process.exit(2);
  }
  const pageSizeRaw = env['SANDFORGE_FORGE_PAGE_SIZE'];
  const pageSize =
    pageSizeRaw === undefined || pageSizeRaw === '' ? undefined : Number(pageSizeRaw);
  if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1)) {
    process.stderr.write('SANDFORGE_FORGE_PAGE_SIZE takes a whole number of rows, 1 or more.\n');
    process.exit(2);
  }
  // A template that anonymizes or keeps contact points does so unless told
  // otherwise; there is no flag to turn either off, so the flag adds to it.
  if (has(ANONYMIZE_EVERYTHING_FLAG) && has('--no-anonymize')) {
    process.stderr.write(
      `${ANONYMIZE_EVERYTHING_FLAG} anonymizes every personal field, and --no-anonymize none: ` +
        'give one of them.\n',
    );
    process.exit(2);
  }
  // The flag, the variable, or a template saved from a run in the mode, its
  // switch on: the panel copies the line of such a run with the template
  // alone, and read without its mode, it anonymized every field the mode adds
  // as read. --no-anonymize, of a clone of the whole org, still copies the
  // personal data as the source holds it.
  const templateEverything =
    template?.config.anonymizePII === true && template.config.anonymizationMode === 'everything';
  const anonymizationMode: RunAnonymizationMode =
    !has('--no-anonymize') &&
    (templateEverything || commandLineRunMode(has(ANONYMIZE_EVERYTHING_FLAG), env) === 'everything')
      ? 'everything'
      : 'standard';
  const anonymize =
    has('--anonymize') ||
    anonymizationMode === 'everything' ||
    template?.config.anonymizePII === true;
  const keepContactPoints =
    has('--keep-contact-points') || template?.config.keepContactPoints === true;
  const files = fileCopyArgs(args, anonymize);
  const decisions = runDecisionsOf(fileChoices);
  // A sample of the whole org rather than every record, read once the bound
  // on the records and the objects left out are.
  const sample = sampleArgsOf(args, {
    wholeOrg,
    maxTotal,
    maxTotalGiven: maxTotalRaw !== undefined,
    excludedObjects,
  });

  // The schema the wizard's ForgeConfig goes through, run on the same fields.
  // Without it `--depth deep` was cast into the union, and a malformed record
  // ID or object name was only refused after both orgs had been authenticated.
  // A walk from a record or from tables takes a walk's depths; `all`, the
  // clone of a whole org, goes with the `org` input and nothing of a walk.
  const schema = wholeOrg
    ? forgeConfigSchemaStrict
    : forgeConfigSchemaStrict.safeExtend({ depth: forgeDepthSchema });
  const checked = schema.safeParse({
    ...cloneInputOf({ record, tables, depth: wholeOrg ? 'all' : undefined, roots }),
    depth: depthRaw,
    customDepth: depthRaw === 'custom' ? customDepth : undefined,
    sourceOrgId: source,
    targetOrgId: target,
    anonymizePII: anonymize,
    ...(anonymizationMode === 'everything' ? { anonymizationMode } : {}),
    keepContactPoints,
    skipEmpty: true,
    batchSize: 'auto',
    maxRecordsPerObject,
    fieldExclusions,
    excludedObjects,
    ownerMappings,
    ...(owners !== undefined ? { owners } : {}),
    objectSoqlFilters,
    fieldMappings,
    ...decisions,
    ...(sample ? { sample: sample.options } : {}),
  });
  if (!checked.success) {
    for (const issue of checked.error.issues) {
      const [field, ...rest] = issue.path.map(String);
      const flag =
        FLAG_OF_FIELD[field ?? ''] ??
        (choicesFlag && field ? `${choicesFlag} ${field}` : (field ?? 'arguments'));
      const at = rest.length > 0 ? ` (${rest.join('.')})` : '';
      process.stderr.write(`Invalid ${flag}${at}: ${issue.message}\n`);
    }
    process.exit(2);
  }

  return {
    record,
    ...(roots ? { roots } : {}),
    tables,
    source,
    target,
    depth: checked.data.depth,
    customDepth,
    maxNodes,
    maxRecordsPerObject,
    anonymize,
    anonymizationMode,
    anonymizeGiven:
      has('--anonymize') || has('--no-anonymize') || anonymizationMode === 'everything',
    yes: has('--yes'),
    keepContactPoints: checked.data.keepContactPoints === true,
    dryRun: has('--dry-run'),
    listObjects: has('--list-objects'),
    upsert: has('--upsert'),
    expandOrphans: has('--expand-orphans') || template?.config.expandOrphanParents === true,
    ...(maxOrphans !== undefined ? { maxOrphans } : {}),
    applyAssignmentRules:
      has('--apply-assignment-rules') || template?.config.applyAssignmentRules === true,
    skipPreflight: has('--skip-preflight'),
    json: has('--json'),
    failOnPartial: has('--fail-on-partial'),
    summary,
    fieldExclusions,
    excludedObjects,
    ownerMappings,
    ...(owners !== undefined ? { owners } : {}),
    objectSoqlFilters,
    fieldMappings,
    remapCsv: remapCsvArg(args),
    files,
    acceptAutomation: has('--accept-automation'),
    acceptEmails: has('--accept-emails'),
    muteAutomation: has('--mute-automation'),
    ...(checkpointFirst !== undefined ? { checkpointFirst } : {}),
    maxTotal,
    readCeiling,
    ...(pageSize !== undefined ? { pageSize } : {}),
    rehearse: has('--rehearse'),
    decisions,
    anonymizationRules: { ...template?.anonymization?.rules },
    anonymizeFields: template?.anonymization?.fields,
    choicesFrom: choicesFlag && choicesPath ? { flag: choicesFlag, path: choicesPath } : undefined,
    audit: auditArg(args),
    resume: resumeArg(args),
    writeUncertain: writeUncertainArg(args),
    ...(sample ? { sample } : {}),
  };
}

/** Whether `--write-uncertain` was given; exits 2 on one given without `--resume`. */
function writeUncertainArg(args: readonly string[]): boolean {
  if (!args.includes('--write-uncertain')) return false;
  if (!args.includes('--resume')) {
    process.stderr.write(
      '--write-uncertain goes with --resume: it writes the rows of a call under way when the ' +
        'run stopped that the target may already hold.\n',
    );
    process.exit(2);
  }
  return true;
}

/**
 * Why a resume stops before it writes, when the target may already hold rows
 * of a call the run had under way: how many, of which objects, why for each
 * — a Bulk API job the org has not ended, named with its state and what it
 * processed, and when to run the resume again; rows the journal cannot tell
 * apart; records the resume cannot tell from them, or an object it could not
 * read — and the ways on. Run for real, a resume a few minutes after its run
 * was killed found the job the run had opened `Open`, 0 rows processed, and
 * said the target held records it could not tell from the rows, which it did
 * not: waiting out the hour was all it took. Exported so it can be tested.
 */
export function uncertainRefusal(reconciled: InFlightReconciliation, target: string): string {
  const rows = uncertainRows(reconciled);
  const sum = (list: ReadonlyArray<{ rows: number }> | undefined): number =>
    (list ?? []).reduce((total, entry) => total + entry.rows, 0);
  const objects = reconciled.uncertain
    .map(({ objectApiName, rows: count }) => `${count} ${objectApiName}`)
    .join(', ');
  const underway = reconciled.underway ?? [];
  const untold = sum(reconciled.untold);
  const changed = sum(reconciled.ofEndedJobs) - untold;
  const rest = rows - sum(underway) - untold - changed;
  const said = [
    `${rows} row(s) may already be in ${target} (${objects}), sent by insert calls the run had ` +
      'under way when it stopped, their answer never kept.',
  ];
  for (const job of underway) {
    const head =
      `${job.rows} of them went in Bulk API job ${job.jobId} (${job.objectApiName}), which ` +
      `${target} holds ${job.state ?? 'not ended'}` +
      (job.processed !== undefined ? `, ${job.processed} row(s) processed` : '');
    said.push(
      job.state === 'Open'
        ? `${head}: the run stopped before it closed it, and closed, it would still write them.`
        : `${head}: ${target} writes it to its end whatever became of the run.`,
    );
  }
  if (untold > 0) {
    said.push(
      `${untold} of them went in a Bulk API job that wrote records the journal cannot tell ` +
        'apart, several rows under one fingerprint: none of those records is linked to a row, ' +
        'and each is kept as written by the run, for --remove to take back.',
    );
  }
  if (changed > 0) {
    said.push(
      `${changed} of them went in a Bulk API job that wrote records whose values are not what ` +
        'the run sent: none is taken for one of them, and each is kept as written by the run.',
    );
  }
  if (rest > 0) {
    said.push(
      `${rest} of them went in calls whose records ${target} holds and the resume cannot tell ` +
        'from them, or could not read.',
    );
  }
  said.push('Nothing was written.');
  for (const job of underway) {
    said.push(
      job.state === 'Open'
        ? `Run the same --resume again ${
            job.openUntil !== undefined
              ? `from ${job.openUntil}` +
                (job.graceLeftMs !== undefined
                  ? `, in about ${Math.max(1, Math.ceil(job.graceLeftMs / 60_000))} minute(s)`
                  : '')
              : 'an hour after the job was opened'
          }: it aborts job ${job.jobId} if it is open still, then writes its rows.`
        : `Run the same --resume again once job ${job.jobId} has ended: it reads what the job ` +
            'wrote, row by row.',
    );
  }
  if (untold + changed + rest > 0) {
    said.push(
      `Look at the records of those objects the run's user created in ${target} as the run ` +
        'stopped; run the same --resume with --write-uncertain to write those rows all the same ' +
        '(one already there is then there twice), or --remove the run.',
    );
  }
  return said.join(' ');
}

/**
 * When the same resume may go, refused for the rows of calls under way
 * ({@link uncertainRefusal}), as an ISO date a program reads beside its
 * words: once the hour of grace of each job still open has ended — from
 * when a resume aborts it — and each job the org is still writing has had
 * the time its rows left take (`bulkJobSeconds`), counted from when the
 * refusal was read. Nothing when waiting is not all it takes — rows the
 * journal cannot tell apart, records the resume cannot tell from the rows —
 * nor when a job still open says no end. Told it in words alone, an agent
 * relaying the refusal had to read a date out of a sentence. Exported so it
 * can be tested.
 *
 * @param now - This machine's clock, in epoch milliseconds, when the jobs were read.
 */
export function uncertainRetryAt(
  reconciled: InFlightReconciliation,
  now: number = Date.now(),
): string | undefined {
  const underway = reconciled.underway ?? [];
  if (underway.length === 0) return undefined;
  const sum = (list: ReadonlyArray<{ rows: number }> | undefined): number =>
    (list ?? []).reduce((total, entry) => total + entry.rows, 0);
  if (uncertainRows(reconciled) > sum(underway)) return undefined;
  let latest = now;
  for (const job of underway) {
    let at: number;
    if (job.state === 'Open') {
      const until = job.openUntil !== undefined ? Date.parse(job.openUntil) : Number.NaN;
      if (Number.isFinite(until)) at = until;
      else if (job.graceLeftMs !== undefined) at = now + job.graceLeftMs;
      else return undefined;
    } else {
      const left = Math.max(0, job.rows - (job.processed ?? 0));
      at = now + Math.ceil(bulkJobSeconds(left, 'save') * 1000);
    }
    latest = Math.max(latest, at);
  }
  return new Date(latest).toISOString();
}

/**
 * What `--resume` names, read and checked; exits 2 on a flag given nothing,
 * and with a flag of a run that writes nothing to take up.
 */
function resumeArg(args: readonly string[]): string | undefined {
  const at = args.indexOf('--resume');
  if (at < 0) return undefined;
  const value = args[at + 1];
  if (value === undefined || value.startsWith('--')) {
    process.stderr.write('--resume takes the journal of the run to take up, or its run id.\n');
    process.exit(2);
  }
  const without = ['--dry-run', '--rehearse', '--list-objects'].filter((flag) =>
    args.includes(flag),
  );
  if (without.length > 0) {
    process.stderr.write(
      `--resume takes a run up and writes: it does not go with ${without.join(', ')}.\n`,
    );
    process.exit(2);
  }
  return value;
}

// Where the command keeps the journals of the runs that write, given on to
// the scripts that import it from here.
export { journalDirOf };

/**
 * The journal file `--resume` names: the file it gives, or the journal of the
 * run id it gives. Exported so it can be tested.
 */
export function resumedJournalPath(value: string, journals: ForgeRunJournal): string {
  return value.endsWith('.ndjson') || /[\\/]/.test(value)
    ? resolvePath(value)
    : journals.pathOf(value);
}

/**
 * What a run of the command is fingerprinted by (`forgeRunFingerprint`): the
 * orgs, the record, and every flag and choice that changes what it reads,
 * decides or writes — not the diagnostic's pages, which change none of it.
 * Exported so it can be tested.
 *
 * Of a sample (`--fit share`), its options as they apply, the source by its
 * own id — a plan holds the ids of one org, whatever alias reaches it — and
 * the SHA-256 of the plan a run replays (`--fit-plan`), never its folder: a
 * run of every record keeps the fingerprint its journals were begun with.
 *
 * @param sample.sourceOrgId - The source's own id, read of its Organization.
 * @param sample.planSha256 - Of a run that writes a plan a dry run drew, its SHA-256.
 */
export function cliRunSetup(
  args: CliArgs,
  targetOrgId: string,
  sample: { sourceOrgId?: string; planSha256?: string } = {},
): Record<string, unknown> {
  return {
    ...(args.sample
      ? {
          sample: sampleFingerprintOf(args.sample.options, sample.planSha256),
          ...(sample.sourceOrgId ? { sourceOrgId: sample.sourceOrgId.slice(0, 15) } : {}),
        }
      : {}),
    source: args.source,
    targetOrgId: targetOrgId.slice(0, 15),
    record: args.record,
    // Only a clone of whole tables names them: a clone of one record keeps
    // the fingerprint its journals were begun with.
    ...(args.tables ? { tables: args.tables } : {}),
    // Of a clone from records, what chooses its roots and the most it takes:
    // the query's object, WHERE, ORDER BY and LIMIT, or the records named.
    // The roots themselves are held by the plan a run is given — its SHA-256
    // checked as the run takes it — and by the journal a run takes up: a
    // fingerprint that named them would refuse every run taken up of one
    // that read its query.
    ...(args.roots?.query
      ? { query: { objectApiName: args.roots.query.objectApiName, ...args.roots.query.roots } }
      : {}),
    ...(args.roots?.ids ? { records: [...args.roots.ids].sort() } : {}),
    ...(args.roots ? { maxRoots: args.roots.cap } : {}),
    depth: args.depth,
    customDepth: args.depth === 'custom' ? args.customDepth : null,
    maxNodes: args.maxNodes ?? null,
    maxRecordsPerObject: args.maxRecordsPerObject ?? null,
    anonymize: args.anonymize,
    ...(args.anonymizationMode === 'everything' ? { anonymizationMode: 'everything' } : {}),
    keepContactPoints: args.keepContactPoints,
    upsert: args.upsert,
    expandOrphans: args.expandOrphans,
    // Only when given: a run without it keeps the fingerprint its journals
    // were begun with.
    ...(args.maxOrphans !== undefined ? { maxOrphans: args.maxOrphans } : {}),
    applyAssignmentRules: args.applyAssignmentRules,
    fieldExclusions: args.fieldExclusions,
    excludedObjects: args.excludedObjects,
    ownerMappings: args.ownerMappings,
    // Only when given: a run without it keeps the fingerprint its journals
    // were begun with, and goes as they went.
    ...(args.owners !== undefined ? { owners: args.owners } : {}),
    objectSoqlFilters: args.objectSoqlFilters,
    fieldMappings: args.fieldMappings,
    decisions: args.decisions ?? null,
    anonymizationRules: args.anonymizationRules,
    anonymizeFields: args.anonymizeFields ?? null,
    files: args.files ?? null,
    // Of a clone of the whole org, the bound of what it reads whole, which
    // changes nothing it writes — past it the run is refused, not cut — and
    // which a run taken up may raise, as the panel's taking up allows.
    readCeiling: args.depth === 'all' ? null : args.readCeiling,
  };
}

/**
 * Why the run the journal at `journalPath` keeps cannot be taken up by this
 * one, or nothing when it can: no journal there, one that does not say how
 * its run was set up, a run that ended, another target, another setup.
 * Exported so it can be tested.
 *
 * A run of a sample of the whole org names its plan in its journal: taken up,
 * it writes that plan's records after where it stopped, and none other. So a
 * line that asks a sample of a run that copied every record, or none of a run
 * that copied a sample, is refused (`SAMPLE_PLAN_MISMATCH`), and so is a plan
 * no longer on this machine, or no longer as it was written
 * (`SAMPLE_PLAN_GONE`): the records it was to write cannot be taken up. A
 * run that wrote the plan of a dry run was set up with that plan's SHA-256,
 * which its setup is then taken with (`sample.setupWith`).
 */
export async function resumeRefusal(
  journals: ForgeRunJournal,
  journalPath: string,
  run: {
    target: string;
    targetOrgId: string;
    graph: ForgeGraph;
    setup: unknown;
    sample?: { asked: boolean; setupWith: (planSha256: string) => unknown };
    /** The config the run goes with, which names what differs from the one taken up. */
    config?: ForgeConfig;
    /** The record the line clones, of a clone of one record. */
    record?: string;
  },
): Promise<{ code: string; message: string } | undefined> {
  const head = await journals.headAt(journalPath);
  if (!head) {
    return {
      code: 'RESUME_UNAVAILABLE',
      message:
        `--resume ${journalPath}: there is no journal of a run there. Every run that writes ` +
        'says its journal as it starts (journal: …), under SANDFORGE_JOURNAL_DIR when it is ' +
        'set: give that file, or its run id. Nothing was written.',
    };
  }
  // Begun before its journal kept its setup, the run cannot be taken up:
  // what it wrote can still be taken back, and the clone run again whole.
  if (!head.resume) {
    return {
      code: 'RESUME_UNAVAILABLE',
      message:
        `--resume ${journalPath}: the journal does not say how its run was set up, and the run ` +
        `cannot be taken up: --remove ${typedWord(journalPath)} takes back what it wrote, then run the ` +
        'clone again. Nothing was written.',
    };
  }
  const end = await journals.lastEndAt(journalPath);
  if (end?.status === 'success') {
    return {
      code: 'RESUME_UNAVAILABLE',
      message: `--resume ${journalPath}: the run ended, and there is nothing of it to take up.`,
    };
  }
  if (head.targetOrgId.slice(0, 15) !== run.targetOrgId.slice(0, 15)) {
    return {
      code: 'RESUME_TARGET_CHANGED',
      message:
        `${run.target} is not the org the run to take up wrote to (${head.targetOrgId}): it is ` +
        'taken up there only. Nothing was written.',
    };
  }
  let setup = run.setup;
  const named = samplePlanNamedAt(journals, journalPath);
  const asked = run.sample?.asked === true;
  if (named === undefined && asked) {
    return {
      code: SAMPLE_PLAN_MISMATCH,
      message:
        `--resume ${journalPath}: the run to take up copied every record of the whole org, not ` +
        'a sample: take it up without --fit share and its --fit-* flags. Nothing was written.',
    };
  }
  if (named !== undefined && !asked) {
    return {
      code: SAMPLE_PLAN_MISMATCH,
      message:
        `--resume ${journalPath}: the run to take up copied a sample of the whole org: take it ` +
        'up with --fit share and the --fit-* flags it ran with. Nothing was written.',
    };
  }
  if (named !== undefined && run.sample) {
    let plan: SamplePlan;
    try {
      plan = await SamplePlan.open(named.dir, { sha256: named.sha256 });
    } catch (err: unknown) {
      const stop = sampleGateErrorOf(err, 'resume');
      if (!stop) throw err;
      return {
        code: stop.code,
        message: stop.message.replace(
          / Nothing was written\.$/,
          ` It was in ${named.dir}. Nothing was written.`,
        ),
      };
    }
    if (plan.manifest.drawnBy === 'dryRun') setup = run.sample.setupWith(plan.sha256);
  }
  if (!sameRunSetup(head.resume.fingerprint, run.graph, setup)) {
    return {
      code: 'RESUME_CHANGED',
      message:
        `The clone is set up otherwise than the run to take up: ${resumeChangedWords(head.resume, run)}. ` +
        'Give the same record or tables, orgs, depth, choices and flags it ran with; or take ' +
        `back what it wrote with --remove ${typedWord(journalPath)}, and run the clone again as it is now. ` +
        'Nothing was written.',
    };
  }
  return undefined;
}

/** What a config's keys are given by on the line, as a refused resume names what differs. */
const SETUP_KEY_WORDS: Readonly<Record<string, string>> = {
  sourceOrgId: '--source',
  depth: '--depth',
  customDepth: '--custom-depth',
  soqlQuery: 'the first --object and its --where',
  anonymizePII: '--anonymize',
  keepContactPoints: '--keep-contact-points',
  maxRecordsPerObject: '--max',
  objectSoqlFilters: '--filter or --where',
  excludedObjects: '--exclude-object',
  fieldExclusions: '--exclude',
  fieldMappings: '--map',
  ownerMappings: '--owner-map',
  owners: '--owners',
  applyAssignmentRules: '--apply-assignment-rules',
  sample: '--fit and its --fit-* flags',
  picklistValueMappings: 'the decisions of --config or --template',
  recordTypeMappings: 'the decisions of --config or --template',
  defaultValues: 'the decisions of --config or --template',
  truncateFields: 'the decisions of --config or --template',
  skippedRows: 'the decisions of --config or --template',
  ignoredGaps: 'the decisions of --config or --template',
};

/** What a journal's config holds that names no choice of the run: its target alias, its batch size. */
const SETUP_KEYS_UNSAID = new Set(['inputMode', 'targetOrgId', 'skipEmpty', 'batchSize', 'dryRun']);

/**
 * What differs between the run a journal began and the one the line sets
 * up, as far as the journal keeps it: the record, what the config it began
 * with holds — the source, depth, filters, exclusions, mappings, decisions,
 * sample — and the objects its graph took. The rest of the setup is in the
 * fingerprint alone: what differs there is named among the flags the journal
 * does not keep. "set up otherwise" named nothing, and the user compared
 * every flag by hand. Exported so it can be tested.
 */
export function resumeChangedWords(
  head: Pick<ForgeRunResumeHead, 'recordId' | 'startedWith'>,
  run: { graph: ForgeGraph; config?: ForgeConfig; record?: string },
): string {
  const said: string[] = [];
  if (
    head.recordId !== undefined &&
    run.record !== undefined &&
    head.recordId.slice(0, 15) !== run.record.slice(0, 15)
  ) {
    said.push(`--record (${head.recordId} then, ${run.record} now)`);
  }
  const before = head.startedWith;
  if (before && run.config) {
    const then: Record<string, unknown> = { ...before.config };
    const now: Record<string, unknown> = { ...run.config };
    const keys = [...new Set([...Object.keys(then), ...Object.keys(now)])].filter(
      (key) => !SETUP_KEYS_UNSAID.has(key) && key !== 'recordId',
    );
    const flags = new Set<string>();
    for (const key of keys) {
      if (JSON.stringify(then[key] ?? null) !== JSON.stringify(now[key] ?? null)) {
        flags.add(SETUP_KEY_WORDS[key] ?? key);
      }
    }
    if (flags.size > 0) said.push(`${[...flags].join(', ')} differ`);
    const taken = (graph: Pick<ForgeGraph, 'nodes'>): Set<string> =>
      new Set(
        graph.nodes
          .filter((node) => node.included || leftOutAsEmptyTable(node))
          .map((node) => node.objectApiName),
      );
    const thenTaken = taken(before.graph);
    const nowTaken = taken(run.graph);
    const onlyThen = [...thenTaken].filter((name) => !nowTaken.has(name));
    const onlyNow = [...nowTaken].filter((name) => !thenTaken.has(name));
    if (onlyThen.length > 0) said.push(`it took ${namedSome(onlyThen)}, which this one leaves`);
    if (onlyNow.length > 0) said.push(`this one takes ${namedSome(onlyNow)}, which it left`);
  }
  if (said.length > 0) return said.join('; ');
  return (
    'what differs is among what its journal does not keep: --upsert, --expand-orphans, ' +
    '--max-orphans, --max-nodes, --max-records-per-object, --files, --keep-contact-points, ' +
    '--exclude, --exclude-object, --owner-map, --map and the choices of --config or --template'
  );
}

/**
 * The plan of a sample the journal at `journalPath` names (`ForgeRunStore.samplePlan`),
 * read and let go; nothing for a run that copied every record.
 */
function samplePlanNamedAt(
  journals: ForgeRunJournal,
  journalPath: string,
): { dir: string; sha256: string } | undefined {
  const store = journals.openAt(journalPath);
  try {
    return store.samplePlan;
  } finally {
    store.close();
  }
}

/**
 * Where `--audit` keeps the audit trail, read and checked; exits 2 on a flag
 * given no file, and on a file there that is not a store the command can add
 * to — refused before any org is contacted, where it would otherwise lose the
 * run's entry once the run had written.
 */
function auditArg(args: readonly string[]): string | undefined {
  const at = args.indexOf('--audit');
  if (at < 0) return undefined;
  const path = args[at + 1];
  if (path === undefined || path.startsWith('--')) {
    process.stderr.write('--audit takes the file the audit trail is kept in.\n');
    process.exit(2);
  }
  try {
    fileConfigStore(path);
  } catch (err: unknown) {
    process.stderr.write(
      `--audit ${path} is not an audit trail the command can add to (${extractErrorMessage(err)}): ` +
        'give another file, or move it.\n',
    );
    process.exit(2);
  }
  return path;
}

/** An org an entry of `--audit` names: the alias it was reached by, and the user the command ran as. */
export type AuditedOrg = { alias: string; username: string };

/**
 * What `--audit` records with: the panel's own store, kept in the file, and
 * the orgs the command reached by their own ids, the way the Frozen command
 * registers them. Exported so it can be tested.
 */
export function auditDepsOf(path: string, orgs: ReadonlyMap<string, AuditedOrg>): AuditDeps {
  return {
    configStore: fileConfigStore(path),
    orgManager: { getOrg: (id) => orgs.get(id) },
    log: (message) => process.stderr.write(`${message}\n`),
  };
}

/**
 * Add one run's entry to this machine's audit trail (`auditTrail.ts`), as the
 * panel adds its own (`recordWriteRun`), and to the one `--audit` keeps, a
 * copy. A file that can no longer be written is said, and the run's own
 * outcome stands. With the flag or without, what the run created and deleted
 * is noted for the next storage gate of its org (`noteRunWritten`), as the
 * panel notes it.
 */
function recordCliRun(
  path: string | undefined,
  orgs: ReadonlyMap<string, AuditedOrg>,
  run: WriteRun,
): void {
  if (!path) {
    noteRunWritten(run);
    auditCliRun(run, orgs);
    return;
  }
  try {
    recordWriteRun(auditDepsOf(path, orgs), run);
  } catch (err: unknown) {
    process.stderr.write(
      `The run's entry could not be added to the audit trail in ${path} (${extractErrorMessage(err)}).\n`,
    );
  }
}

/**
 * Where `--summary` writes the run's summary, read and checked; exits 2 on a
 * flag given no file, one that goes with a run that creates nothing to take
 * back, and a file already there: it may be the summary of an earlier run,
 * the only way --remove takes that one back.
 */
function summaryArg(args: readonly string[]): string | undefined {
  const at = args.indexOf('--summary');
  if (at < 0) return undefined;
  const path = args[at + 1];
  if (path === undefined || path.startsWith('--')) {
    process.stderr.write('--summary takes the file to write the summary to.\n');
    process.exit(2);
  }
  const without = ['--list-objects', '--rehearse'].filter((flag) => args.includes(flag));
  if (without.length > 0) {
    process.stderr.write(`--summary does not go with ${without.join(', ')}.\n`);
    process.exit(2);
  }
  if (existsSync(path)) {
    process.stderr.write(
      `--summary ${path} exists, and is not overwritten: it may be the summary of an earlier ` +
        'run, which --remove takes that run back from. Give another file, or move it.\n',
    );
    process.exit(2);
  }
  return path;
}

/**
 * Where `--remap-csv` writes the table of the ids the run gave, read and
 * checked; exits 2 on a flag given no file, a file outside the working
 * directory or without the `.csv` extension, and one already there. Checked
 * once every record was written, the three refused the run after it had
 * written, and its summary was never printed. The containment and the
 * extension keep a misuse from clobbering a file that matters (an
 * authorized_keys, a profile script, a scheduled task's XML).
 *
 * @returns The file, resolved against the working directory.
 */
function remapCsvArg(args: readonly string[]): string | undefined {
  const at = args.indexOf('--remap-csv');
  if (at < 0) return undefined;
  const given = args[at + 1];
  if (given === undefined || given.startsWith('--')) {
    process.stderr.write('--remap-csv takes the .csv file to write the id table to.\n');
    process.exit(2);
  }
  const resolved = resolvePath(process.cwd(), given);
  const cwdResolved = resolvePath(process.cwd());
  const inside = resolved === cwdResolved || resolved.startsWith(cwdResolved + sep);
  if (!inside) {
    process.stderr.write(
      `--remap-csv must stay inside cwd: "${given}" resolves outside ${cwdResolved}\n`,
    );
    process.exit(2);
  }
  if (!resolved.toLowerCase().endsWith('.csv')) {
    process.stderr.write(`--remap-csv must use a .csv extension: "${given}"\n`);
    process.exit(2);
  }
  if (existsSync(resolved)) {
    process.stderr.write(
      `--remap-csv refuses to overwrite existing file: "${resolved}". Give another file, or ` +
        'move it.\n',
    );
    process.exit(2);
  }
  return resolved;
}

/**
 * The file flags read and checked; exits 2 on a combination that cannot run.
 *
 * `--anonymize` covers the records and never the files, whose content cannot
 * be anonymized: with it, `--files` copies nothing unless `--files-as-is`
 * says the files may go as they are. The other two flags only mean something
 * with `--files`, and are refused without it rather than ignored.
 */
function fileCopyArgs(args: readonly string[], anonymize: boolean): CliArgs['files'] {
  const wanted = args.includes('--files');
  const acceptedAsIs = args.includes('--files-as-is');
  const sizeAt = args.indexOf('--max-file-size');
  const sizeRaw = sizeAt >= 0 ? args[sizeAt + 1] : undefined;
  if (!wanted) {
    if (acceptedAsIs || sizeAt >= 0) {
      process.stderr.write('--files-as-is and --max-file-size go with --files.\n');
      process.exit(2);
    }
    return undefined;
  }
  const maxFileSizeMB = sizeAt >= 0 ? Number(sizeRaw) : FILE_COPY_DEFAULT_MAX_MB;
  if (
    !Number.isInteger(maxFileSizeMB) ||
    maxFileSizeMB < 1 ||
    maxFileSizeMB > FILE_COPY_CEILING_MB
  ) {
    process.stderr.write(
      `--max-file-size takes a whole number of MB from 1 to ${FILE_COPY_CEILING_MB}, ` +
        'the most one call to Salesforce carries.\n',
    );
    process.exit(2);
  }
  const refusal = fileCopyRefusal(anonymize, acceptedAsIs);
  if (refusal) {
    process.stderr.write(
      '--anonymize anonymizes the records, and the content of a file cannot be anonymized: ' +
        'add --files-as-is to accept that files are copied as they are, or leave out --files.\n',
    );
    process.exit(2);
  }
  return { maxFileSizeMB, acceptedAsIs };
}

/**
 * The fields of a raw describe as the executor reads them (`deps.describeFields`),
 * as the extension's own describe gives them (`forgeComposition`). Exported so
 * the field reading can be tested.
 */
export function fieldInfosOf(meta: DescribeSObjectResult): FieldInfo[] {
  const controllers = controllersOf(meta.fields);
  return meta.fields.map<FieldInfo>((f) => ({
    name: f.name,
    type: f.type,
    queryable: true,
    createable: f.createable ?? false,
    isReference: f.type === 'reference',
    referenceTo: (f.referenceTo ?? []).filter((r): r is string => typeof r === 'string'),
    nillable: f.nillable ?? true,
    picklistValues: (f.picklistValues ?? [])
      .filter((p) => p?.active !== false && typeof p?.value === 'string')
      .map((p) => p.value as string),
    restrictedPicklist: f.restrictedPicklist === true,
    ...(f.controllerName ? { controllerName: f.controllerName } : {}),
    defaultedOnCreate: f.defaultedOnCreate === true,
    // What --upsert matches by. Left out, no field was a key, and every
    // --upsert run inserted, as the extension's describe never did.
    externalId: f.externalId === true,
    updateable: f.updateable !== false,
    // What an email address or a phone number is neutralized within.
    ...(f.length > 0 ? { length: f.length } : {}),
    // What a dry run checks each row against, as the extension does.
    ...fieldBoundsOf(f, controllers),
    // Whether the org groups, orders and aggregates by the field: what the
    // reads of a sample ask before a GROUP BY or an ORDER BY. Left out, a
    // sample's count of feed items by their parent was sent, and refused.
    ...(typeof f.groupable === 'boolean' ? { groupable: f.groupable } : {}),
    ...(typeof f.sortable === 'boolean' ? { sortable: f.sortable } : {}),
    ...(typeof f.aggregatable === 'boolean' ? { aggregatable: f.aggregatable } : {}),
  }));
}

/** Shape a raw describe for the discovery service; exported so the field reading can be tested. */
export function adaptDescribe(raw: DescribeSObjectResult): ObjectDescribe {
  return {
    name: raw.name,
    fields: raw.fields.map((f) => ({
      name: f.name,
      type: String(f.type),
      referenceTo: (f.referenceTo ?? []).filter((r): r is string => typeof r === 'string'),
      relationshipName: f.relationshipName ?? null,
      // Reads cascadeDelete as the extension's own describe adapter does. The
      // flag is not decoration: discovery keeps a master-detail edge over a
      // lookup for the same object pair, and the plan breaks a cycle by
      // nulling a lookup only when the cycle has one.
      isMasterDetail: f.cascadeDelete === true,
      // Not decoration either: discovery admits a parent behind a lookup the
      // platform refuses to leave null even when the node cap is spent.
      // Dropped here, that rule could never fire for a CLI run.
      nillable: f.nillable !== false,
      // Nor these: a lookup neither an insert nor an update can set — a
      // person account's contact — orders nothing, and the clone's write
      // order would wait on it again.
      createable: f.createable !== false,
      updateable: f.updateable !== false,
    })),
    childRelationships: raw.childRelationships.map((c) => ({
      childSObject: c.childSObject,
      field: c.field,
      relationshipName: c.relationshipName ?? '',
      isCascadeDelete: Boolean(c.cascadeDelete),
    })),
  };
}

/**
 * Match the active record types of both orgs; exported so the match can be
 * tested.
 *
 * @param warn - Told each source record type left unmatched because the
 *   target holds its DeveloperName under another namespace only.
 */
export async function loadRecordTypes(
  sourceConn: Connection,
  targetConn: Connection,
  warn?: (line: string) => void,
): Promise<RecordTypeMapping[]> {
  // SobjectType is read so the match stays within one object: Account and
  // Opportunity can each have a "Business" record type. NamespacePrefix so
  // that a package's record type matches the same package's only: one can
  // carry the DeveloperName of the org's own.
  const soql =
    'SELECT Id, Name, DeveloperName, NamespacePrefix, SobjectType FROM RecordType WHERE IsActive = true';
  type RecordTypeRow = {
    Id: string;
    Name: string;
    DeveloperName: string;
    NamespacePrefix?: string | null;
    SobjectType: string;
  };
  // Every page, as the extension reads them: a query answers with 2 000
  // records at most and a cursor to the rest, and a record type past the
  // first page went unmatched. Each page is a request of the connection,
  // which the run's calls count.
  const readAll = async (conn: Connection): Promise<RecordTypeRow[]> =>
    (
      await queryAllPages<RecordTypeRow>(
        {
          query: async (q) => conn.query<RecordTypeRow>(q),
          queryMore: async (url) => conn.queryMore<RecordTypeRow>(url),
        },
        soql,
      )
    ).records;
  const [s, tgt] = await Promise.all([readAll(sourceConn), readAll(targetConn)]);
  const toInfo = (r: RecordTypeRow): RecordTypeInfo => ({
    id: r.Id,
    name: r.Name,
    developerName: r.DeveloperName,
    namespacePrefix: r.NamespacePrefix ? r.NamespacePrefix : null,
    sobjectType: r.SobjectType,
  });
  const [sourceTypes, targetTypes] = [s.map(toInfo), tgt.map(toInfo)];
  for (const mismatch of namespaceMismatches(sourceTypes, targetTypes)) {
    warn?.(namespaceMismatchWarning(mismatch));
  }
  return new RecordTypeMapper().buildMapping(sourceTypes, targetTypes);
}

/**
 * The describe of an object in an org, asked of the org once a run: discovery,
 * the run's catalog step and each object's read and write all answer from one
 * request for the same object, as the extension's describe cache has them do.
 * Asked afresh each time, a dry run of an opportunity at the default cap sent
 * 223 describes, 85 of them for an object the org had already described — the
 * catalog step describes every object of the graph once more before the first
 * row is read. A describe under way is shared; one that failed is asked
 * again. Exported so it can be tested.
 */
export function describeOnce(
  describe: (orgId: string, objectName: string) => Promise<DescribeSObjectResult>,
): (orgId: string, objectName: string) => Promise<DescribeSObjectResult> {
  const described = new Map<string, Promise<DescribeSObjectResult>>();
  return (orgId, objectName) => {
    const key = `${orgId}::${objectName}`;
    const known = described.get(key);
    if (known) return known;
    const asked = describe(orgId, objectName);
    described.set(key, asked);
    // Not kept when it fails: the next step that needs the object asks again.
    asked.catch(() => {
      if (described.get(key) === asked) described.delete(key);
    });
    return asked;
  };
}

/**
 * The key prefix and record types of an object, read from the describe the
 * connection already holds — `describe$` answers from jsforce's cache, which
 * the field describe of the same object filled — or, `fresh`, asked of the
 * org again: what a permission set the mute's lease assigned opened is in a
 * describe read after it. Exported so it can be tested.
 */
export async function describeObjectInfo(
  conn: Connection,
  objectName: string,
  fresh = false,
): Promise<TargetObjectInfo> {
  const meta = fresh ? await conn.sobject(objectName).describe() : await conn.describe$(objectName);
  return {
    keyPrefix: meta.keyPrefix ?? null,
    recordTypes: parseRecordTypeInfos(meta.recordTypeInfos),
  };
}

/**
 * Whether a run failed outright: records failed, the read of an object did, or
 * an object was skipped whole, and none was created, updated or linked, nor —
 * for a dry run — would have been inserted. A failed read counts no record —
 * the clone never learned how many of its rows it held — so a run whose every
 * read failed has none failed. A run that linked what it could not create, or
 * wrote over what its external ids matched, has done part of its job; so has
 * one whose second pass left lookups empty. Read from the status the run's
 * audit entry records, so the exit code and the history say the same thing.
 * Exported so it can be tested.
 */
export function failedOutright(summary: ExecutionSummary): boolean {
  return finishedRunStatus(summary) === 'failure';
}

/** Why records went without a record type, as a line says it of them. */
const WITHOUT_RECORD_TYPE: Readonly<Record<WithoutRecordTypeWhy, string>> = {
  masterInSource: 'on Master in the source',
  notRead: 'whose record type the run does not write',
  decidedDefault: 'sent to the default by your decision',
  dropped: 'whose record type the target lacks or keeps from the user',
};

/** A record type as a line names it: its API name, and its label when that says something else. */
function recordTypeNamed({
  developerName,
  label,
}: {
  developerName: string;
  label: string;
}): string {
  return label !== '' && label !== developerName ? `${developerName} (${label})` : developerName;
}

/**
 * What the line of an object says the target gives its records created
 * without a record type, as its describe tells it: the type, and why the
 * platform gives it that one.
 */
function predictedWords(entry: RecordTypeGiven, verb: string): string {
  const { predicted } = entry;
  if (!predicted) {
    return `${verb} on Master, which the target gives a record sent without one for the user the run writes as`;
  }
  const named = recordTypeNamed(predicted);
  return predicted.basis === 'userDefault'
    ? `${verb} as ${named}, the default record type of the user the run writes as`
    : `${verb} as ${named}, the only other ${entry.objectApiName} record type open to the ` +
        'user the run writes as, whose describe names Master the default';
}

/**
 * What an object's line says of what its records were read back holding,
 * against what the describe said: one type, the one said, in a few words;
 * another, or several, each with its count, and the target's automation
 * named as what set them.
 */
function readBackWords(
  entry: RecordTypeGiven,
  readBack: NonNullable<RecordTypeGiven['readBack']>,
): string {
  const on = readBack.read < entry.rows ? `${readBack.read} of ${entry.rows}` : `${readBack.read}`;
  const said = entry.predicted?.developerName ?? 'Master';
  const [only, ...others] = readBack.types;
  if (only && others.length === 0 && only.developerName === said) {
    return `went in as ${recordTypeNamed(only)}, read back on ${on}`;
  }
  if (!only) return `none of them found as they were read back (asked of ${on})`;
  const held = readBack.types.map((type) => `${type.rows} ${recordTypeNamed(type)}`).join(', ');
  return (
    `read back on ${on}: ${held}; the describe said ${said}: an automation of the target sets ` +
    'the record type'
  );
}

/**
 * What a run says of the records it created without a record type into a
 * target whose object has one besides Master, one line an object: how many,
 * why each went without one, and the type the target gives them — of a dry
 * run, what the describe of the user the run writes as says; of a real run,
 * what the first of them were read back holding, the describe's word said
 * beside it only where the target holds another. Exported so it can be
 * tested.
 */
export function recordTypeGivenLines(
  entries: readonly RecordTypeGiven[],
  dryRun: boolean,
): string[] {
  if (entries.length === 0) return [];
  const lines = [
    `record types the target ${dryRun ? 'would give' : 'gave'} the records created without one ` +
      `(${entries.length} object(s)):`,
  ];
  for (const entry of entries) {
    const whys = (Object.keys(WITHOUT_RECORD_TYPE) as WithoutRecordTypeWhy[]).filter(
      (why) => (entry.why[why] ?? 0) > 0,
    );
    const why =
      whys.length === 1
        ? ` ${WITHOUT_RECORD_TYPE[whys[0]!]}`
        : whys.length > 1
          ? ` (${whys.map((w) => `${entry.why[w]} ${WITHOUT_RECORD_TYPE[w]}`).join(', ')})`
          : '';
    const { readBack } = entry;
    const outcome = dryRun
      ? predictedWords(entry, 'would go in')
      : !readBack
        ? predictedWords(entry, 'went in, its describe says,')
        : readBack.unread !== undefined
          ? `${predictedWords(entry, 'went in, its describe says,')}; the record types they ` +
            `hold could not be read back: ${readBack.unread}`
          : readBackWords(entry, readBack);
    lines.push(`  ${entry.objectApiName}  ${entry.rows} record(s)${why}: ${outcome}`);
  }
  return lines;
}

/**
 * What `--files` did, or — on a dry run — would do: per object the files and
 * their size, the links to the other cloned records, every file left out
 * with why, and on a dry run a lookup of the files that failed. Exported so
 * it can be tested.
 */
export function fileLines(files: ForgeFilesReport, dryRun: boolean): string[] {
  const cap = formatFileSize(files.maxFileBytes);
  const lines = [`files (up to ${cap} each):`];
  // A lookup that failed hides an unknown number of files: what the others
  // found is not all there is, and none found is not none to copy.
  if (files.lookupFailure) {
    lines.push(`  ${files.lookupFailure}`, '  A real run stops here, before writing anything.');
  }
  for (const entry of files.objects) {
    const size = formatFileSize(entry.plannedBytes);
    lines.push(
      dryRun
        ? `  ${entry.objectApiName}  ${entry.planned} would be copied (${size}, dry run, nothing written)`
        : `  ${entry.objectApiName}  ${entry.copied} of ${entry.planned} copied (${size})` +
            (entry.failed > 0 ? `, ${entry.failed} failed` : ''),
    );
  }
  if (files.objects.length === 0 && !files.lookupFailure) lines.push('  none to copy');
  if (dryRun && files.wouldCopy && files.wouldCopy.length > 0) {
    lines.push(`  would copy (${files.wouldCopy.length}):`);
    for (const file of files.wouldCopy) {
      lines.push(`    ${file.objectApiName}  ${file.name}  ${formatFileSize(file.bytes)}`);
    }
  }
  if (files.links > 0) lines.push(`  links to other cloned records: ${files.links}`);
  if (files.remainingStorageBytes !== undefined) {
    lines.push(`  target file storage left: ${formatFileSize(files.remainingStorageBytes)}`);
  }
  if (files.leftOut.length > 0) {
    lines.push(`  left out (${files.leftOut.length}):`);
    for (const file of files.leftOut) {
      const why =
        file.reason === 'too-large'
          ? `larger than ${cap}`
          : file.reason === 'external'
            ? 'kept outside Salesforce'
            : 'its records were not created by this run';
      lines.push(`    ${file.objectApiName}  ${file.name}  ${formatFileSize(file.bytes)} — ${why}`);
    }
  }
  return lines;
}

/**
 * The objects a read was cut at the read ceiling (`--max-records-per-object`)
 * with rows left in the source, and the ceiling, as `cappedObjects` names the
 * objects a read stopped at `--max`; undefined when no read was cut.
 */
function truncatedObjectsOf(
  summary: Pick<ExecutionSummary, 'truncatedObjects'>,
  readCeiling: number | undefined,
): { perObject?: number; objects: string[] } | undefined {
  const objects = summary.truncatedObjects ?? [];
  if (objects.length === 0) return undefined;
  return {
    ...(readCeiling !== undefined ? { perObject: readCeiling } : {}),
    objects: [...objects],
  };
}

/**
 * The line of the records a run linked to rather than created: those the
 * target held before the run, and apart from them those the platform wrote
 * itself with a record the run created, in the words each object's line uses,
 * and those linked to a record the run created itself, which the target
 * refused as copies of it. All said "already in the target", the owner's
 * member and split of the run's opportunity read as records the target held
 * before the run, and so did ten accounts linked to the accounts the run had
 * just written, a value the target keeps unique repeated in the source. A dry
 * run's, which created nothing and was refused nothing, in the conditional.
 */
function linkedLine(
  summary: Pick<ExecutionSummary, 'linkedCount' | 'writtenByThePlatform' | 'linkedToCreatedCount'>,
  dryRun = false,
): string {
  const byWords = new Map<string, number>();
  for (const { objectApiName, rows } of summary.writtenByThePlatform ?? []) {
    const words = writtenWithWords(objectApiName);
    byWords.set(words, (byWords.get(words) ?? 0) + rows);
  }
  const byThePlatform = [...byWords.values()].reduce((sum, rows) => sum + rows, 0);
  const own = summary.linkedToCreatedCount ?? 0;
  if (byThePlatform === 0 && own === 0) {
    return `linked:  ${summary.linkedCount} (already in the target, not created)`;
  }
  const held = summary.linkedCount - byThePlatform - own;
  const parts = [
    ...(held > 0 ? [`${held} already in the target, not created`] : []),
    ...(own > 0
      ? [
          dryRun
            ? `${own} to records the run would create: the target would refuse them as copies of those`
            : `${own} to records the run created, the target refusing them as copies of those`,
        ]
      : []),
    ...[...byWords].map(([words, rows]) => `${rows} written by the platform with ${words}`),
  ];
  return `linked:  ${summary.linkedCount} (${parts.join('; ')})`;
}

/**
 * The code a run is refused with, before a row is read, when a field it
 * leaves out names no field or object of the source: exit 2, as a line to
 * give otherwise.
 */
export const FIELD_EXCLUSION_UNMATCHED = 'FIELD_EXCLUSION_UNMATCHED';

/**
 * One field left out that names nothing of the source, as a line says it:
 * the exclusion as given, what the source lacks, and the field nearest it.
 */
export function fieldExclusionUnmatchedWords(entry: ForgeFieldExclusionUnmatched): string {
  const given = `${envWords('--exclude', 'the exclusion')} ${entry.objectApiName}.${entry.field}`;
  if (entry.missing === 'object') {
    return `${given}: the source has no object ${entry.objectApiName}`;
  }
  return (
    `${given}: ${entry.objectApiName} has no field ${entry.field}` +
    (entry.nearest !== undefined ? ` (${entry.nearest}?)` : '')
  );
}

/**
 * What a summary says of the fields left out that name nothing of the
 * source: they left nothing out. Exported so it can be tested.
 */
export function fieldExclusionsUnmatchedLines(
  unmatched: readonly ForgeFieldExclusionUnmatched[],
): string[] {
  return [
    `left nothing out, naming no field of the source (${unmatched.length}):`,
    ...unmatched.map((entry) => `  ${fieldExclusionUnmatchedWords(entry)}`),
  ];
}

/**
 * Why a run is refused before a row is read for the fields it leaves out
 * that name nothing of the source: each, with the field nearest it. Exported
 * so it can be tested.
 */
export function fieldExclusionsUnmatchedRefusal(
  unmatched: readonly ForgeFieldExclusionUnmatched[],
  choicesFrom?: { flag: string; path: string },
): string {
  // A file's exclusion is the file's to change: no --exclude gave it. An
  // environment's are its template's, the file it writes for the run aside.
  const where = relayedByAnEnvironment()
    ? ' of the template the resource names'
    : choicesFrom
      ? ` of --exclude, or of the fieldExclusions of ${choicesFrom.flag} ${choicesFrom.path}`
      : '';
  return (
    `${unmatched.map(fieldExclusionUnmatchedWords).join('; ')}: ` +
    `${unmatched.length === 1 ? 'it leaves' : 'they leave'} nothing out, and the field the run ` +
    'was asked to keep back would be written with every row. Name the field as the source ' +
    `does — whatever its case — or leave the exclusion out${where}. Nothing was read or written.`
  );
}

/**
 * The fields the line leaves out (`--exclude`, or the file's
 * `fieldExclusions`) that name no field or object of the source, read before
 * a row is: as the run matches them (`matchFieldExclusions`), the object of
 * each found among the graph's whatever its case, its fields read from its
 * describe — an object the source does not have answers `NOT_FOUND`; one
 * whose describe fails otherwise is kept as given, unsaid. Nothing is asked
 * when nothing is left out. Exported so it can be tested.
 */
export async function fieldExclusionsUnmatchedOf(
  exclusions: Readonly<Record<string, readonly string[]>>,
  graph: Pick<ForgeGraph, 'nodes'>,
  fieldsOf: (objectApiName: string) => Promise<readonly string[]>,
): Promise<ForgeFieldExclusionUnmatched[]> {
  const named = Object.keys(exclusions);
  if (named.length === 0) return [];
  const objects = graph.nodes.map((node) => node.objectApiName);
  const fields = new Map<string, readonly string[] | null | undefined>();
  for (const given of named) {
    const object = objects.find((name) => name.toLowerCase() === given.toLowerCase()) ?? given;
    if (fields.has(object)) continue;
    try {
      fields.set(object, await fieldsOf(object));
    } catch (err: unknown) {
      fields.set(object, isNotFound(err) ? undefined : null);
    }
  }
  return matchFieldExclusions(exclusions, objects, (object) =>
    fields.has(object) ? fields.get(object) : null,
  ).unmatched;
}

/**
 * What a summary says when `--expand-orphans` reached the most parents it
 * copies from outside the run: how many it left, of which objects, and what
 * raises the cap. Exported so it can be tested.
 */
export function orphanParentsCappedLine(capped: ForgeOrphanParentsCapped): string {
  const raise = relayedByAnEnvironment() ? '' : ' (--max-orphans raises it)';
  return (
    `parents from outside the run not copied: ${capped.notCopied} past the ${capped.cap} ` +
    `--expand-orphans copies at most${raise}, of ${capped.objects.join(', ')}; the rows that ` +
    'cannot be written without one were refused'
  );
}

/**
 * The text summary of a run. Records the target already held are named apart
 * from the created and the failed ones: linked is neither, and a duplicate
 * nobody could identify is a failure whose children lost their lookup.
 * Exported so it can be tested.
 *
 * @param dryRun - Whether the run wrote nothing, for the files it would copy.
 * @param readCeiling - The most rows one read of an object took
 *   (`--max-records-per-object`), for the objects a read was cut at.
 * @param muteAssigns - Whether a real run's mute would assign permission
 *   sets, which may open record types a dry run's describe does not show.
 */
export function summaryLines(
  summary: ExecutionSummary,
  dryRun = false,
  readCeiling?: number,
  muteAssigns = false,
): string[] {
  const lines = [
    `success: ${summary.successCount}`,
    // A dry run creates nothing: what it would have inserted, under its own name.
    ...(summary.wouldInsertCount > 0
      ? [`would be inserted: ${summary.wouldInsertCount} (dry run, nothing written)`]
      : []),
    // Only an `--upsert` run updates: a row matched by its external id is a
    // record the target held, written over and not created.
    ...(summary.updatedCount > 0
      ? [`updated: ${summary.updatedCount} (matched by their external id, not created)`]
      : []),
    linkedLine(summary, dryRun),
    // A read that failed is the object's failure, counted in no record: the
    // clone never learned how many of its rows it held.
    `failed:  ${summary.failedCount}` +
      (summary.failedReads.length > 0 ? ` (read failed: ${summary.failedReads.join(', ')})` : ''),
    `skipped: ${summary.skippedCount}`,
    `remaps:  ${summary.remapCount}`,
    // Counted as the run sent them; discovery's describes and counts before
    // it are not among them.
    ...(summary.apiCalls !== undefined
      ? [`calls:   ${summary.apiCalls} (requests the run sent to both orgs)`]
      : []),
  ];
  if (summary.existingRecords.length > 0) {
    lines.push('', `already in the target (${summary.existingRecords.length} object(s)):`);
    for (const e of summary.existingRecords) {
      const own = e.linkedToCreated ?? 0;
      const parts = [
        ...(e.linked - own > 0 || own === 0 ? [`${e.linked - own} linked`] : []),
        ...(own > 0
          ? [
              dryRun
                ? `${own} linked to records the run would create (the target would refuse them as copies of those)`
                : `${own} linked to records the run created (refused as copies of those)`,
            ]
          : []),
      ];
      if (e.unidentified > 0) {
        parts.push(`${e.unidentified} not identified — their children lost the link`);
      }
      lines.push(`  ${e.objectApiName}  ${parts.join(', ')}`);
    }
  }
  // A read that stopped at --max with rows left in the source: the results
  // panel says so, and the command printed nothing.
  if (summary.cappedObjects) {
    const { perObject, objects } = summary.cappedObjects;
    lines.push(
      '',
      // An environment caps it with its template's setting, not a flag.
      `stopped at ${perObject} records per object (${envWords('--max', 'maxRecordsPerObject')}), ` +
        `the source holding more, which were not cloned (${objects.length} object(s)):`,
      ...objects.map((objectApiName) => `  ${objectApiName}`),
    );
  }
  // A read cut at --max-records-per-object, the source holding more: the
  // help said such an object was said TRUNCATED, and the summary named
  // none of them, so a clone cut short read as whole.
  const truncated = truncatedObjectsOf(summary, readCeiling);
  if (truncated) {
    const ceiling = truncated.perObject !== undefined ? `${truncated.perObject} ` : '';
    // An environment's file has nothing that raises it: the flag is not named.
    const raisedBy = relayedByAnEnvironment() ? '' : ' (--max-records-per-object)';
    lines.push(
      '',
      `TRUNCATED at ${ceiling}records per object${raisedBy}, ` +
        `the source holding more, which were not cloned (${truncated.objects.length} object(s)):`,
      ...truncated.objects.map((objectApiName) => `  ${objectApiName}`),
    );
  }
  // A field --exclude names that the source does not have left nothing out:
  // typed in another case or misspelt, the field the user believed kept back
  // went in with every row.
  const unmatched = summary.fieldExclusionsUnmatched ?? [];
  if (unmatched.length > 0) {
    lines.push('', ...fieldExclusionsUnmatchedLines(unmatched));
  }
  // Past the most parents --expand-orphans copies, the rest stay out, and the
  // rows that cannot be written without one are refused: said with the cap.
  if (summary.orphanParentsCapped) {
    lines.push('', orphanParentsCappedLine(summary.orphanParentsCapped));
  }
  if (summary.files) lines.push('', ...fileLines(summary.files, dryRun));
  // Read, such a field gives its file's address, never the file: the clone
  // leaves it empty rather than write that address where the content goes.
  const leftOut = summary.fileContentFieldsLeftOut ?? [];
  if (leftOut.length > 0) {
    lines.push('', `left empty, as they hold a file's content (${leftOut.length} object(s)):`);
    for (const { objectApiName, fields } of leftOut) {
      lines.push(`  ${objectApiName}  ${fields.join(', ')}`);
    }
  }
  // Read masked by a user without View Encrypted Data, an encrypted field
  // gives its mask: the clone leaves it out rather than write the mask.
  const masked = summary.encryptedFieldsLeftOut ?? [];
  if (masked.length > 0) {
    lines.push(
      '',
      'left out, encrypted and read masked: the user the source is read as lacks View ' +
        `Encrypted Data, and the masks are not copied (${masked.length} object(s)):`,
    );
    for (const { objectApiName, fields } of masked) {
      lines.push(`  ${objectApiName}  ${fields.join(', ')}`);
    }
  }
  // A picklist value the target would refuse — for the field, or for the
  // record type the row goes in with — is replaced or left out rather than
  // sent to cost the row, and said, per object and field, with why.
  const picklists = summary.picklistValuesChanged ?? [];
  if (picklists.length > 0) {
    const objects = new Set(picklists.map((change) => change.objectApiName)).size;
    lines.push('', `picklist values not written as read (${objects} object(s)):`);
    for (const change of picklists) {
      lines.push(`  ${change.objectApiName}  ${describePicklistChange(change)}`);
    }
  }
  // A row in a currency the target does not hold active goes in another, its
  // amounts converted into it: said per object, with the currencies.
  const currencies = summary.currenciesReplaced ?? [];
  if (currencies.length > 0) {
    const objects = new Set(currencies.map((entry) => entry.objectApiName)).size;
    lines.push('', `written in another currency (${objects} object(s)):`);
    for (const entry of currencies) {
      lines.push(`  ${entry.objectApiName}  ${describeCurrencyReplaced(entry)}`);
    }
  }
  // A record on Master in the source goes without a record type, and the
  // target gives it the one it gives the user the run writes as: not always
  // the default its describe names. Said per object, with what was read back.
  const recordTypes = recordTypeGivenLines(summary.recordTypesGiven ?? [], dryRun);
  if (recordTypes.length > 0) {
    lines.push('', ...recordTypes);
    // A dry run assigns nothing, and what it says is what the user has now.
    if (dryRun && muteAssigns) {
      lines.push(
        '  the permission sets a real run assigns to mute the automation may open other record ' +
          'types to the user it writes as: it reads them again once assigned, and its summary ' +
          'says what the target gave',
      );
    }
  }
  // Refused by a validation rule on the fields it named, by a restricted
  // picklist on their value, or by the lookup filter of a lookup the target
  // lets be empty, and written again without them: in the target, each short
  // of a value the source held. Each field says which refused it; one
  // recorded before a picklist's refusal was written again is a rule's.
  const withoutFields = summary.writtenWithoutFields ?? [];
  if (withoutFields.length > 0) {
    lines.push(
      '',
      `written again without a field the target refused (${withoutFields.length} object(s)):`,
    );
    for (const { objectApiName, fields } of withoutFields) {
      for (const { field, refusedBy = 'validation-rule', reason, rows } of fields) {
        lines.push(
          `  ${objectApiName}.${field}  ${rows} record(s) — ${REFUSED_IT[refusedBy]} — ${reason}`,
        );
      }
    }
  }
  if (summary.owners) lines.push('', ...ownerLines(summary.owners, dryRun));
  if (summary.contactPoints) lines.push('', ...contactPointLines(summary.contactPoints, dryRun));
  // A call whose answer never came back may have written its rows: the target
  // may hold them, and nothing the run knows reaches them.
  const mayHaveBeenWritten = summary.mayHaveBeenWritten ?? [];
  if (mayHaveBeenWritten.length > 0) {
    lines.push(
      '',
      'may be in the target, under ids the run never learned ' +
        `(${envWords('--remove', 'destroy')} cannot reach them):`,
    );
    for (const { objectApiName, sourceIds } of mayHaveBeenWritten) {
      lines.push(`  ${objectApiName}  ${sourceIds.length} record(s)`);
    }
  }
  if (summary.decisionsApplied && summary.decisionsApplied.length > 0) {
    lines.push('', ...decisionLines(summary.decisionsApplied));
  }
  if (summary.gaps) lines.push('', ...simulationGapLines(summary.gaps));
  if (summary.errors.length > 0) {
    lines.push('', `errors (${summary.errors.length} object(s)):`);
    for (const e of summary.errors) {
      lines.push(`  [${e.stage}] ${e.objectApiName}  ${e.failedCount}/${e.attemptedCount}`);
      // Every sample the run kept, as the results panel shows them: grouped
      // by reason, a product clone's held-back products came in three groups,
      // and the command printed two.
      for (const s of e.samples) {
        lines.push(`    ${s.recordSummary}`);
        for (const m of s.messages) lines.push(`      └ ${m}`);
      }
    }
  }
  return lines;
}

/**
 * What a clone from records was asked, as its summary says it: the object
 * of its roots, whether a query chose them — and which — or the line named
 * them, the most it takes, and the plan it was given or kept. Exported so it
 * can be tested.
 */
export function rootsAskedJson(
  roots: CliRoots,
  graph: Pick<ForgeGraph, 'nodes'>,
): {
  objectApiName: string;
  from: 'query' | 'records';
  query?: string;
  ids?: string[];
  cap: number;
  plan?: string;
  readTotal?: number;
} {
  const root = graph.nodes.find((node) => node.level === 0) ?? graph.nodes[0];
  return {
    objectApiName: root?.objectApiName ?? roots.query?.objectApiName ?? '',
    from: roots.query ? 'query' : 'records',
    ...(roots.query ? { query: roots.query.soql } : { ids: [...(roots.ids ?? [])] }),
    cap: roots.cap,
    ...(roots.plan !== undefined ? { plan: roots.plan } : {}),
    ...(roots.readTotal !== undefined ? { readTotal: roots.readTotal } : {}),
  };
}

/** The roots a line names by id, past which it says how many more. */
const ROOTS_NAMED = 10;

/** Up to {@link ROOTS_NAMED} ids, and how many more. */
function someIds(ids: readonly string[]): string {
  const more = ids.length - ROOTS_NAMED;
  return `${ids.slice(0, ROOTS_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** `n thing`, or `n things`. */
function counted(n: number, thing: string): string {
  return `${n.toLocaleString('en-US')} ${thing}${n === 1 ? '' : 's'}`;
}

/**
 * What a clone from records says of its roots once it ran, or ran dry:
 * where they came from — the query, with its order and limit, the records
 * named, or the plan of a dry run, with its SHA-256 and when it was read —,
 * the most it takes, those gone from the source since they were chosen, a
 * plan too old that the query was read again in place of; what its read
 * came to, in records, objects and requests of the source; per object, its
 * rows by how they came in, and the objects they were read under; and its
 * roots written, linked and refused. Nothing for any other run. Exported so
 * it can be tested.
 *
 * @param plan - The plan file the run was given, or the dry run kept.
 */
export function rootsLines(
  summary: Pick<ExecutionSummary, 'roots' | 'reads' | 'readByObject'>,
  at: { source: string; target: string; dryRun: boolean; plan?: string; resumed?: boolean },
): string[] {
  const roots = summary.roots;
  if (!roots) return [];
  const object = roots.objectApiName;
  const order = roots.query
    ? `ORDER BY ${roots.query.orderBy ?? 'Id'}${roots.query.limit !== undefined ? `, LIMIT ${roots.query.limit}` : ''}; `
    : '';
  const taken = at.resumed
    ? 'the journal of the run taken up'
    : `the dry run's plan${at.plan !== undefined ? ` ${at.plan}` : ''}`;
  const lines = [
    roots.from === 'plan'
      ? `roots: ${counted(roots.read, `${object} record`)} taken from ${taken} ` +
        `(sha256 ${roots.sha256.slice(0, 12)}…, read ${roots.readAt}; at most ${roots.cap})`
      : roots.from === 'query'
        ? `roots: ${counted(roots.read, `${object} record`)} the query returns (${order}at most ${roots.cap})`
        : `roots: ${counted(roots.read, `${object} record`)} named (at most ${roots.cap})`,
  ];
  if (roots.from !== 'plan' && at.dryRun && at.plan !== undefined) {
    lines.push(
      `roots: kept in ${at.plan} (sha256 ${roots.sha256.slice(0, 12)}…): the run given ` +
        '--roots-plan with it writes these records, and none the query chooses after',
    );
  }
  if (roots.readAgain) {
    lines.push(
      `roots: the dry run's plan of ${roots.readAgain.readAt} (${counted(roots.readAgain.roots, 'record')}) ` +
        'was a day old or more: the query was read again in its place',
    );
  }
  if (roots.gone.length > 0) {
    lines.push(
      `roots gone from ${at.source} since they were chosen: ${roots.gone.length} ` +
        `(${someIds(roots.gone)}), none written`,
    );
  }
  const read = summary.readByObject.filter((entry) => entry.read > 0);
  const total = read.reduce((sum, entry) => sum + entry.read, 0);
  lines.push(
    `read: ${counted(total, 'record')} of ${counted(read.length, 'object')}` +
      (summary.reads ? `, ${counted(summary.reads.source, 'request')} of ${at.source}` : ''),
  );
  for (const entry of read) lines.push(...originLine(entry));
  const linked =
    roots.linked > 0 ? `, ${roots.linked} linked to records ${at.target} already held` : '';
  const withTheirAccount =
    (roots.withTheirAccount ?? 0) > 0
      ? `, ${roots.withTheirAccount} of them with their person account`
      : '';
  lines.push(
    `${at.dryRun ? 'roots that would be written' : 'roots written'}: ${roots.written} of ` +
      `${roots.read}${withTheirAccount}${linked}`,
  );
  if (roots.failed.length > 0) {
    lines.push(`roots refused: ${roots.failed.length}`);
    for (const { id, reason } of roots.failed.slice(0, ROOTS_NAMED)) {
      lines.push(`  ${id}: ${reason}`);
    }
    if (roots.failed.length > ROOTS_NAMED) {
      lines.push(`  and ${roots.failed.length - ROOTS_NAMED} more`);
    }
  }
  return lines;
}

/**
 * The line of one object of a clone from records: its rows by how they came
 * in — the roots, those read under a record of the clone, those named by
 * one — and the objects they were read under. Nothing for an object without
 * an origin.
 */
function originLine(entry: ForgeReadRecords): string[] {
  const origin = entry.origin;
  if (!origin) return [];
  const parts = [
    ...(origin.roots > 0 ? [counted(origin.roots, 'root')] : []),
    ...(origin.under > 0 ? [`${origin.under} under the clone's records`] : []),
    ...(origin.named > 0 ? [`${origin.named} named by the clone's records`] : []),
  ];
  const under =
    entry.readUnder && entry.readUnder.length > 0
      ? ` (read under ${entry.readUnder.join(', ')})`
      : '';
  const sum =
    parts.length > 1 ? `${entry.read} = ${parts.join(' + ')}` : (parts[0] ?? `${entry.read}`);
  return [`  ${entry.objectApiName}: ${sum}${under}`];
}

/** What a gap's detail says on its line: a length, digits, the value written instead, where to map. */
function gapDetail(gap: ForgeGap): string {
  const detail = gap.detail ?? {};
  const parts: string[] = [];
  if (typeof detail['longest'] === 'number' && typeof detail['length'] === 'number') {
    parts.push(`longest ${detail['longest']} of ${detail['length']} characters`);
  }
  if (typeof detail['precision'] === 'number') {
    parts.push(`precision ${detail['precision']}, scale ${String(detail['scale'] ?? 0)}`);
  }
  if (typeof detail['replacement'] === 'string')
    parts.push(`written as "${detail['replacement']}"`);
  const converted = detail['amountsConverted'];
  if (Array.isArray(converted) && converted.length > 0) {
    parts.push(`amounts converted into it: ${converted.join(', ')}`);
  }
  if (detail['amountsAsRead'] === true)
    parts.push('amounts written as read, no rate converts them');
  if (typeof detail['colliding'] === 'number') {
    parts.push(`${detail['colliding']} value(s) already in the target`);
  }
  if (detail['linkedToTheRecordItNames'] === true) {
    parts.push('a real run links each row to the record the target holds');
  }
  const mapTo = detail['mapTo'];
  if (Array.isArray(mapTo) && mapTo.length > 0) parts.push(`may map to ${mapTo.join(', ')}`);
  if (detail['ignored'] === true) parts.push('ignored');
  return parts.length > 0 ? ` (${parts.join('; ')})` : '';
}

/**
 * What a dry run found the target would refuse or change, row by row, one
 * line a gap: its severity, the object and field, what it is about, and the
 * rows it touches. Exported so it can be tested.
 */
export function simulationGapLines(gaps: readonly ForgeGap[]): string[] {
  if (gaps.length === 0) {
    return ['gaps: none found (dry run: nothing the target would refuse or change)'];
  }
  return [
    `gaps the target holds against the rows (${gaps.length}, dry run):`,
    ...gaps.map((gap) => {
      const where = gap.field ? `${gap.objectApiName}.${gap.field}` : gap.objectApiName;
      const value = gap.value !== undefined ? ` "${gap.value}"` : '';
      const recordType = gap.recordType !== undefined ? ` (record type ${gap.recordType})` : '';
      return (
        `  [${gap.severity}] ${where}  ${gap.kind}${value}${recordType}: ` +
        `${gap.rows} record(s)${gapDetail(gap)}`
      );
    }),
  ];
}

/**
 * The run's choices, when a file brought them (`--config`, `--template`), said
 * before discovery: what it leaves out, filters and maps, the flags' included,
 * and each decision it holds, one line each — those the run then applies are
 * counted in its summary, with the rows each changed. Nothing without a file.
 * Exported so it can be tested.
 */
export function choicesLines(
  args: Pick<
    CliArgs,
    | 'choicesFrom'
    | 'decisions'
    | 'fieldExclusions'
    | 'excludedObjects'
    | 'objectSoqlFilters'
    | 'ownerMappings'
    | 'fieldMappings'
  >,
): string[] {
  if (!args.choicesFrom) return [];
  // Relayed by an environment, the file is one it wrote from a resource of
  // its own file, gone once the plan ends, and no flag goes over it: a plan
  // said "choices from --template /tmp/sandforge-env-plan-…/<name>.json".
  const lines = [
    relayedByAnEnvironment()
      ? 'choices from the resource in the file:'
      : `choices from ${args.choicesFrom.flag} ${args.choicesFrom.path}, the flags over it:`,
  ];
  const fields = Object.entries(args.fieldExclusions).flatMap(([object, names]) =>
    names.map((name) => `${object}.${name}`),
  );
  if (fields.length > 0) lines.push(`  fields left out: ${fields.join(', ')}`);
  if (args.excludedObjects.length > 0) {
    lines.push(`  objects left out: ${args.excludedObjects.join(', ')}`);
  }
  for (const [object, where] of Object.entries(args.objectSoqlFilters)) {
    lines.push(`  filter ${object}: ${where}`);
  }
  const owners = Object.keys(args.ownerMappings).length;
  if (owners > 0) lines.push(`  owners mapped: ${owners}`);
  for (const [object, renames] of Object.entries(args.fieldMappings)) {
    for (const [from, to] of Object.entries(renames)) {
      lines.push(`  renamed: ${object}.${from} → ${to}`);
    }
  }
  const decided = args.decisions;
  const scope = (recordType: string | undefined): string =>
    recordType !== undefined ? ` (record type ${recordType})` : '';
  const decisions = [
    ...(decided?.picklistValueMappings ?? []).map(
      (m) =>
        `  ${m.object}.${m.field}  ${m.to === null ? 'leave_empty' : 'map_value'} "${m.from}"` +
        `${m.to !== null ? ` → "${m.to}"` : ''}${scope(m.recordType)}`,
    ),
    ...(decided?.recordTypeMappings ?? []).map(
      (m) =>
        `  ${m.object}  map_record_type "${m.from}" → ${m.to === null ? 'the default' : `"${m.to}"`}`,
    ),
    ...(decided?.defaultValues ?? []).map(
      (d) => `  ${d.object}.${d.field}  set_default "${String(d.value)}"`,
    ),
    ...(decided?.truncateFields ?? []).map((f) => `  ${f.object}.${f.field}  truncate`),
    ...(decided?.skippedRows ?? []).map((entry) => {
      const gap = forgeGapParts(entry.gapId);
      // One the run holds back nothing for is said so, with why: listed as
      // the others are, it was applied to nothing, and nothing said it.
      const why = whySkippedRowsIgnored(entry);
      return (
        `  ${entry.object}.${gap?.field ?? '?'}  skip_rows "${gap?.value ?? ''}"${scope(gap?.recordType)}` +
        (why !== undefined ? `: ignored, ${why}` : '')
      );
    }),
    ...(decided?.ignoredGaps ?? []).map((gapId) => `  ignore ${gapId}`),
  ];
  if (decisions.length > 0) lines.push(`  decisions (${decisions.length}):`, ...decisions);
  return lines;
}

/** The user's decisions the run applied, one line each with the rows it changed. Exported so it can be tested. */
export function decisionLines(applied: readonly ForgeDecisionApplied[]): string[] {
  return [
    `decisions applied (${applied.length}):`,
    ...applied.map((decision) => {
      const where = decision.field
        ? `${decision.objectApiName}.${decision.field}`
        : decision.objectApiName;
      const from = decision.from !== undefined ? ` "${decision.from}"` : '';
      const to = decision.to !== undefined ? ` → "${decision.to}"` : '';
      const scope =
        decision.recordType !== undefined ? ` (record type ${decision.recordType})` : '';
      return `  ${where}  ${decision.kind}${from}${to}${scope}: ${decision.rows} record(s)`;
    }),
  ];
}

/**
 * Whose the records went in as (`--owners`): how many kept their owner — the
 * same user or queue, or the one `--owner-map` gives — and how many went to
 * the user the clone writes as, with why when that was not the choice; under
 * `same`, the other lookups at a user kept and left empty. Exported so it can
 * be tested.
 */
export function ownerLines(report: ForgeOwnersReport, dryRun: boolean): string[] {
  const { kept, byUsername, toRunningUser, reasons, userLookups } = report;
  const why = [
    reasons.notInTarget > 0 ? `${reasons.notInTarget} whose user the target does not hold` : '',
    reasons.inactive > 0
      ? `${reasons.inactive} whose user it holds inactive, or not as a standard user`
      : '',
    reasons.queueMissing > 0
      ? `${reasons.queueMissing} whose queue it holds none of by that name taking the object`
      : '',
  ].filter(Boolean);
  const chosen = envWords(`--owners ${report.choice}`, `owners: ${report.choice}`);
  const other =
    report.choice === 'me'
      ? `; ${envWords('--owners same', 'owners: same')} keeps the owners the target holds the same of`
      : '';
  return [
    `owners (${chosen}${other}): ${kept} kept` +
      (byUsername > 0 ? ` (${byUsername} found by username)` : '') +
      `, ${toRunningUser} to the user the clone writes as` +
      (why.length > 0 ? ` — ${why.join('; ')}` : '') +
      (dryRun ? ' (dry run, nothing written)' : ''),
    ...(userLookups && userLookups.kept + userLookups.leftEmpty > 0
      ? [
          `  other lookups at a user: ${userLookups.kept} kept for the same user, ` +
            `${userLookups.leftEmpty} left empty, the target holding no such active user`,
        ]
      : []),
  ];
}

/**
 * What became of the email addresses and phone numbers of the records: how
 * many values of which fields were neutralized — on a dry run, would be — or
 * that they went as read under `--keep-contact-points`. Exported so it can be
 * tested.
 */
export function contactPointLines(report: ForgeContactPointsReport, dryRun: boolean): string[] {
  if (!report.neutralized) {
    return [
      `contact points: written as read (${envWords('--keep-contact-points', 'keepContactPoints')}): ` +
        "the target's flows and email alerts may reach the people the records name",
    ];
  }
  const done = dryRun ? 'would be neutralized (dry run, nothing written)' : 'neutralized';
  return [
    `contact points: ${report.values} value(s) in ${report.fields.length} field(s) ${done} — ` +
      'emails under .invalid, phone numbers in a fictional range',
    ...report.fields.map(
      ({ objectApiName, field, values }) => `  ${objectApiName}.${field}  ${values}`,
    ),
    ...(report.numbersExhausted
      ? [
          `  ${report.numbersExhausted} phone number(s) left out, their field empty: the ` +
            '10 000 fictional numbers were all given to other numbers of the run',
        ]
      : []),
    ...refusedFormsLines(report).map((line) => `  ${line}`),
  ];
}

/** An external id `--upsert` may match the target's records by, written neutralized. */
export interface NeutralizedUpsertKey {
  objectApiName: string;
  field: string;
  kind: ForgeContactPointKind;
}

/**
 * The external ids `--upsert` may match the target's records by that hold an
 * email address or a phone number, which the run writes neutralized unless
 * `--keep-contact-points`: of each object the run writes, the createable
 * external ids the source describes, the fields the writer picks its key
 * among. Exported so it can be tested.
 *
 * @param objects - Per object, its fields as the source describes them.
 */
export function neutralizedUpsertKeys(
  objects: ReadonlyArray<{
    objectApiName: string;
    fields: ReadonlyArray<{
      name: string;
      type: string;
      externalId?: boolean;
      createable?: boolean;
    }>;
  }>,
): NeutralizedUpsertKey[] {
  return objects.flatMap(({ objectApiName, fields }) =>
    fields.flatMap((field) => {
      if (field.externalId !== true || field.createable === false) return [];
      const kind = contactPointOf(field.name, String(field.type).toLowerCase());
      return kind ? [{ objectApiName, field: field.name, kind }] : [];
    }),
  );
}

/**
 * What a run that upserts by a neutralized contact point is told before it
 * writes: the key it writes is not the address the target's own copy holds,
 * so that copy is not matched, and the run creates a record beside it. A copy
 * an earlier neutralized run wrote is matched: the key is written the same
 * from one run to the next. Exported so it can be tested.
 */
export function upsertKeyLines(keys: readonly NeutralizedUpsertKey[], target: string): string[] {
  if (keys.length === 0) return [];
  return [
    `upsert keys: --upsert matches the records of ${target} by these external ids, which the run ` +
      'writes neutralized (emails under .invalid, phone numbers in a fictional range): a record ' +
      `of ${target} holding the real address or number is not matched, and the run creates ` +
      'another beside it; one an earlier run wrote neutralized is. --keep-contact-points matches ' +
      'the real ones',
    ...keys.map(({ objectApiName, field, kind }) => `  ${objectApiName}.${field} (${kind})`),
  ];
}

/**
 * Of a dry run, the changes to the target's metadata that would let the rows
 * go in as they are, for whoever administers the target (`adminChangesOf`),
 * from what its metadata says and what the simulation found row by row,
 * grouped by object and record type, each with its step in Setup: shown,
 * never made. Nothing on a run that writes, nor when no change would cure a
 * gap. Exported so it can be tested.
 *
 * @param lifted - What the run's mute lifts beside what it silences
 *   (`MutePlan.alsoLifts`): a validation rule it lifts refuses no row, and is
 *   no change to ask for. Its gap line said the mute lifts it, and the list
 *   still asked the admin to turn it off, as Review's did.
 */
export function dryRunAdminChanges(
  dryRun: boolean,
  targetGaps: { gaps: readonly ForgeGap[] },
  simulated: readonly ForgeGap[] | undefined,
  lifted?: readonly MutedAutomationAlsoLifted[],
): { adminChanges?: ForgeAdminChangeGroup[] } {
  if (!dryRun) return {};
  const groups = adminChangesOf(
    mergeGaps(targetGaps.gaps, simulated ?? []).filter((gap) => !gapLiftedBy(gap, lifted)),
  );
  return groups.length > 0 ? { adminChanges: groups } : {};
}

/**
 * The `result` of the `--json` summary, a stable schema for CI.
 *
 * `remapTable` maps every source id the run gave a counterpart in the target.
 * `existingSourceIds` names the entries the target already held and
 * `updatedSourceIds` the ones `--upsert` wrote over, so the table's other
 * entries are exactly the records the run created. Exported so it can be
 * tested.
 *
 * @param readCeiling - The most rows one read of an object took
 *   (`--max-records-per-object`), for `truncatedObjects`.
 */
export function jsonResult(summary: ExecutionSummary, readCeiling?: number) {
  const truncated = truncatedObjectsOf(summary, readCeiling);
  return {
    successCount: summary.successCount,
    // Written over by `--upsert`: the target held them before the run.
    updatedCount: summary.updatedCount,
    // Neither created nor failed: the target already held these records —
    // it named them, or they were matched by name — or the platform wrote
    // them itself with a record the run created, and their children link to
    // them.
    linkedCount: summary.linkedCount,
    // Of them, those linked to a record the run created itself — the target
    // refused them as copies of it — which a removal takes with that record;
    // per object in existingRecords (`linkedToCreated`). Said "already in
    // the target", ten of a run's own accounts read as records it held before.
    ...(summary.linkedToCreatedCount ? { linkedToCreatedCount: summary.linkedToCreatedCount } : {}),
    // Of them, per object, those the platform wrote with a record the run
    // created: in the target no more than that record was before the run.
    ...(summary.writtenByThePlatform ? { writtenByThePlatform: summary.writtenByThePlatform } : {}),
    // What a dry run would have inserted: it writes nothing.
    wouldInsertCount: summary.wouldInsertCount,
    failedCount: summary.failedCount,
    skippedCount: summary.skippedCount,
    remapCount: summary.remapCount,
    existingRecords: summary.existingRecords,
    errors: summary.errors.map((e) => ({
      objectApiName: e.objectApiName,
      stage: e.stage,
      failedCount: e.failedCount,
      attemptedCount: e.attemptedCount,
      samples: e.samples,
      // What tells the rows of a report apart, as the audit trail tells them:
      // reference data unmatched by name, counted neither written nor failed,
      // and an object skipped whole, whose count may be none for want of a
      // read. Left out, a CI job read either as the rows the run held back.
      ...(e.referenceData === true ? { referenceData: true } : {}),
      ...(e.skipped === true ? { skipped: true } : {}),
    })),
    // remapTable only included in JSON output for CI consumers; the
    // text output stays terse (use --remap-csv for the file dump).
    remapTable: summary.remapTable,
    existingSourceIds: summary.existingSourceIds,
    updatedSourceIds: summary.updatedSourceIds,
    // What removing the run's records takes, as the wizard's removal reads it
    // from the run's history: per object, in the order the run wrote them,
    // the source ids of the records it created; of the records it linked,
    // those the platform wrote with one it created, which go with that one;
    // and the target's dates of the run's writes, which tell a later change.
    // The remap table alone cannot say what the run created: it maps the
    // standard price book and the reference data matched by name too.
    createdByObject: summary.createdByObject,
    ...(summary.withTheirRecordSourceIds
      ? { withTheirRecordSourceIds: summary.withTheirRecordSourceIds }
      : {}),
    ...(summary.writtenBetween ? { writtenBetween: summary.writtenBetween } : {}),
    // Per object, the rows the run read to clone: the size of the clone,
    // where discovery counted each whole table.
    readByObject: summary.readByObject,
    // The objects whose read failed: a failure of the run each, though none
    // counts in failedCount, as the clone never learned how many rows it held.
    failedReads: summary.failedReads,
    // The cap of --max and the objects whose read stopped at it with rows
    // left in the source; only when a read did.
    ...(summary.cappedObjects ? { cappedObjects: summary.cappedObjects } : {}),
    // The ceiling of --max-records-per-object and the objects whose read was
    // cut at it with rows left in the source; only when a read was.
    ...(truncated ? { truncatedObjects: truncated } : {}),
    // The fields --exclude names that the source has no such field or object
    // of, which left nothing out, each with the field nearest it; only when
    // one did. A dry run says them; a real run is refused on them first.
    ...(summary.fieldExclusionsUnmatched
      ? { fieldExclusionsUnmatched: summary.fieldExclusionsUnmatched }
      : {}),
    // The parents from outside the run --expand-orphans did not copy, past
    // the most it copies (--max-orphans), and their objects: the rows that
    // needed them were refused. Only when the run reached that cap.
    ...(summary.orphanParentsCapped ? { orphanParentsCapped: summary.orphanParentsCapped } : {}),
    // Only with --files: what became of the files. The ones copied are in
    // remapTable too, under their document or attachment id.
    ...(summary.files ? { files: summary.files } : {}),
    // Per object, the fields left empty because they hold a file's content;
    // only when there were any.
    ...(summary.fileContentFieldsLeftOut
      ? { fileContentFieldsLeftOut: summary.fileContentFieldsLeftOut }
      : {}),
    // Per object, the encrypted fields left out, read masked; only when there
    // were any.
    ...(summary.encryptedFieldsLeftOut
      ? { encryptedFieldsLeftOut: summary.encryptedFieldsLeftOut }
      : {}),
    // Per object and field, the picklist values replaced or left out, with
    // why; only when there were any.
    ...(summary.picklistValuesChanged
      ? { picklistValuesChanged: summary.picklistValuesChanged }
      : {}),
    // Per object, the rows written in another currency than they were read
    // in, and their amounts converted or not; only when there were any.
    ...(summary.currenciesReplaced ? { currenciesReplaced: summary.currenciesReplaced } : {}),
    // Per object, the records created without a record type, why, the type
    // the target's describe says it gives them, and, of a real run, what the
    // first of them were read back holding; only when there were any.
    ...(summary.recordTypesGiven ? { recordTypesGiven: summary.recordTypesGiven } : {}),
    // Per object, the rows written again without the fields a validation rule
    // or a restricted picklist refused, each field with what refused it
    // (`refusedBy`) and the refusal; only when there were any.
    ...(summary.writtenWithoutFields ? { writtenWithoutFields: summary.writtenWithoutFields } : {}),
    // Per object and field, the records whose lookup a lookup filter refused
    // and the run left empty: --verify tells them from a lookup that broke.
    ...(summary.lookupsLeftEmptyByFilter
      ? { lookupsLeftEmptyByFilter: summary.lookupsLeftEmptyByFilter }
      : {}),
    // Whether the email addresses and phone numbers were neutralized, and how
    // many values of which fields — on a dry run, would have been.
    ...(summary.contactPoints ? { contactPoints: summary.contactPoints } : {}),
    // Of a run that anonymizes, per object the fields it anonymized as it
    // wrote — on a dry run, would have —, the detector's on a parent read
    // from outside the graph among them, which anonymizedFields leaves out:
    // what --verify --values compares.
    ...(summary.anonymizedAsWritten ? { anonymizedAsWritten: summary.anonymizedAsWritten } : {}),
    // Whose the records went in as (--owners): kept, or given to the user the
    // clone writes as, by reason; only when a record it sent has an owner.
    ...(summary.owners ? { owners: summary.owners } : {}),
    // The requests the run sent to both orgs, discovery's before it aside.
    ...(summary.apiCalls !== undefined ? { apiCalls: summary.apiCalls } : {}),
    // On a dry run, what the target would refuse or change, row by row: never
    // a record's data, a picklist value or a currency code at most.
    ...(summary.gaps ? { gaps: summary.gaps } : {}),
    ...(summary.decisionsApplied ? { decisionsApplied: summary.decisionsApplied } : {}),
    // Per object, the rows of a call whose answer never came back: they may be
    // in the target under ids the run never learned, and --remove cannot
    // reach them.
    ...(summary.mayHaveBeenWritten ? { mayHaveBeenWritten: summary.mayHaveBeenWritten } : {}),
    // Past the bound, the ids are in the run's journal, which the document
    // names: --remove and --verify read them from there; per object, what
    // the run created is counted, as an environment reads it.
    ...(summary.remapInJournal ? { remapInJournal: true as const } : {}),
    ...(summary.remapInJournal
      ? {
          createdCountByObject: summary.remapByObject
            .filter(({ created }) => created > 0)
            .map(({ objectApiName, created }) => ({ objectApiName, created })),
        }
      : {}),
    // Of a sample of the whole org, per object what the run wrote of its plan.
    ...(summary.sample ? { sample: sampleResultJson(summary.sample) } : {}),
    // Of a clone from records, what it did of its roots — where they came
    // from, read, gone, written, linked, refused, their SHA-256 —, and the
    // requests reading what they reach sent the source; per object, in
    // readByObject, how its rows came in (`origin`) and what they were read
    // under (`readUnder`).
    ...(summary.roots ? { roots: summary.roots } : {}),
    ...(summary.reads ? { reads: summary.reads } : {}),
  };
}

/**
 * The line an object's end of run prints, or nothing for a step on the way.
 * The executor says what each object came to — `--dry-run`'s "would be
 * inserted" counts among them, as its reads bring them and as its simulated
 * write ends the object — and the run passed it a callback that
 * dropped every word. A skipped object is printed too, with the reason the
 * executor gives: with the objects written and failed alone, a clone that
 * left objects out named none of them. So is an object a cancel stopped while
 * it was written, whose line says what it wrote and what it never sent.
 * So is what the scan of an object added to the run as it read it — the
 * standard price book entries the custom prices depend on, the prices of a
 * currency the target lacks replaced — which the panel shows as the object's
 * status and the command line printed nowhere: a clone carried records nobody
 * had asked for, unsaid. The scan's opening, at 0, is not: the object's own
 * line follows. Exported so it can be tested.
 */
export function objectOutcomeLine(event: ForgeProgressEvent): string | undefined {
  // What a dry run's read brings is a step the simulated write ends: printed
  // as it was before the write was simulated, the line the read says it on.
  if (event.status === 'running' && event.message.startsWith('[dry-run] ')) {
    return `  ${event.message}`;
  }
  if (event.status === 'scanning') {
    return event.progress > 0 && event.message ? `  ${event.message}` : undefined;
  }
  if (
    event.status !== 'done' &&
    event.status !== 'error' &&
    event.status !== 'skipped' &&
    event.status !== 'stopped'
  ) {
    return undefined;
  }
  return event.message ? `  ${event.message}` : undefined;
}

/**
 * What prints each object's end of run: {@link objectOutcomeLine}, with the
 * objects discovery left out for an empty table said in one line — how many —
 * where the first of them comes. They are most of a graph: a clone of one
 * opportunity between two sandboxes skipped 350 objects, 315 of them for an
 * empty table, one line each, and the 35 skipped for a reason worth reading
 * were lost among them. The other skipped objects keep their line, and one
 * empty table alone keeps its name. Exported so it can be tested.
 *
 * @param graph - The graph the run executes, which says why a node is left out.
 */
export function objectOutcomePrinter(
  graph: ForgeGraph,
): (event: ForgeProgressEvent) => string | undefined {
  // The empty tables only: a node left out because its describe or its count
  // failed keeps its own line, which says the error.
  const emptyTables = new Set(
    graph.nodes.filter(leftOutAsEmptyTable).map((node) => node.objectApiName),
  );
  let folded = false;
  return (event) => {
    if (event.status === 'skipped' && emptyTables.size > 1 && emptyTables.has(event.objectName)) {
      if (folded) return undefined;
      folded = true;
      // Relayed by a command that lists no objects, the flag is not named.
      const names = relayTakes('--list-objects') ? '; --list-objects names them' : '';
      return `  Skipped ${emptyTables.size} objects (excluded: empty tables${names})`;
    }
    return objectOutcomeLine(event);
  };
}

/**
 * The line that says how far discovery reached: the objects it described —
 * those the run reads and those it leaves out, empty tables among them —
 * against its cap, the lookups it met and how many of them join two of those
 * objects, and the plan's waves and cycles.
 *
 * The objects can outnumber the cap: each parent a record reached cannot be
 * written without raises it by one, to twice the cap. Printed as "100 nodes"
 * from a run at the default cap of fifty, the count read as the cap not
 * holding, and most of the 4 530 edges beside it were lookups at objects
 * discovery never reached. Exported so it can be tested.
 *
 * @param maxNodes - The cap discovery was given.
 */
export function graphLine(
  graph: ForgeGraph,
  plan: Pick<ForgePlan, 'waves' | 'cycleResolutions'>,
  maxNodes: number,
): string {
  const objects = new Set(graph.nodes.map((n) => n.objectApiName));
  const included = graph.nodes.filter((n) => n.included).length;
  const between = graph.edges.filter(
    (e) => objects.has(e.sourceObject) && objects.has(e.targetObject),
  ).length;
  // An empty table takes no place under the cap: the objects can outnumber
  // it without its being raised.
  const empty = graph.nodes.length - graph.nodes.filter(holdsAPlace).length;
  const emptyNote = empty > 0 ? ` (${empty} empty, taking no place under it)` : '';
  const raised =
    graph.nodes.length - empty > maxNodes
      ? ' (raised for the parents their records cannot be written without)'
      : '';
  // Said, the objects add up: 78 objects, 69 empty and 6 included left three
  // unaccounted for, the tables the source would not count. Named: "3 not
  // counted" sent the reader to --list-objects to learn which.
  const { refused, unanswered } = notCountedObjectsOf(graph);
  const notCountedNote =
    refused.length > 0 ? `, ${refused.length} not counted (${namedSome(refused)})` : '';
  const unansweredNote =
    unanswered.length > 0
      ? `, ${unanswered.length} of them kept though their count got no answer ` +
        `(${namedSome(unanswered)})`
      : '';
  return (
    `graph: ${graph.nodes.length} objects at a cap of ${maxNodes}${emptyNote}${raised}, ` +
    `${included} included${unansweredNote}${notCountedNote}; ` +
    `${graph.edges.length} lookups, ${between} between these objects; ` +
    `${plan.waves.length} waves, ${plan.cycleResolutions.length} cycles` +
    (graph.truncated ? ' (TRUNCATED)' : '')
  );
}

/** Why a clone of the whole org leaves an object of the source out, as its lines say it. */
const LEFT_OUT_WORDS: Readonly<Record<ForgeLeftOutReason, string>> = {
  missingInTarget: 'missing in the target',
  notQueryable: 'not queryable',
  empty: 'empty',
  unreadable: 'unreadable',
  notWritable: 'not writable in the target',
  createOnly: 'creatable but not editable or deletable in the target',
  setup: 'setup',
  platformCreated: 'written by the platform alone',
  metadata: 'metadata',
  chatter: 'Chatter',
  history: 'history',
  sharing: 'sharing',
  changeEvent: 'change events',
  unsupportedKind: 'of a kind no clone writes',
  customSetting: 'custom settings',
  files: 'files, copied with --files',
  excludedByUser: 'left out by --exclude-object',
  notDescribed: 'not described',
};

/**
 * What discovery of the whole org found, in one line: the objects the run
 * copies, those it leaves out by reason, the lookups between them and the
 * plan's waves. No cap is said, none applying. Exported so it can be tested.
 */
export function wholeOrgGraphLine(
  graph: ForgeGraph,
  plan: Pick<ForgePlan, 'waves' | 'cycleResolutions'>,
  source: string,
): string {
  const included = graph.nodes.filter((node) => node.included).length;
  const { objects, counts } = wholeOrgLeftOutOf(graph);
  const why = counts.map(({ reason, count }) => `${count} ${LEFT_OUT_WORDS[reason]}`).join(', ');
  return (
    `graph: the whole of ${source}, ${included} object(s) to copy, ${objects.length} left out` +
    `${why ? ` (${why})` : ''}; ${graph.edges.length} lookups; ` +
    `${plan.waves.length} waves, ${plan.cycleResolutions.length} cycles`
  );
}

/** What discovery of the whole org says as each of its phases begins. */
const WHOLE_ORG_PHASE_WORDS: Partial<Record<DiscoveryPhase, (total?: number) => string>> = {
  listing: () => 'discovery: listing the objects of both orgs…',
  counting: (total) => `discovery: counting the records of ${total ?? 'each'} object(s)…`,
  describing: (total) => `discovery: describing the ${total ?? ''} object(s) that hold records…`,
};

/**
 * Discover the whole org, saying each phase as it begins — both orgs'
 * objects listed, the records of each counted, those that hold any described
 * — and ending the command, exit 1, on a graph discovery refuses: past what
 * one run writes, or an org that would not list its objects, in its words.
 * Its counts take minutes on a large org: said nothing, the command read as
 * hung.
 */
async function discoverTheWholeOrg(
  discovery: GraphDiscoveryService,
  config: ForgeConfig,
  say: (line: string) => void,
): Promise<ForgeGraph> {
  let phase: DiscoveryPhase | undefined;
  try {
    return await discovery.discover(config, {
      onProgress: (event) => {
        if (event.phase === phase) return;
        phase = event.phase;
        const words = WHOLE_ORG_PHASE_WORDS[event.phase];
        if (words) say(words(event.total));
      },
    });
  } catch (err: unknown) {
    process.stderr.write(`The whole org could not be discovered: ${extractErrorMessage(err)}\n`);
    process.exit(1);
  }
}

/** An allowance of an org, as the gate of a clone of the whole org says it: see {@link wholeOrgGateLines}. */
function allowanceLine(what: string, allowance: WholeOrgAllowance, org: string): string {
  const { estimate, remaining, max } = allowance;
  if (remaining === undefined || max === undefined) {
    return (
      `  ${what} of ${org}: about ${estimate}; what it has left today could not be read` +
      (allowance.unread ? ` (${allowance.unread})` : '')
    );
  }
  return (
    `  ${what} of ${org}: about ${estimate}, of the ${remaining} it has left of its ${max} a day` +
    (allowance.near ? ': it would leave less than a tenth of them' : '')
  );
}

/** The objects a line names by name, past which it says how many more. */
const WHOLE_ORG_NAMED = 10;

/** Some of `names`, and how many more. */
function namedSome(names: readonly string[]): string {
  const more = names.length - WHOLE_ORG_NAMED;
  return more > 0
    ? `${names.slice(0, WHOLE_ORG_NAMED).join(', ')} and ${more} more`
    : names.join(', ');
}

/**
 * What the gate of a clone of the whole org says beside its records and their
 * storage (`writePlanLines`), on its dry run as before a run's question, from
 * what its question holds (`WholeOrgConfirmation`, the panel's own): the Bulk
 * API jobs it sends, the API requests of both orgs and the Bulk API batches
 * of the target against what each has left today, how long its writes take,
 * the files and the file storage, what it leaves of the source and why, what
 * narrows it, the personal fields it copies as they are, the objects of
 * managed packages whose automation no mute reaches, and the phone numbers it
 * writes empty. Exported so it can be tested.
 *
 * The jobs are said with the objects they write, from the counts: what rows
 * carry is read only as the run writes, and two rows of a job carrying the
 * same values go by REST instead, its results unable to tell them apart. Run
 * for real, the line said one job of 2 522 records and named no object; the
 * job carried 2 520 cases, and two went by REST.
 *
 * The records it sends by REST are those its question counts beside its jobs,
 * or, when it sends no job and its question counts none, those its writes say
 * go by REST: a sample of 5 139 records over 183 objects, none big enough for
 * a job, said "0 record(s) by REST" of every record it sent so.
 *
 * @param leftOut - How many objects of the source it leaves out for each reason.
 * @param writes - Per object it writes, the jobs, the records they carry and
 *   those that go by REST (`WholeOrgBoundary.writes`); absent, the jobs are
 *   said in all.
 */
export function wholeOrgGateLines(
  question: WholeOrgConfirmation,
  leftOut: ReadonlyArray<{ reason: ForgeLeftOutReason; count: number }>,
  target: string,
  writes: ReadonlyArray<{
    objectApiName: string;
    jobs: number;
    jobRows: number;
    restRows?: number;
  }> = [],
): string[] {
  const { source, bulk } = question;
  const restRows =
    bulk?.restRows ?? writes.reduce((sum, write) => sum + Math.max(0, write.restRows ?? 0), 0);
  const byJob = writes.filter(({ jobs }) => jobs > 0);
  const jobsOf =
    byJob.length > 0
      ? ` (${namedSome(byJob.map((write) => `${write.objectApiName}: ${write.jobs} of ${write.jobRows}`))}; ` +
        'rows of a job carrying the same values go by REST instead)'
      : '';
  const lines = [
    `  writes: ${bulk?.jobs ?? 0} Bulk API job(s) of ${bulk?.jobRows ?? 0} record(s) at most` +
      `${jobsOf}, ${restRows} record(s) by REST, ${question.restObjects.length} ` +
      `object(s) by REST alone; about ` +
      `${Math.max(1, Math.round(question.durationSeconds / 60))} minute(s) one after another`,
    allowanceLine('API requests', question.targetApi, target),
    ...(bulk?.batches ? [allowanceLine('Bulk API batches', bulk.batches, target)] : []),
    allowanceLine('API requests', question.sourceApi, source),
    ...(question.discovery
      ? [
          `  of them, sent already by discovery: ${question.discovery.target} of ${target}'s ` +
            `and ${question.discovery.source} of ${source}'s`,
        ]
      : []),
  ];
  const files = question.fileStorage;
  if (files) {
    lines.push(
      `  files: ${files.files} file(s), about ${formatMB(files.estimateMB)} MB of file storage, ` +
        `of the ${files.remainingMB} MB ${target} has left of ${files.maxMB} MB` +
        (files.overCeiling > 0
          ? `; ${files.overCeiling} past the largest file copied, left out`
          : ''),
    );
  }
  const why = leftOut.map(({ reason, count }) => `${count} ${LEFT_OUT_WORDS[reason]}`).join(', ');
  lines.push(`  left out of ${source}: ${question.leftOut} object(s)${why ? `: ${why}` : ''}`);
  const { carried } = question;
  const narrowed: Array<[string, string[]]> = carried
    ? [
        ['read through a filter', carried.filters],
        ['left out by name', carried.excluded],
        ['with rows held back by a decision', carried.heldBack],
        ['copied without some of their fields', carried.fieldsLeftOut],
      ]
    : [];
  for (const [how, objects] of narrowed) {
    if (objects.length > 0) lines.push(`  ${how}: ${namedSome(objects)}`);
  }
  const personal = question.personalAsIs ?? [];
  const fields = personal.reduce((sum, { fields: names }) => sum + names.length, 0);
  lines.push(
    fields > 0
      ? `  personal data: ${fields} field(s) of ${personal.length} object(s) copied as ` +
          `${source} holds them: ` +
          namedSome(
            personal.map(
              ({ objectApiName, fields: names }) => `${objectApiName} (${names.join(', ')})`,
            ),
          )
      : '  personal data: no personal field copied as it is',
  );
  const managed = question.managedPackages ?? [];
  if (managed.length > 0) {
    lines.push(
      `  managed packages: ${managed.length} object(s) written, whose triggers and flows no ` +
        `mute reaches: ${namedSome(managed)}`,
    );
  }
  if (question.contactPointsBlanked !== undefined) {
    lines.push(
      `  phone numbers: up to ${question.contactPointsBlanked} past the fictional range go in empty`,
    );
  }
  return lines;
}

/**
 * What discovery sent each org, as the command says it once discovery is
 * through. Exported so it can be tested.
 */
export function discoveryRequestsLine(
  sent: { source: number; target: number },
  source: string,
  target: string,
): string {
  return (
    `discovery: ${sent.source} API request(s) sent to ${source} and ${sent.target} to ` +
    `${target}, before any row is read`
  );
}

/**
 * What a clone's `--json` summary says of its API requests, a dry run's and
 * a run's alike, of each org: what its gate priced the run at against what
 * the org had left (`estimate`, `verdict`, `remaining`, `max`), once priced,
 * and `sent`, every request the command sent it, through each connection to
 * it, counted as it sent them; and, of a clone of the whole org, what its
 * discovery sent each (`discovery`), counted among `sent`. The summary said
 * nothing of them, and the only way to hold the price to what a run took was
 * each org's `/limits`, which count every client of the org. Exported so it
 * can be tested.
 */
export function cloneApiRequestsJson(
  sent: { target: number; source: number },
  priced: { target?: ApiBudgetCheck; source?: ApiBudgetCheck },
  discovery?: { source: number; target: number },
): Record<string, unknown> {
  const of = (check: ApiBudgetCheck | undefined, count: number) => {
    if (!check) return { sent: count };
    const { parts, ...said } = check;
    return { ...said, ...(parts ? { parts } : {}), sent: count };
  };
  return {
    target: of(priced.target, sent.target),
    source: of(priced.source, sent.source),
    ...(discovery ? { discovery } : {}),
  };
}

/**
 * The question a terminal asks before a clone of the whole org writes, of
 * what it is about to do ({@link wholeOrgQuestionWords}): the one its dry run
 * gives as `wholeOrg.question` too, for whoever agrees to the run without a
 * terminal to read it on. Exported so it can be tested.
 */
export function wholeOrgQuestion(what: string): string {
  return `Write ${what}?`;
}

/**
 * What a clone of the whole org is about to do, in the words of its question
 * and of its refusal when no one is there to answer it: its records and
 * objects, its jobs, the requests of both orgs, the objects of managed
 * packages, the phone numbers written empty and the personal fields copied
 * as they are. Exported so it can be tested.
 */
export function wholeOrgQuestionWords(
  question: WholeOrgConfirmation,
  plan: Pick<WritePlan, 'totalRows' | 'objects'>,
  target: string,
  sample?: WholeOrgSample,
): string {
  const { source, bulk } = question;
  const objects = plan.objects.filter(({ rows }) => rows > 0).length;
  const managed = question.managedPackages ?? [];
  const personal = question.personalAsIs ?? [];
  const fields = personal.reduce((sum, { fields: names }) => sum + names.length, 0);
  // A sample says it is one, what it keeps of the source and of the target,
  // how its roots were drawn, and when and by what its plan was: a sample
  // taken for every record of the org is not what was asked.
  const said = question.sample;
  // How its roots were chosen, when they were: a sample of the roots of a
  // window or filters is not one of every root.
  const chosen = said?.roots ? rootsChosenWords(said.roots) : [];
  const inTheDraw =
    said?.roots?.window !== undefined || (said?.roots?.where ?? []).length > 0
      ? ' in the draw'
      : '';
  const ofTheSample =
    said && sample
      ? `a sample of ${source}: ${plan.totalRows} record(s) of ${objects} object(s) ` +
        `(of ${said.sourceRows} in ${source}) into ${target}, about ` +
        `${formatMB(said.storageMB)} MB` +
        (heldToBytes(sample.budget) ? ` of the ${formatMB(said.budgetMB)} MB it may take` : '') +
        (said.automationMB !== undefined
          ? `, ${formatMB(said.automationMB)} MB of it for what the target's automation creates`
          : '') +
        `; ${[drawWords(said), ...chosen].join('; ')}, ${percentOf(said.share)} % of the ` +
        `roots${inTheDraw}; drawn at ` +
        `${said.drawnAt} by ${said.drawnBy === 'dryRun' ? 'a dry run' : 'this run'}; ` +
        `${bulk?.jobs ?? 0} Bulk API job(s) among them`
      : undefined;
  const parts = [
    ofTheSample ??
      `${plan.totalRows} record(s) of ${objects} object(s) of ${source} into ${target}, ` +
        `${bulk?.jobs ?? 0} Bulk API job(s) among them`,
    `about ${question.targetApi.estimate} of ${target}'s API requests` +
      (bulk?.batches ? ` and ${bulk.batches.estimate} of its Bulk API batches` : '') +
      ` and ${question.sourceApi.estimate} of ${source}'s`,
    ...(managed.length > 0
      ? [
          `${managed.length} object(s) of managed packages, whose triggers and flows no mute ` +
            `reaches (${namedSome(managed)})`,
        ]
      : []),
    ...(question.contactPointsBlanked !== undefined
      ? [`up to ${question.contactPointsBlanked} phone number(s) written empty`]
      : []),
    fields > 0
      ? `${fields} personal field(s) of ${personal.length} object(s) copied as they are`
      : 'no personal field copied as it is',
  ];
  return parts.join('; ');
}

/**
 * A refusal of the write gate of a clone of the whole org in the command
 * line's words: the gate names the page and its setting, which the command
 * takes as its flags. Exported so it can be tested.
 */
export function wholeOrgRefusalWords(message: string, sampled = false): string {
  // The requests and batches a run takes go down with its records: a sample
  // that fits the target takes fewer, which the gate's "leave objects out"
  // and "write fewer records" never named.
  const fewer =
    ' — or leave objects out (--exclude-object), narrow them (--filter)' +
    (sampled
      ? '.'
      : ', or copy a sample of the org that fits the target (--fit share, its dry run first).');
  return message
    .replaceAll('turn the copy of files off on Review', 'leave out --files')
    .replaceAll('leave the object out on Review', 'leave it out with --exclude-object')
    .replaceAll(
      'the sandforge.forge.maxRecordsPerObject setting lets a run hold at once: raise the setting',
      '--max-records-per-object lets a run hold at once: raise it',
    )
    .replaceAll(' — or leave objects out.', fewer)
    .replaceAll(' — or write fewer records.', fewer);
}

/**
 * The flags a sample's refusals name, each with the key of a `sandforge.yaml`
 * forge resource that stands for it: its `fit` mapping, a condition by its
 * object under `fit.where`, and `maxTotal`. The first match wins: a flag with
 * its value before the flag alone.
 */
const FIT_KEYS: ReadonlyArray<readonly [RegExp, string]> = [
  [/--fit-where "([A-Za-z0-9_]+)=([^"]*)"/g, 'fit.where.$1: "$2"'],
  [/--fit-where ([A-Za-z0-9_]+)=…/g, 'fit.where.$1'],
  [/--fit-strata ([A-Za-z0-9_]+)\.<Field>/g, 'fit.strata: [$1.<Field>]'],
  [/--fit-draw (uniform|recent|oldest)\b/g, 'fit.draw: $1'],
  [/--fit-within(?![\w-])/g, 'fit.withinMB'],
  [/--fit-(window|where|strata|draw|seed)(?![\w-])/g, 'fit.$1'],
  [/--max-total(?![\w-])/g, 'maxTotal'],
];

/**
 * A refusal of a sample as an environment's reader is told it: each flag of
 * its draw named by the key of the resource's `fit` that stands for it in
 * the file (`FIT_KEYS`). Relayed by an environment's plan, an empty window
 * said "Widen the window (--fit-window)" to a reader who gave no flag: the
 * file said `fit.window`. Any other reader, as it is. Exported so it can be
 * tested.
 */
export function fitKeyWords(message: string): string {
  if (!relayedByAnEnvironment()) return message;
  return FIT_KEYS.reduce((text, [pattern, words]) => text.replace(pattern, words), message);
}

/**
 * What the gate of a clone of the whole org says of the person accounts a
 * target without any takes as business accounts
 * (`WholeOrgBoundary.personAccountsAsBusiness`), or nothing. Run for real,
 * ten went in so, their contacts on their own: the run's line said it, its
 * dry run not. Exported so it can be tested.
 */
export function personAccountsAsBusinessLine(
  measures: Pick<WholeOrgBoundary, 'personAccountsAsBusiness'>,
  source: string,
  target: string,
): string | undefined {
  const count = measures.personAccountsAsBusiness ?? 0;
  if (count <= 0) return undefined;
  return (
    `  person accounts: ${count} of ${source}'s go in as business accounts, ${target} having ` +
    'none, and their contacts as contacts of their own'
  );
}

/**
 * Why a clone of the whole org may not write past `--max-total`: the line's
 * own words, which name no `--max`, a cap no whole org takes. Exported so it
 * can be tested.
 */
export function wholeOrgMaxTotalRefusal(
  rows: number,
  max: number,
  sampled = false,
  dryRun = false,
): string {
  // Relayed by a command that holds the run to its plan's count — an
  // environment, the MCP server's clone_org —, said as that command holds
  // it, as for any clone: told "give --max-total the count its dry run
  // says", the reader of a plan had no --max-total to give.
  if (!relayTakes('--max-total') && relayHoldsToItsPlan()) {
    return maxTotalRefusal(rows, max, dryRun).replace(/^The run /, 'The clone of the whole org ');
  }
  // Any production org passes the default of 10 000: the sample that fits
  // the target and --max-total is the way most runs take, and was not named.
  return (
    `The clone of the whole org would write ${rows} records, more than the ${max} ` +
    '--max-total holds it to: give --max-total the count its dry run says, ' +
    (sampled
      ? ''
      : 'copy a sample of the org that fits the target and --max-total (--fit share, its dry ' +
        'run first), ') +
    'or leave objects out (--exclude-object) or narrow them (--filter).'
  );
}

/**
 * The roots of a clone from records as a refusal of its volume weighs them:
 * their object and how many, the query that chose them — absent of records
 * named one by one —, how many of them fit, and what each takes on average,
 * in the refusal's words.
 */
export interface FewerRoots {
  objectApiName: string;
  count: number;
  query?: ForgeRootsQuery;
  /** How many of them fit ({@link rootsThatFit}): none when one alone takes more. */
  fits: number;
  /** What each takes on average: "about 32 records", "about 0.06 MB". */
  each: string;
  /** What one alone may take more than: "the 100 --max-total holds the run to". */
  past: string;
}

/**
 * The way through a refusal of a clone from records for its volume: fewer of
 * its roots, each with what its clone copies — as many as fit, the query
 * that takes that many written out whole for --query, or that many of the
 * records named —, or, when one of them alone takes more, nothing of the
 * roots. Never a cap on each object: `--max 20`, offered on a query that
 * chose 41 accounts, kept the 41 and 20 of their 1 200 contacts, taken by an
 * order nobody chose. Exported so it can be tested.
 */
export function fewerRootsWords(roots: FewerRoots): string | undefined {
  const { objectApiName, count, query, fits, each } = roots;
  const chosen = query ? 'the query chooses' : 'named';
  if (fits < 1) return undefined;
  const taken =
    `the ${count} ${objectApiName} records ${chosen} take ${each} each, and about ${fits} ` +
    `of them fit`;
  if (!query) return `${taken}: name ${fits} of them at most`;
  const newest =
    query.orderBy === undefined ? `the newest ${fits}` : `the first ${fits} in its order`;
  return (
    `${taken}: ${ownOptionWords('--query')} "${rootsQueryWithLimit(objectApiName, query, fits)}" ` +
    `clones ${newest}, its dry run first, or narrow its WHERE`
  );
}

/** Of the roots of a clone from records, the words of one of them alone past what holds the run. */
function oneRootTakesMore(roots: FewerRoots): string {
  return (
    `one of the ${roots.count} ${roots.objectApiName} records ` +
    `${roots.query ? 'the query chooses' : 'named'} takes ${roots.each} on average, more than ` +
    `${roots.past} by itself`
  );
}

/**
 * Why a clone from records is refused past `--max-total`, and what narrows
 * it: fewer roots ({@link fewerRootsWords}), the objects it writes, or a
 * higher `--max-total`. Relayed by a command that holds the run to the count
 * of its plan, said as {@link maxTotalRefusal} says it. Exported so it can
 * be tested.
 */
export function rootsMaxTotalRefusal(
  rows: number,
  max: number,
  roots: FewerRoots,
  dryRun = false,
): string {
  if (relayHoldsToItsPlan()) return maxTotalRefusal(rows, max, dryRun);
  const fewer = fewerRootsWords(roots);
  const objects =
    `leave objects out (${ownOptionWords('--exclude-object')}) or narrow them ` +
    `(${ownOptionWords('--filter')})`;
  return (
    `The run would write ${rows} records, more than the ${max} ` +
    `${ownOptionWords('--max-total')} holds it to: ` +
    (fewer !== undefined
      ? `${fewer}; or ${objects}, or raise ${ownOptionWords('--max-total')}.`
      : `${oneRootTakesMore(roots)}: ${objects}, clone less deep (${ownOptionWords('--depth')} ` +
        `direct), or raise ${ownOptionWords('--max-total')}.`)
  );
}

/**
 * Why a clone from records may not write past the data storage the target
 * has left, and what makes it fit: fewer roots ({@link fewerRootsWords}),
 * the objects it writes, or storage freed in the target — never the records
 * per object. Nothing when they fit. Exported so it can be tested.
 */
export function rootsStorageRefusal(
  check: StorageCheck,
  target: string,
  roots: FewerRoots,
): string | undefined {
  if (check.verdict !== 'exceeds') return undefined;
  const fewer = fewerRootsWords(roots);
  const objects = `leave objects out (${ownOptionWords('--exclude-object')})`;
  return (
    `The records to write take ${storageTakesWords(check)}, and ` +
    `${target} has ${check.remainingMB} MB left of ${check.maxMB} MB` +
    `${storageCountedWords(storageCountedOf(check), target)}: ` +
    (fewer !== undefined
      ? `${fewer}; or ${objects}, or free data storage in ${target}.`
      : `${oneRootTakesMore(roots)}: ${objects}, clone less deep ` +
        `(${ownOptionWords('--depth')} direct), or free data storage in ${target}.`)
  );
}

/**
 * The roots of a clone from records weighed against `room` of what its rows
 * take, `taken` in all, each said in `unit`: what a refusal of its volume
 * names ({@link FewerRoots}), or nothing for any other run. Exported so it
 * can be tested.
 */
export function fewerRootsOf(
  boundary: Pick<ForgeWriteBoundary, 'roots'>,
  query: ForgeRootsQuery | undefined,
  weighed: { taken: number; room: number; each: (perRoot: number) => string; past: string },
): FewerRoots | undefined {
  const roots = boundary.roots;
  if (!roots || roots.count < 1) return undefined;
  const fromAQuery = roots.from !== 'records';
  return {
    objectApiName: roots.objectApiName,
    count: roots.count,
    ...(fromAQuery && query ? { query } : {}),
    fits: rootsThatFit(roots.count, weighed.taken, weighed.room),
    each: weighed.each(weighed.taken / roots.count),
    past: weighed.past,
  };
}

/**
 * Why a clone of every record of the whole org may not write past the data
 * storage the target has left, in the line's own words: a sample that fits
 * it, as the panel offers on the same refusal, or fewer records of fewer
 * objects — never the records per object, a cap no whole org takes. Nothing
 * when they fit.
 */
function wholeOrgStorageRefusal(check: StorageCheck, target: string): string | undefined {
  if (check.verdict !== 'exceeds') return undefined;
  return (
    `The records to write take ${storageTakesWords(check)}, and ` +
    `${target} has ${check.remainingMB} MB left of ${check.maxMB} MB` +
    `${storageCountedWords(storageCountedOf(check), target)}: copy a sample of the org ` +
    'that fits it (--fit share, its dry run first), leave objects out (--exclude-object) or ' +
    `narrow them (--filter), or free data storage in ${target}.`
  );
}

// ─── A sample of the whole org (--fit share) ────────────────────────────────

/** The size the documentation gives most records: what a sample's room is counted in, its storage unread. */
const DOCUMENTED_RECORD_BYTES = 2 * 1024;

/**
 * What a sample of the whole org may take, read of the target once before
 * anything is drawn (`ForgeSampleStream.budget`): the terms the panel draws
 * it against (`sampleBudgetTermsOf`) — the least of the MB asked
 * (`--fit-within`) and 80 % of what the target says it has left once half a
 * MB is off for its rounding, the target's room before the MB asked, which
 * the objects copied whole and the roots set aside are weighed against, and
 * what the target's automation that still runs creates under each record —,
 * the records asked (`--max-total`, its default too), the command line's own
 * bound, and the target's daily API requests and Bulk API batches as the
 * gate prices the records written (`sampleRequestsBoundOf`). Exported so it
 * can be tested.
 *
 * A target that would not say its storage is drawn against the MB asked, or
 * the records asked alone — given, never a default nobody asked for: with
 * neither, there is nothing to hold the sample to, and nothing is drawn.
 *
 * @param input.automation - What still runs creates under one record of
 *   each object the run writes (`automationRoomOf`).
 * @param input.allowances - The target's daily requests, read with its
 *   storage or on their own, its Bulk API batches, what the command has sent
 *   it so far and the objects its second pass writes again.
 * @throws {ForgeRunGateError} `SAMPLE_STORAGE_UNREAD`, the storage unread and
 *   neither `--fit-within` nor `--max-total` given.
 */
export function sampleBudgetOf(input: {
  storage: DataStorage | { unread: string };
  sample: CliSample;
  target: string;
  automation?: readonly Pick<RoomPerRecord, 'objectApiName' | 'bytes'>[];
  allowances?: SampleAllowances;
}): SampleBudgetTerms {
  const { storage, sample, target } = input;
  const { withinMB } = sample.options;
  const maxTotal = sample.options.maxTotal ?? DEFAULT_MAX_TOTAL;
  const unread = sampleStorageUnreadStopOf({ storage, bounds: sampleAskedOf(sample), target });
  if (unread) throw ForgeRunGateError.of(unread);
  const automation = input.automation ? { automation: input.automation } : {};
  const allowances = input.allowances ? { allowances: input.allowances } : {};
  const terms = sampleBudgetTermsOf({
    storage,
    ...(withinMB !== undefined ? { withinMB } : {}),
    ...automation,
    ...allowances,
  });
  if (terms) return { ...terms, budget: { ...terms.budget, maxTotal } };
  // The storage unread and no MB asked: held to the records asked alone, no
  // byte bound ever holds it, and its room is those records at the size most
  // records take; what the automation creates under each is kept as ever, and
  // so are the target's requests.
  const room = sampleBudgetTermsOf({
    storage: { maxMB: 0, remainingMB: 0 },
    ...automation,
    ...allowances,
  });
  return {
    budget: { bytes: Number.MAX_SAFE_INTEGER, maxTotal, limitedBy: 'maxTotal' },
    bytesLimit: 'within',
    roomBytes: maxTotal * DOCUMENTED_RECORD_BYTES,
    ...(room?.automationBytes ? { automationBytes: room.automationBytes } : {}),
    ...(room?.requests ? { requests: room.requests } : {}),
  };
}

/**
 * The MB and the records asked of a sample (`--fit-within`, `--max-total`),
 * never `--max-total`'s default: what holds a sample whose target would not
 * say its storage, when it is drawn and at its gate alike. The gate read the
 * default in the plan's budget, where it bounds the cut, and let through a
 * run whose target no longer said its storage, which the drawing refuses.
 * Exported so it can be tested.
 */
export function sampleAskedOf(
  sample: CliSample,
): Pick<WholeOrgSampleBudget, 'withinMB' | 'maxTotal'> {
  const { withinMB } = sample.options;
  return {
    ...(withinMB !== undefined ? { withinMB } : {}),
    ...(sample.maxTotalGiven ? { maxTotal: sample.options.maxTotal ?? DEFAULT_MAX_TOTAL } : {}),
  };
}

/** Whether a sample was held to bytes: what the target says it has left, or the MB asked. */
function heldToBytes(budget: WholeOrgSample['budget']): boolean {
  return budget.remainingMB !== undefined || budget.withinMB !== undefined;
}

/** A share of each object's roots as a percentage, two figures. */
function percentOf(share: number): string {
  return String(Number((share * 100).toPrecision(2)));
}

/** How a sample's roots were drawn, as its lines say it. */
function drawWords(sample: Pick<WholeOrgSample, 'seed' | 'draw'>): string {
  // The newest and the oldest are read by their creation date: an org's ids
  // follow it within a load only, not from one load to the next.
  switch (sample.draw) {
    case 'recent':
      return 'the newest by creation date';
    case 'oldest':
      return 'the oldest by creation date';
    case 'uniform':
      return `seed ${sample.seed}, spread over the org`;
  }
}

/**
 * A sample's window, as its lines say it: what dates the roots, from and to
 * when, in UTC; of the last days, those days and the instant they started
 * at when it was drawn.
 */
function windowWords(window: ForgeSampleWindow): string {
  const made = window.field === 'LastModifiedDate' ? 'last modified' : 'created';
  if (window.lastDays !== undefined) {
    return (
      `roots ${made} in the last ${window.lastDays} day(s)` +
      (window.from !== undefined ? `, from ${window.from}` : '')
    );
  }
  const from = window.from !== undefined ? ` from ${window.from}` : '';
  const to = window.to !== undefined ? ` to before ${window.to}` : '';
  return `roots ${made}${from}${to}`;
}

/**
 * How a sample chose its roots, as its lines and its question say it: the
 * window, the filter on each object's roots in the user's own words, and the
 * objects stratified, each with its field and the values it was counted to
 * hold. Nothing of a draw among every root.
 */
function rootsChosenWords(roots: {
  window?: ForgeSampleWindow;
  where?: ReadonlyArray<{ objectApiName: string; where: string }>;
  strata?: ReadonlyArray<{ objectApiName: string; field: string; values: number }>;
}): string[] {
  return [
    ...(roots.window ? [windowWords(roots.window)] : []),
    ...(roots.where ?? []).map(({ objectApiName, where }) => `${objectApiName} where ${where}`),
    ...(roots.strata ?? []).map(
      ({ objectApiName, field, values }) =>
        `${objectApiName} stratified by ${field} (${values} value(s))`,
    ),
  ];
}

/** The values each object of a sample's strata was counted to hold, the ones beyond those listed too. */
function strataCounted(
  strata: WholeOrgSampleRoots['strata'],
): Array<{ objectApiName: string; field: string; values: number }> {
  return (strata ?? []).map(({ objectApiName, field, values, more }) => ({
    objectApiName,
    field,
    values: values.length + (more ?? 0),
  }));
}

/**
 * Whether a sample's roots were held to a window or a filter: its share is
 * then of the roots in the draw, never of every root of the source. Strata
 * alone keep every root in it.
 */
function drawRestricted(roots: WholeOrgSampleRoots | undefined): boolean {
  return roots?.window !== undefined || (roots?.where ?? []).length > 0;
}

/** What held a sample, past which the next share would not fit, as its lines say it. */
function sampleLimitWords(
  sample: Pick<WholeOrgSample, 'budget' | 'heavyRoots'>,
  source: string,
  target: string,
): string {
  const { budget } = sample;
  switch (budget.limitedBy) {
    case 'heavyRoots':
      // Every other root kept: what the share leaves out is the roots set aside alone.
      return (
        `every root fits but ${sample.heavyRoots.length} heavy root(s) set aside below, each ` +
        `past a tenth of the room ${target} has: they alone keep the sample from every root`
      );
    case 'storage':
      return `limited by the data storage ${target} has left`;
    case 'within':
      return `limited by --fit-within ${budget.withinMB ?? ''}`.trimEnd();
    case 'maxTotal':
      return `limited by --max-total ${budget.maxTotal ?? DEFAULT_MAX_TOTAL}`;
    case 'targetRequests':
      return `limited by the daily API requests ${target} has left`;
    case 'bulkBatches':
      return `limited by the daily Bulk API batches ${target} has left`;
    case 'sourceRequests':
      return `limited by the daily API requests ${source} has left`;
    case 'whole':
      return 'every record of the org fits: leave out --fit share to copy the whole org';
    // Every root a window or filters leave is in the sample: it says to widen
    // those, never to copy the whole org, which the draw never weighed.
    // Strata alone keep every root in the draw, and never hold it.
    case 'draw':
      return fitKeyWords(
        'limited by the draw: every root --fit-window and --fit-where leave is in the ' +
          'sample; widen them to take more',
      );
  }
}

/**
 * What the line of a master of a sample says of the details it keeps part
 * of. Not every master totals its details (a case does not sum its
 * comments): the line says what it keeps, and that a total, where the
 * master has one, counts those written alone.
 */
function partialMasterWords(master: WholeOrgSamplePartialMaster): string {
  const details = `${master.details} records (${master.details}.${master.field})`;
  if (master.asParents !== undefined) {
    return (
      `the ${master.asParents} brought in as parents keep only the ${details} drawn on their ` +
      'own: if they total them (an amount, a roll-up summary), the total counts only those'
    );
  }
  return (
    `keeps ${master.kept ?? 0} of its ${master.sourceRows ?? 0} ${details} in the sample: ` +
    'if it totals them (an amount, a roll-up summary), the total counts only those'
  );
}

/** What a sample may take of the target, as its first line says it. */
function sampleBudgetWords(sample: WholeOrgSample, target: string): string {
  const { budget } = sample;
  const takes = `about ${formatMB(sample.storageBytes / BYTES_PER_MB)} MB`;
  if (!heldToBytes(budget)) {
    return (
      `${takes}, held to ${budget.maxTotal ?? DEFAULT_MAX_TOTAL} records (--max-total): ` +
      `${target} would not say its data storage`
    );
  }
  const may = `${takes} of the ${formatMB(budget.bytes / BYTES_PER_MB)} MB the sample may take`;
  if (budget.remainingMB === undefined) {
    return `${may} (--fit-within ${budget.withinMB}; ${target} would not say its data storage)`;
  }
  const terms = [
    `${percentOf(budget.share ?? 0)} % of the ${budget.remainingMB} MB ${target} has left` +
      (budget.maxMB !== undefined ? ` of ${budget.maxMB} MB` : ''),
    ...(budget.roundingMB !== undefined ? [`${budget.roundingMB} MB off for rounding`] : []),
    ...(budget.uncountedMB !== undefined && budget.uncountedMB > 0
      ? [
          `${formatMB(budget.uncountedMB)} MB off for what runs from this machine wrote to ` +
            'it that Salesforce has not counted yet',
        ]
      : []),
    ...(budget.automationMB !== undefined && budget.automationMB > 0
      ? [`${formatMB(budget.automationMB)} MB for what its automation creates`]
      : []),
    ...(budget.withinMB !== undefined ? [`--fit-within ${budget.withinMB}`] : []),
  ];
  return `${may} (${terms.join(', ')})`;
}

/** Why a sample copies an object whole, as its lines say it. */
const WHOLE_WORDS: Readonly<Record<WholeOrgSampleWholeReason, string>> = {
  referenceData: 'reference data, matched by name',
  catalog: 'the price catalog',
  smallParent: 'a small parent',
  asked: '--fit-whole',
};

/** Why a sample leaves records out that its draw reached, as its lines say it. */
function droppedWords(reason: WholeOrgSampleDropReason, source: string, target: string): string {
  switch (reason) {
    case 'noParentInSource':
      return `a lookup they may not leave empty names a record ${source} does not hold`;
    case 'outsideFilter':
      return "a lookup they may not leave empty names a record outside its object's filter";
    case 'excludedObject':
      return 'a lookup they may not leave empty names a record of an object left out';
    case 'withoutParent':
      return 'a record they cannot be written without is left out itself';
    case 'heldBack':
      return 'their record type is closed to the user the run writes as';
    case 'recordTypeNotInTarget':
      return `their record type is one ${target} has none of`;
  }
}

/** How the records a sample keeps of an object came in, as its lines say it. */
function keptWords(
  object: WholeOrgSample['objects'][number],
  whole: WholeOrgSample['whole'],
): string {
  if (object.whole) {
    const why = whole.find((entry) => entry.objectApiName === object.objectApiName)?.why;
    return `copied whole${why ? ` (${WHOLE_WORDS[why]})` : ''}`;
  }
  return `${object.roots} drawn, ${object.below} under a parent, ${object.asParents} as parents`;
}

/** A value of a stratum, as its lines say it: its label, the value the API writes, or none. */
function stratumValueWords(value: { value: string | boolean | null; label?: string }): string {
  if (value.label !== undefined) return value.label;
  return value.value === null ? '(no value)' : String(value.value);
}

/**
 * The lines of how a sample chose its roots, after its objects': of a draw
 * held to a window or filters, the roots in the draw of the roots of the
 * source of each object restricted, the objects left none, and those the
 * window could not date (`roots:`); of a draw by strata, the roots in the
 * draw and those kept of each value of each object, the values past those
 * listed counted (`strata:`). Nothing of a draw among every root.
 */
function sampleRootsLines(sample: WholeOrgSample, source: string): string[] {
  const roots = sample.roots;
  if (!roots) return [];
  const lines: string[] = [];
  if (drawRestricted(roots)) {
    const notWindowed = new Set(roots.notWindowed ?? []);
    const parts = [
      ...sample.objects.flatMap((object) =>
        object.rootsInTheDraw === undefined
          ? []
          : [
              `${object.objectApiName} ${object.rootsInTheDraw} in the draw` +
                (object.rootsInTheSource !== undefined
                  ? ` of ${object.rootsInTheSource} root(s) in ${source}`
                  : ''),
            ],
      ),
      ...sample.noRecordDrawn
        .filter(
          ({ objectApiName, noRootInTheDraw }) =>
            noRootInTheDraw && !notWindowed.has(objectApiName),
        )
        .map(
          ({ objectApiName, sourceRows }) =>
            `${objectApiName} none in the draw (${sourceRows} record(s) in ${source})`,
        ),
      ...(notWindowed.size > 0 && roots.window
        ? [`not windowed (no ${roots.window.field}): ${[...notWindowed].join(', ')}`]
        : []),
    ];
    if (parts.length > 0) lines.push(`roots: ${parts.join('; ')}`);
  }
  const strata = roots.strata ?? [];
  if (strata.length > 0) {
    const objects = strata.map(
      ({ objectApiName, field, values, more }) =>
        `${objectApiName} by ${field}: ` +
        values
          .map((value) => `${stratumValueWords(value)} ${value.kept} of ${value.roots} root(s)`)
          .join(', ') +
        (more !== undefined && more > 0 ? `, and ${more} more value(s)` : ''),
    );
    lines.push(`strata: ${objects.join('; ')} (the records under the roots are not stratified)`);
  }
  return lines;
}

/**
 * What a sample of the whole org says at its gate, its dry run's as its
 * run's, before the lines of any clone of the whole org: what it keeps of
 * the source, how its roots were drawn and chosen and what share of them,
 * what it may take of the target and what held it; per object what it keeps
 * and how each record came in, and the children the cap on each relation
 * left; of a draw held to a window or filters, the roots in the draw of the
 * roots of the source per object (`roots:`), and of a draw by strata, the
 * roots and those kept of each value (`strata:`); the objects copied whole
 * and why; the objects whose newest or oldest were read by their ids; the
 * roots set aside, by id, and the relation that swells each; the
 * records its draw reached and left out, never sent, and why; the lookups
 * written empty; the objects it keeps none of, never said empty; and its
 * plan on disk, and the requests drawing it sent the source. Exported so it
 * can be tested.
 *
 * @param run.dryRun - Whether the lines are a dry run's, whose plan a run may write (`--fit-plan`).
 * @param run.replayed - Whether the plan was a dry run's the line gave (`--fit-plan`).
 */
export function sampleLines(
  sample: WholeOrgSample,
  run: { source: string; target: string; dryRun: boolean; replayed?: boolean },
): string[] {
  const { source, target } = run;
  const sourceRows =
    sample.objects.reduce((sum, object) => sum + object.sourceRows, 0) +
    sample.noRecordDrawn.reduce((sum, object) => sum + object.sourceRows, 0);
  // Of a draw held to a window or filters, the share is of the roots they
  // leave, never of every root of the source.
  const chosen = sample.roots
    ? rootsChosenWords({
        ...sample.roots,
        strata: strataCounted(sample.roots.strata),
      })
    : [];
  const lines = [
    `sample: ${sample.rows} of ${sourceRows} record(s) of ${source}, of ${sample.objects.length} ` +
      `object(s): ${percentOf(sample.share)} % of the roots ` +
      `${drawRestricted(sample.roots) ? 'in the draw ' : ''}of each object ` +
      `(${[drawWords(sample), ...chosen].join('; ')}), with the records they reach and name; ` +
      `${sampleBudgetWords(sample, target)}; ${sampleLimitWords(sample, source, target)}`,
  ];
  for (const object of sample.objects) {
    const cut = (object.childrenCut ?? []).map(({ field, rows }) => `${field} ${rows}`);
    const partial = (sample.partialMasters ?? []).filter(
      (master) => master.objectApiName === object.objectApiName,
    );
    lines.push(
      `  ${object.objectApiName}: ${object.kept} of ${object.sourceRows} ` +
        `(${keptWords(object, sample.whole)})` +
        (cut.length > 0
          ? `; left by the cap of ${sample.children} children a record, by the lookup naming ` +
            `their parent: ${cut.join(', ')}`
          : '') +
        partial.map((master) => `; ${partialMasterWords(master)}`).join(''),
    );
  }
  lines.push(...sampleRootsLines(sample, source));
  if (sample.whole.length > 0) {
    lines.push(
      `whole: ${sample.whole.map(({ objectApiName, why }) => `${objectApiName} (${WHOLE_WORDS[why]})`).join(', ')}`,
    );
  }
  if (sample.newestByIds && sample.newestByIds.length > 0) {
    lines.push(
      'newest by the order of their ids, the org sorting none of their creation dates — ids ' +
        `follow it within a load only: ${sample.newestByIds.join(', ')}`,
    );
  }
  if (sample.oldestByIds && sample.oldestByIds.length > 0) {
    lines.push(
      'oldest by the order of their ids, the org sorting none of their creation dates — ids ' +
        `follow it within a load only: ${sample.oldestByIds.join(', ')}`,
    );
  }
  if (sample.heavyRoots.length > 0) {
    // Weighed against the target's room, the MB and records asked aside: a
    // smaller sample of the same target sets aside the same roots.
    lines.push(
      `heavy roots set aside, each bringing in more than a tenth of the room ${target} has:`,
    );
    for (const { objectApiName, id, rows, relation } of sample.heavyRoots) {
      lines.push(
        `  ${objectApiName} ${id}: ${rows} record(s) through ${relation.objectApiName}.${relation.field}`,
      );
    }
  }
  if (sample.dropped.length > 0) {
    lines.push('not in the sample, never sent:');
    for (const { objectApiName, rows, reason } of sample.dropped) {
      lines.push(`  ${objectApiName}: ${rows}, ${droppedWords(reason, source, target)}`);
    }
  }
  if (sample.leftEmpty.length > 0) {
    lines.push('left empty, their record outside the sample:');
    for (const { objectApiName, field, rows } of sample.leftEmpty) {
      lines.push(`  ${objectApiName}.${field}: ${rows} record(s)`);
    }
  }
  if (sample.noRecordDrawn.length > 0) {
    lines.push(`no record drawn, ${source} holding some:`);
    for (const { objectApiName, sourceRows: rows, noRootInTheDraw } of sample.noRecordDrawn) {
      lines.push(
        `  ${objectApiName}: ${rows} in ${source}` +
          (noRootInTheDraw ? ', none of its roots in the draw' : ''),
      );
    }
  }
  const { plan } = sample;
  const by =
    plan.drawnBy === 'run'
      ? 'by this run'
      : !run.dryRun
        ? 'by a dry run, written by this run (--fit-plan)'
        : run.replayed === true
          ? 'by a dry run, said again by this one (--fit-plan)'
          : 'by this dry run';
  lines.push(
    `sample plan: ${plan.path} (sha256 ${plan.sha256}, drawn ${plan.drawnAt} ${by})`,
    `  drawing it sent ${sample.planRequests.source} request(s) to ${source}` +
      (run.dryRun && plan.drawnBy === 'dryRun'
        ? `; --fit-plan ${plan.path} writes these records, within a day`
        : ''),
  );
  return lines;
}

/**
 * What `--json` gives of a sample of the whole org (`wholeOrg.sample` of a
 * dry run, `sample` of a run), each key always in its place: how it was
 * drawn, what it may take — `bytes` null when no byte bound held it, the
 * target unread and no MB asked —, what it keeps per object and how, the
 * objects copied whole, the roots set aside, the records left out, the
 * lookups written empty, the objects it keeps none of, the requests drawing
 * it sent the source, and its plan on disk. Of a draw told which roots to
 * take, how it chose them (`roots`), and per object restricted the roots of
 * the source and those in the draw (`rootsInTheSource`, `rootsInTheDraw`);
 * the objects it left no root of (`noRootInTheDraw`); the objects whose
 * oldest were read by their ids (`oldestByIds`). Exported so it can be
 * tested.
 */
export function sampleJson(sample: WholeOrgSample) {
  const { budget, plan } = sample;
  return {
    seed: sample.seed,
    draw: sample.draw,
    share: sample.share,
    floor: sample.floor,
    parents: sample.parents,
    children: sample.children,
    budget: {
      bytes: heldToBytes(budget) ? budget.bytes : null,
      ...(budget.remainingMB !== undefined ? { remainingMB: budget.remainingMB } : {}),
      ...(budget.maxMB !== undefined ? { maxMB: budget.maxMB } : {}),
      ...(budget.share !== undefined ? { share: budget.share } : {}),
      ...(budget.roundingMB !== undefined ? { roundingMB: budget.roundingMB } : {}),
      ...(budget.automationMB !== undefined ? { automationMB: budget.automationMB } : {}),
      ...(budget.withinMB !== undefined ? { withinMB: budget.withinMB } : {}),
      ...(budget.maxTotal !== undefined ? { maxTotal: budget.maxTotal } : {}),
      limitedBy: budget.limitedBy,
    },
    rows: sample.rows,
    storageBytes: sample.storageBytes,
    objects: sample.objects.map((object) => ({
      objectApiName: object.objectApiName,
      sourceRows: object.sourceRows,
      kept: object.kept,
      roots: object.roots,
      below: object.below,
      asParents: object.asParents,
      ...(object.whole ? { whole: true as const } : {}),
      ...(object.childrenCut && object.childrenCut.length > 0
        ? { childrenCut: object.childrenCut.map(({ field, rows }) => ({ field, rows })) }
        : {}),
      // Of an object whose roots a window or a filter held, those of the
      // source and those in the draw: its share is of the second.
      ...(object.rootsInTheSource !== undefined
        ? { rootsInTheSource: object.rootsInTheSource }
        : {}),
      ...(object.rootsInTheDraw !== undefined ? { rootsInTheDraw: object.rootsInTheDraw } : {}),
    })),
    whole: sample.whole.map(({ objectApiName, why }) => ({ objectApiName, why })),
    heavyRoots: sample.heavyRoots.map(({ objectApiName, id, rows, relation }) => ({
      objectApiName,
      id,
      rows,
      relation: { objectApiName: relation.objectApiName, field: relation.field },
    })),
    dropped: sample.dropped.map(({ objectApiName, rows, reason }) => ({
      objectApiName,
      rows,
      reason,
    })),
    leftEmpty: sample.leftEmpty.map(({ objectApiName, field, rows }) => ({
      objectApiName,
      field,
      rows,
    })),
    noRecordDrawn: sample.noRecordDrawn.map(({ objectApiName, sourceRows, noRootInTheDraw }) => ({
      objectApiName,
      sourceRows,
      ...(noRootInTheDraw ? { noRootInTheDraw: true as const } : {}),
    })),
    // How its roots were chosen, when they were: the window, its instants
    // resolved, the objects the window could not date, the filters on the
    // roots, and the values of each stratum.
    ...(sample.roots
      ? {
          roots: {
            ...(sample.roots.window ? { window: { ...sample.roots.window } } : {}),
            ...(sample.roots.notWindowed ? { notWindowed: [...sample.roots.notWindowed] } : {}),
            ...(sample.roots.where
              ? {
                  where: sample.roots.where.map(({ objectApiName, where }) => ({
                    objectApiName,
                    where,
                  })),
                }
              : {}),
            ...(sample.roots.strata
              ? {
                  strata: sample.roots.strata.map(({ objectApiName, field, values, more }) => ({
                    objectApiName,
                    field,
                    values: values.map((value) => ({ ...value })),
                    ...(more !== undefined ? { more } : {}),
                  })),
                }
              : {}),
          },
        }
      : {}),
    // The masters it keeps part of the details of: what they sum of them
    // counts those written alone.
    partialMasters: (sample.partialMasters ?? []).map((master) => ({ ...master })),
    ...(sample.newestByIds && sample.newestByIds.length > 0
      ? { newestByIds: [...sample.newestByIds] }
      : {}),
    ...(sample.oldestByIds && sample.oldestByIds.length > 0
      ? { oldestByIds: [...sample.oldestByIds] }
      : {}),
    planRequests: { source: sample.planRequests.source },
    plan: {
      path: plan.path,
      sha256: plan.sha256,
      drawnAt: plan.drawnAt,
      drawnBy: plan.drawnBy,
      ...(plan.drawnAgain ? { drawnAgain: plan.drawnAgain } : {}),
    },
  };
}

/**
 * What `--json` gives under `result.sample` of a run of a sample of the
 * whole org: how it was drawn and its plan's SHA-256, and per object what
 * its plan kept and what the run wrote of it — `written` (or linked),
 * `goneSinceTheSample` (no longer in the source, no failure) and
 * `changedSinceTheSample` (held back, a failure) —, then the lookups it
 * wrote empty. Exported so it can be tested.
 */
export function sampleResultJson(result: WholeOrgSampleResult) {
  return {
    seed: result.seed,
    draw: result.draw,
    share: result.share,
    sha256: result.sha256,
    drawnAt: result.drawnAt,
    // How its roots were chosen: the window, the objects whose roots were
    // filtered and the fields they were stratified by — the filters' text
    // is in the run's config, the values of the strata in its plan.
    ...(result.roots ? { roots: structuredClone(result.roots) } : {}),
    objects: result.objects.map((object) => ({
      objectApiName: object.objectApiName,
      sourceRows: object.sourceRows,
      kept: object.kept,
      roots: object.roots,
      below: object.below,
      asParents: object.asParents,
      ...(object.whole ? { whole: true as const } : {}),
      written: object.written,
      goneSinceTheSample: object.goneSinceTheSample,
      changedSinceTheSample: object.changedSinceTheSample,
    })),
    ...(result.leftEmpty && result.leftEmpty.length > 0
      ? {
          leftEmpty: result.leftEmpty.map(({ objectApiName, field, rows }) => ({
            objectApiName,
            field,
            rows,
          })),
        }
      : {}),
  };
}

/**
 * What a run of a sample of the whole org says it wrote of its plan, per
 * object, after its summary: the records written of those the sample kept
 * and how they came in, of what the source holds; those gone from the source
 * since the plan, no failure; those held back because a record they cannot
 * be written without changed since, each a failure; and the lookups written
 * empty. Exported so it can be tested.
 */
export function sampleResultLines(result: WholeOrgSampleResult, source: string): string[] {
  const roots = result.roots;
  const chosen = roots
    ? [
        ...(roots.window ? [windowWords(roots.window)] : []),
        ...(roots.whereObjects && roots.whereObjects.length > 0
          ? [`the roots of ${roots.whereObjects.join(', ')} filtered`]
          : []),
        ...(roots.strataFields && roots.strataFields.length > 0
          ? [`stratified by ${roots.strataFields.join(', ')}`]
          : []),
      ]
    : [];
  const restricted =
    roots?.window !== undefined || (roots?.whereObjects ?? []).length > 0 ? 'in the draw ' : '';
  const lines = [
    `sample (${[drawWords(result), ...chosen].join('; ')}, ${percentOf(result.share)} % of the ` +
      `roots ${restricted}of each object; plan sha256 ${result.sha256}, drawn ${result.drawnAt}):`,
  ];
  for (const object of result.objects) {
    const how = object.whole
      ? 'copied whole'
      : `${object.roots} drawn, ${object.below} under a parent, ${object.asParents} as parents`;
    lines.push(
      `  ${object.objectApiName}: ${object.written} written of ${object.kept} in the sample ` +
        `(${how}) of ${object.sourceRows} in ${source}` +
        (object.goneSinceTheSample > 0
          ? `; ${object.goneSinceTheSample} gone from ${source} since the sample, not written`
          : '') +
        (object.changedSinceTheSample > 0
          ? `; ${object.changedSinceTheSample} changed since the sample: a record they cannot ` +
            'be written without is no longer the one the plan named, held back (failed)'
          : ''),
    );
  }
  for (const { objectApiName, field, rows } of result.leftEmpty ?? []) {
    lines.push(`  left empty, their record outside the sample: ${objectApiName}.${field} ${rows}`);
  }
  return lines;
}

/**
 * What drawing a sample of the whole org reads of the source before a row is
 * read, said before it begins, from discovery's counts: of each object it
 * takes, one count of its roots — two, of an object a window or a filter of
 * its roots holds: its roots in the source are counted apart — and the
 * pages of their ids, every root's spread over the org, those it may keep of
 * the newest or the oldest. An object's roots are some of its rows, and those
 * a window or filters leave fewer still: the figure is the most these reads
 * take. An object stratified and drawn by date reads a statement per value
 * besides, which no count of discovery tells, said once the values are
 * counted. The records the roots reach and name are read on top, and the
 * plan says what it sent once drawn. Exported so it can be tested.
 */
export function sampleReadsLine(
  graph: Pick<ForgeGraph, 'nodes'>,
  options: Pick<ForgeSampleOptions, 'draw' | 'maxTotal' | 'window' | 'rootWhere' | 'strata'>,
  source: string,
): string {
  const draw = options.draw ?? FORGE_SAMPLE_DEFAULTS.draw;
  const most = options.maxTotal ?? DEFAULT_MAX_TOTAL;
  const filtered = new Set(Object.keys(options.rootWhere ?? {}).map((name) => name.toLowerCase()));
  const restricts = (objectApiName: string): boolean =>
    options.window !== undefined || filtered.has(objectApiName.toLowerCase());
  let requests = 0;
  for (const node of graph.nodes) {
    if (!node.included || node.recordCount <= 0) continue;
    const rows = draw === 'uniform' ? node.recordCount : Math.min(node.recordCount, most);
    // The newest and the oldest are read a statement of up to a page at a
    // time, each from the last date the one before read: no page is read
    // again (`rootScanRequestsOf`).
    requests += 1 + (restricts(node.objectApiName) ? 1 : 0) + Math.ceil(rows / SAMPLE_ID_PAGE);
  }
  const how =
    draw === 'uniform'
      ? "every root's id, spread over the org"
      : `the ${draw === 'recent' ? 'newest' : 'oldest'} by creation date, those it may keep`;
  const restricted = options.window !== undefined || filtered.size > 0;
  const byValue = draw !== 'uniform' && (options.strata ?? []).length > 0;
  // Relayed by an environment, said by the keys of its file (`fitKeyWords`):
  // its plan named "--fit-window and --fit-where" to a reader who gave no flag.
  return fitKeyWords(
    `sample: drawing it reads at most about ${requests} request(s) of ${source} for the ` +
      `roots, by discovery's counts (${how}` +
      (restricted
        ? "; of the roots --fit-window and --fit-where leave, fewer than discovery's counts, " +
          'each object they hold counted again without them'
        : '') +
      ')' +
      (byValue ? ', and a statement per value of each stratum, said once they are counted' : '') +
      '; the records they reach and name are read on top, and said once drawn',
  );
}

/** Ids a page of the org's cursor holds, as a draw reads the roots' ids. */
const SAMPLE_ID_PAGE = 2_000;

/** What the drawing of a sample says as each of its steps begins. */
const SAMPLING_WORDS: Readonly<Record<ForgeSamplingProgress['step'], string>> = {
  counting: 'counting the roots of each object',
  drawing: 'reading the ids of the roots',
  closing: 'closing the sample over the records they reach and name',
  fitting: 'cutting it to what the target may take',
  saving: 'keeping its plan',
};

/**
 * Say each step of the drawing of a sample as it begins, once: its reads
 * take minutes on a large org, and said nothing, the command read as hung.
 * Exported so it can be tested.
 */
export function samplingProgressPrinter(
  say: (line: string) => void,
): (progress: ForgeSamplingProgress) => void {
  let step: ForgeSamplingProgress['step'] | undefined;
  return (progress) => {
    if (progress.step === step) return;
    step = progress.step;
    say(`sampling: ${SAMPLING_WORDS[progress.step]}… (${progress.requests} request(s) so far)`);
  };
}

/** The refusals before the first write that a line given otherwise answers: exit 2. */
const REFUSED_FOR_THE_LINE: ReadonlySet<string> = new Set([
  SAMPLE_PLAN_GONE,
  SAMPLE_PLAN_MISMATCH,
  'SAMPLE_DRAW_INVALID',
  'ROOTS_QUERY_REFUSED',
  'ROOTS_PLAN_MISMATCH',
  'ROOTS_PLAN_GONE',
]);

/**
 * The exit code of a run refused before its first write: 2 for a plan the
 * line gave or its journal names that cannot be written — gone, or another
 * than this run's (`SAMPLE_PLAN_GONE`, `SAMPLE_PLAN_MISMATCH`,
 * `ROOTS_PLAN_GONE`, `ROOTS_PLAN_MISMATCH`) —, for a query that cannot
 * choose the records a clone takes (`ROOTS_QUERY_REFUSED`), and for a draw
 * whose window, filters of the roots or strata the source cannot take
 * (`SAMPLE_DRAW_INVALID`), a line to give otherwise; 1 for one the orgs
 * refuse — a storage unread, a sample that cannot fit, too large to draw, a
 * draw that leaves no root (`SAMPLE_DRAW_EMPTY`), a query that chooses no
 * record or more than the run takes. Exported so it can be tested.
 */
export function sampleRefusalExit(code: string): number {
  return REFUSED_FOR_THE_LINE.has(code) ? 2 : 1;
}

/**
 * The objects of a graph, each counted once: those the run reads, the empty
 * tables discovery left out (`leftOutAsEmptyTable`), those whose describe or
 * count failed, and those left out by name. They add up to the graph's
 * objects. Exported so it can be tested.
 *
 * Whether a table is empty is the source's, read whole as discovery counts
 * it, and changes with the source: a dry run counted 68 empty tables and 7
 * included, and the real runs after it 69 and 6 — another check had put three
 * opportunities in the source, none under the record cloned, and taken them
 * out again in between. The record cloned reached the same 39 rows each time.
 * Said with the graph, a dry run and a real run of the same clone can be
 * told apart from a source that changed under them.
 */
export function graphCounts(graph: Pick<ForgeGraph, 'nodes'>): {
  included: number;
  emptyTables: number;
  notCounted: number;
  leftOut: number;
} {
  let included = 0;
  let emptyTables = 0;
  let notCounted = 0;
  let leftOut = 0;
  for (const node of graph.nodes) {
    if (node.included) included++;
    else if (leftOutAsEmptyTable(node)) emptyTables++;
    else if (node.status === 'error' || node.errors.length > 0) notCounted++;
    else leftOut++;
  }
  return { included, emptyTables, notCounted, leftOut };
}

/**
 * The objects of the graph discovery could not count, by name: those it left
 * out, the source refusing their count or their describe, and those it kept,
 * their count unanswered (`recordCountUnknown`), whose rows the run reads all
 * the same. Exported so it can be tested.
 */
export function notCountedObjectsOf(graph: Pick<ForgeGraph, 'nodes'>): {
  refused: string[];
  unanswered: string[];
} {
  const refused: string[] = [];
  const unanswered: string[] = [];
  for (const node of graph.nodes) {
    if (node.included && node.recordCountUnknown === true) unanswered.push(node.objectApiName);
    else if (!node.included && !leftOutAsEmptyTable(node)) {
      if (node.status === 'error' || node.errors.length > 0) refused.push(node.objectApiName);
    }
  }
  return { refused, unanswered };
}

/**
 * The `graph` of the `--json` summary, and of `--list-objects --json`, the
 * same on a dry run and a real one: the objects discovery described — how
 * many it reads, how many it left out for an empty table or a count that
 * failed, and how many were left out by name — the lookups it met, the plan's
 * waves and cycles, and whether discovery stopped at its cap before it had
 * walked everything.
 */
function graphJson(graph: ForgeGraph, plan: Pick<ForgePlan, 'waves' | 'cycleResolutions'>) {
  const { refused, unanswered } = notCountedObjectsOf(graph);
  return {
    nodes: graph.nodes.length,
    ...graphCounts(graph),
    // By name, those `notCounted` counts, and those kept uncounted.
    ...(refused.length > 0 ? { notCountedObjects: refused } : {}),
    ...(unanswered.length > 0 ? { uncountedObjects: unanswered } : {}),
    edges: graph.edges.length,
    waves: plan.waves.length,
    cycles: plan.cycleResolutions.length,
    truncated: graph.truncated ?? false,
  };
}

/** One object of the graph as `--list-objects` names it. */
export interface ListedObject {
  objectApiName: string;
  /** The rows discovery counted in the whole table. */
  recordCount: number;
  /** How many relationships away from the record to clone discovery reached it. */
  depth: number;
  /** Whether the clone reads it: an empty table, or one `--exclude-object` names, is left out. */
  included: boolean;
}

/**
 * The objects of the graph, by name, as `--list-objects` prints them — in
 * lines, or in JSON with `--json`. Exported so it can be tested.
 */
export function listedObjects(graph: ForgeGraph): ListedObject[] {
  return [...graph.nodes]
    .sort((a, b) => a.objectApiName.localeCompare(b.objectApiName))
    .map((node) => ({
      objectApiName: node.objectApiName,
      recordCount: node.recordCount,
      depth: node.level,
      included: node.included,
    }));
}

/**
 * What the executor is asked to do, from the command line and the graph
 * discovery built. Exported so it can be tested.
 *
 * @param personalFieldsOf - The personal fields of an object, as discovery
 *   names them: what `--anonymize` covers on an orphan parent from outside
 *   the graph.
 */
export function executeOptions(
  args: CliArgs,
  graph: ForgeGraph,
  recordTypeMappings: RecordTypeMapping[],
  personalFieldsOf?: (fields: PIIFieldInfo[]) => string[],
  handed: RootsHanded = {},
): ExecuteOptions {
  const roots = rootsOptionsOf(args, graph, handed);
  return {
    // A clone from records reads its roots, one record's clone each; a clone
    // of one record starts from its record, by its id, as it always did.
    ...(roots ? { roots } : { rootRecordId: args.record }),
    rootObjectApiName: roots?.objectApiName ?? graph.nodes[0]?.objectApiName ?? '',
    dryRun: args.dryRun,
    recordTypeMappings,
    maxRecordsPerObject: args.maxRecordsPerObject,
    // Force 'nullify' for cross-org CLI clones. The default
    // ('keep' for non-scoped) preserves source IDs which would be
    // invalid on the target unless source and target share state, which
    // is never the case for a real cross-org clone via this CLI.
    referenceFallback: 'nullify',
    upsertMode: args.upsert ? 'auto' : undefined,
    expandOrphanParents: args.expandOrphans,
    ...(args.maxOrphans !== undefined ? { maxOrphanParentExpansions: args.maxOrphans } : {}),
    fieldExclusions:
      Object.keys(args.fieldExclusions).length > 0 ? args.fieldExclusions : undefined,
    // By name, to the run: an object discovery never reached is one the run
    // can add past the cap, and has no node to leave out.
    excludedObjects: args.excludedObjects.length > 0 ? args.excludedObjects : undefined,
    ownerMappings: Object.keys(args.ownerMappings).length > 0 ? args.ownerMappings : undefined,
    ...(args.owners !== undefined ? { owners: args.owners } : {}),
    objectSoqlFilters:
      Object.keys(args.objectSoqlFilters).length > 0 ? args.objectSoqlFilters : undefined,
    fieldMappings: Object.keys(args.fieldMappings).length > 0 ? args.fieldMappings : undefined,
    // `--anonymize` had discovery select each object's PII fields, and every
    // record was then written as the source held it. The selected fields go,
    // each with its category's default method.
    anonymization: runAnonymization(
      args.anonymize,
      graph,
      args.anonymizationRules,
      personalFieldsOf,
      args.anonymizationMode,
    ),
    // Off, every email address and phone number the run writes is neutralized.
    keepContactPoints: args.keepContactPoints,
    // From --config or --template: applied to the rows, in a dry run too.
    decisions: args.decisions,
    files: args.files
      ? {
          maxFileBytes: args.files.maxFileSizeMB * BYTES_PER_MB,
          acceptedAsIs: args.files.acceptedAsIs,
        }
      : undefined,
    // The most rows of one object a read takes, and the diagnostic's pages.
    stream: {
      ceiling: args.readCeiling,
      ...(args.pageSize !== undefined ? { pageSize: args.pageSize } : {}),
    },
  };
}

/**
 * What a clone from records hands its executor beside its line: the plan of
 * roots a run takes (`--roots-plan`, opened), where a dry run keeps the
 * roots it reads, what the source has left of its requests today, and the
 * ids its query chose, read before anything else ({@link rootsChosenFirst}).
 */
export interface RootsHanded {
  plan?: RootPlan;
  keepAt?: string;
  sourceRequestsLeft?: number;
  chosen?: { ids: readonly string[]; readAt: string };
}

/**
 * The roots a clone from records reads (`ExecuteOptions.roots`), or nothing
 * for any other clone: the object at the root of the graph, the query's
 * WHERE, ORDER BY and LIMIT or the records named, the most it takes, the
 * most it reads in all, and what the run hands beside them. Exported so it
 * can be tested.
 */
export function rootsOptionsOf(
  args: Pick<CliArgs, 'roots'>,
  graph: Pick<ForgeGraph, 'nodes'>,
  handed: RootsHanded = {},
): ForgeRootsOptions | undefined {
  const roots = args.roots;
  if (!roots) return undefined;
  const root = graph.nodes.find((node) => node.level === 0) ?? graph.nodes[0];
  return {
    objectApiName: root?.objectApiName ?? roots.query?.objectApiName ?? '',
    ...(roots.query ? { query: { ...roots.query.roots } } : { ids: [...(roots.ids ?? [])] }),
    cap: roots.cap,
    ...(roots.readTotal !== undefined ? { readTotal: roots.readTotal } : {}),
    ...(handed.sourceRequestsLeft !== undefined
      ? { sourceRequestsLeft: handed.sourceRequestsLeft }
      : {}),
    ...(handed.plan ? { plan: handed.plan } : {}),
    ...(handed.keepAt !== undefined ? { keepAt: handed.keepAt } : {}),
    ...(handed.chosen && roots.query ? { chosen: handed.chosen } : {}),
  };
}

/**
 * The records a clone from a query chooses, read before anything else of the
 * run, by the statement its executor reads them by (`rootsStatement`): the
 * query's WHERE and the filter `--filter` gives its object, in the query's
 * order or by Id, to its LIMIT or to one past the most the run takes. One
 * request of the source, two past a page, nothing of the target: a query
 * that chooses none (`NO_ROOTS`) or more than the run takes
 * (`ROOTS_EXCEEDED`) is refused there, before discovery has asked the source
 * for its describes; one of an object no clone writes (`ROOT_NEVER_CREATED`),
 * before the statement is sent. Read by the executor alone, the refusal came after
 * discovery, the target's automation, its gaps and the preflight — 403
 * requests to the source and 74 to the target on a trap org —, in words that
 * said "refused before anything else was read". The ids read go to the
 * executor (`ForgeRootsOptions.chosen`), which does not send the query again.
 *
 * Nothing is read, and nothing returned, for any other line; for a run that
 * resumes, which writes the roots its journal names; a run given a plan
 * (`--roots-plan`), which writes the plan's; and a listing, which reads no
 * record. A statement the source refuses is left to the executor, which
 * sends it again and fails on it as a run always did. Exported so it can be
 * tested.
 *
 * @param query - Reads a statement of the source, every page of it.
 */
export async function rootsChosenFirst(
  args: Pick<CliArgs, 'roots' | 'objectSoqlFilters' | 'resume' | 'listObjects'>,
  query: (soql: string) => Promise<readonly Record<string, unknown>[]>,
  plan?: RootPlan,
): Promise<{ chosen: { ids: string[]; readAt: string } } | { refused: RunRefusal } | undefined> {
  const asked = args.roots?.query;
  if (!asked || args.resume !== undefined || plan || args.listObjects) return undefined;
  const { objectApiName, roots: rootsQuery } = asked;
  // Of an object no clone writes, refused before its statement is sent.
  const neverCloned = neverClonedRootRefusal([cloneRootOfQuery(objectApiName)]);
  if (neverCloned) return { refused: neverCloned };
  const cap = args.roots?.cap ?? FORGE_ROOTS_DEFAULT;
  let rows: readonly Record<string, unknown>[];
  try {
    rows = await query(
      rootsStatement(objectApiName, rootsQuery, args.objectSoqlFilters[objectApiName], cap),
    );
  } catch {
    return undefined;
  }
  const ids = [
    ...new Set(rows.flatMap((row) => (typeof row['Id'] === 'string' ? [row['Id']] : []))),
  ];
  const stop =
    ids.length > cap
      ? rootsExceededStop(objectApiName, cap, 'query', rootsQuery)
      : ids.length === 0
        ? noRootsStop(objectApiName, rootsQuery, cap)
        : undefined;
  if (stop) return { refused: { code: stop.code, message: stop.message } };
  return { chosen: { ids, readAt: new Date().toISOString() } };
}

/**
 * The options of a run that keeps its journal: what it wrote, read and owes
 * goes there as it goes, and past the bound the summary keeps the ids there.
 * Unchanged without one. Exported so it can be tested.
 */
export function withTheJournal(
  options: ExecuteOptions,
  store: ForgeRunStore | undefined,
): ExecuteOptions {
  if (!store) return options;
  return { ...options, stream: { ...options.stream, store, summaryBound: SUMMARY_IDS_BOUND } };
}

/**
 * The graph with the personal fields a template anonymizes on each object it
 * names, among those discovery found personal there: never a field the
 * source does not show as one. An object the template does not name keeps
 * discovery's choice. Exported so it can be tested.
 */
export function withTemplateFields(
  graph: ForgeGraph,
  fields: CliArgs['anonymizeFields'],
): ForgeGraph {
  if (!fields) return graph;
  const chosen = new Map(fields.map((entry) => [entry.objectApiName, entry.fieldNames]));
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const names = chosen.get(node.objectApiName);
      if (!names) return node;
      const personal = new Set(node.piiFields);
      return { ...node, anonymizeFields: names.filter((name) => personal.has(name)) };
    }),
  };
}

/**
 * What reads the target's automation through its connection, as Review reads
 * it in the extension: the flows over the regular API, the triggers and the
 * start conditions over the Tooling API. Exported so it can be tested.
 */
export function targetAutomationReader(conn: Connection): TargetAutomationReader {
  return new TargetAutomationReader({
    query: async (_orgId, soql) =>
      answerOf(
        {
          query: async (q) => conn.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
        },
        soql,
      ),
    toolingQuery: async (_orgId, soql) =>
      answerOf(
        {
          query: async (q) => conn.tooling.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.tooling.queryMore<Record<string, unknown>>(url),
        },
        soql,
      ),
    // The start conditions and definitions, many a request, as the panel reads them.
    toolingQueries: async (_orgId, soqls) =>
      toolingAnswersOf(
        await conn.request({
          method: 'POST',
          url: '/tooling/composite',
          body: JSON.stringify(toolingCompositeBody(`/services/data/v${conn.version}`, soqls)),
          headers: { 'Content-Type': 'application/json' },
        }),
        soqls.length,
      ),
    // The flow versions and rules themselves, retrieved many more a request.
    toolingRetrieves: (_orgId, reads) => toolingRetrievesOver(conn)(reads),
    // What of a sandbox still names production, as the panel reads it.
    readEndpoints: targetAutomationQueries(async () => conn).readEndpoints,
  });
}

/**
 * What reads the target's gaps through the two connections, as Review reads
 * them in the extension: the rules over both APIs, the fields from the
 * describes the run keeps, the budget from `/limits`, the duplicate rules'
 * actions from the Metadata API. Exported so it can be tested.
 *
 * @param describe - The command's describes, which the run shares.
 * @param described - The describes already sent, by `<org>::<object>`: one
 *   asked again costs the read nothing.
 */
export function targetGapReader(
  conns: ReadonlyMap<string, Connection>,
  describe: (orgId: string, objectName: string) => Promise<DescribeSObjectResult>,
  described: ReadonlySet<string>,
): TargetGapReader {
  const conn = (orgId: string): Connection => {
    const c = conns.get(orgId);
    if (!c) throw new Error(`No connection for ${orgId}`);
    return c;
  };
  return new TargetGapReader({
    query: async (orgId, soql) =>
      answerOf(
        {
          query: async (q) => conn(orgId).query<Record<string, unknown>>(q),
          queryMore: async (url) => conn(orgId).queryMore<Record<string, unknown>>(url),
        },
        soql,
      ),
    toolingQuery: async (orgId, soql) =>
      answerOf(
        {
          query: async (q) => conn(orgId).tooling.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn(orgId).tooling.queryMore<Record<string, unknown>>(url),
        },
        soql,
      ),
    describeFields: async (orgId, objectName) => {
      const sent = !described.has(`${orgId}::${objectName}`);
      const meta = await describe(orgId, objectName);
      return { sent, createable: meta.createable !== false, fields: meta.fields.map(gapFieldOf) };
    },
    readDuplicateRules: async (orgId, fullNames) => {
      const answer: unknown = await conn(orgId).metadata.read('DuplicateRule', fullNames);
      return Array.isArray(answer) ? answer : [answer];
    },
    readLimits: async (orgId) => conn(orgId).request({ method: 'GET', url: '/limits' }),
    // The validation rules' formulas, retrieved 25 a request, by query five
    // a request where the org will not retrieve, as the panel reads them.
    toolingQueries: async (orgId, soqls) => toolingQueriesOver(conn(orgId))(soqls),
    toolingRetrieves: (orgId, reads) => toolingRetrievesOver(conn(orgId))(reads),
  });
}

/** An org as the command types it before it writes to it or deletes from it. */
export interface TypedOrg {
  /** The org's own id, `Organization.Id`. */
  id: string;
  /** Whether the org says it is a sandbox. */
  sandbox: boolean;
  /**
   * The edition an org that is not a sandbox says it is,
   * `Organization.OrganizationType`; absent when it said none.
   */
  edition?: string;
}

/**
 * The org a connection reaches, typed from its `Organization` record as the
 * panel types an org it connects (`OrgHandler`) and the Frozen command types
 * its own: never from the alias or the instance URL, as a sandbox's My Domain
 * says "sandbox" only until someone renames it. An answer that does not say
 * `IsSandbox: true` is a production org's, as an org of unknown type is to
 * Production Guard. Exported so it can be tested.
 */
export async function typeOrg(conn: Connection): Promise<TypedOrg> {
  const answer = await conn.query<{ Id?: string; IsSandbox?: boolean }>(
    'SELECT Id, IsSandbox FROM Organization LIMIT 1',
  );
  const row = answer.records[0];
  if (typeof row?.Id !== 'string') {
    throw new Error('The org gave no Organization record: whether it is a sandbox cannot be told.');
  }
  if (row.IsSandbox === true) return { id: row.Id, sandbox: true };
  // A Developer Edition org says IsSandbox false and holds nobody's business:
  // its edition tells it from a production org. Asked of an org that is not a
  // sandbox alone; an answer that does not say leaves it a production org.
  try {
    const typed = await conn.query<{ OrganizationType?: string }>(
      'SELECT OrganizationType FROM Organization LIMIT 1',
    );
    const edition = typed.records[0]?.OrganizationType;
    return typeof edition === 'string' && edition !== ''
      ? { id: row.Id, sandbox: false, edition }
      : { id: row.Id, sandbox: false };
  } catch {
    return { id: row.Id, sandbox: false };
  }
}

/**
 * Why the command will not write to an org, or delete from it: the org is not
 * a sandbox. Nothing when it is one.
 *
 * The help always called the target a sandbox, and nothing checked it: a
 * clone, or a removal, went to whatever org the alias named. Production Guard
 * refuses a delete on a production org and asks before any write there; the
 * command has no one to ask, and the Frozen command refuses such an org for
 * both, its load at its entry guards and its removal at Production Guard. So
 * this one refuses it too — but a Developer Edition org, which says IsSandbox
 * false: refused, it left those who try SandForge with a Trailhead playground
 * and no sandbox nowhere to clone into, as the panel does not, and the Frozen
 * command no longer does either. Exported so it can be tested.
 *
 * @param action - What was about to happen: a clone writes, a removal deletes.
 */
export function productionRefusal(
  alias: string,
  org: TypedOrg,
  action: 'clone' | 'remove',
): string | undefined {
  if (org.sandbox || isDeveloperEdition(org.edition)) return undefined;
  const what =
    action === 'clone'
      ? 'sandforge clone writes to sandboxes and Developer Edition orgs only. Nothing was written; --dry-run, which only reads, runs against it.'
      : 'sandforge clone removes records from sandboxes and Developer Edition orgs only. Nothing was deleted.';
  const said = org.edition
    ? `IsSandbox false, edition ${org.edition}`
    : 'IsSandbox false, and no edition';
  return `${alias} is a production org (its Organization record says ${said}): ${what}`;
}

/** Why a row got no verdict, as a rehearsal's lines say it. */
const NOT_JUDGED_WORDS: Readonly<Record<ForgeRehearsal['notJudgedWhy'][number]['reason'], string>> =
  {
    parent_refused: 'a record it names was refused',
    beyond_a_call: 'the records it needs are more, or deeper, than one call holds',
    call_budget: 'the calls ran out before its turn',
  };

/**
 * What a rehearsal says before its first call: the records it creates, of
 * those the run would, the updates it makes of them, and the calls it costs.
 * Exported so it can be tested.
 */
export function rehearsalPlanLines(plan: RehearsalPlan, target: string): string[] {
  const updates = plan.updates.reduce((sum, object) => sum + object.updates, 0);
  return [
    `rehearsal: ${plan.sampled} of the ${plan.rows} record(s) the run would create, created in ` +
      `${target} and rolled back with each call`,
    ...(updates > 0
      ? [
          `  and ${updates} update(s) the run makes after its inserts, each in the call that ` +
            `creates its record: ${plan.updates.map((o) => `${o.objectApiName} ${o.updates}`).join(', ')}`,
        ]
      : []),
    `  ${plan.calls} composite call(s), ${plan.maxCalls} at most if a call stops at a refused record`,
    ...plan.objects.map(({ objectApiName, rows }) => `  ${objectApiName.padEnd(40)} ${rows}`),
  ];
}

/**
 * The verdicts of a rehearsal: what was judged, what passed, each refusal with
 * its status code, field and rows — an update's apart — and what could not be
 * judged. Exported so it can be tested.
 */
export function rehearsalLines(
  rehearsal: ForgeRehearsal,
  target: string,
  options: { lifted?: readonly MutedAutomationAlsoLifted[] } = {},
): string[] {
  const updates =
    rehearsal.updatesJudged > 0
      ? `; ${rehearsal.updatesJudged} update(s) judged, ${rehearsal.updatesPassed} would save, ` +
        `${rehearsal.updatesJudged - rehearsal.updatesPassed} refused`
      : '';
  // A row the target refused for a record it holds is linked by the run, as
  // its writer links it: neither saved nor refused.
  const linked = rehearsal.linked ?? 0;
  const linkedWords = linked > 0 ? `${linked} linked to a record the target holds, ` : '';
  const lines = [
    `rehearsed in ${target}: ${rehearsal.judged} judged, ${rehearsal.passed} would save, ` +
      `${linkedWords}${rehearsal.judged - rehearsal.passed - linked} refused, ` +
      `${rehearsal.notJudged} not judged${updates} ` +
      `(${rehearsal.calls} call(s), every write rolled back)`,
  ];
  for (const gap of rehearsal.gaps) {
    const code = typeof gap.detail?.statusCode === 'string' ? gap.detail.statusCode : gap.value;
    const field = gap.field ? `.${gap.field}` : '';
    const value = gap.kind === 'picklist_value_refused' && gap.value ? ` "${gap.value}"` : '';
    const recordType = gap.recordType ? ` (record type ${gap.recordType})` : '';
    const runRows = gap.detail?.rowsOfTheRun;
    const standsFor =
      typeof runRows === 'number' && runRows > gap.rows ? `, ${runRows} in the run` : '';
    if (gap.kind === 'rehearsal_update_refusal') {
      lines.push(
        `  refused on update  ${gap.objectApiName}${field}: ${code}, ${gap.rows} update(s)${standsFor} ` +
          '(the record goes in without what the update gives it)',
      );
      continue;
    }
    // A rule the run's mute lifts refused a row the run writes whole: a
    // rehearsal takes no mute. Said as the row going again without its
    // field, the line told of a loss the run under the mute never has.
    const lifted = gapLiftedBy(gap, options.lifted);
    if (lifted) {
      lines.push(
        `  refused  ${gap.objectApiName}${field}: ${code}, ${gap.rows} row(s)${standsFor}, ` +
          `validation rule "${String(gap.detail?.rule)}": the mute lifts it (${lifted.permission}, ` +
          `in ${lifted.permissionSet}), which the rehearsal ran without; a real run under it ` +
          'writes the row whole',
      );
      continue;
    }
    lines.push(
      `  ${gap.severity === 'blocking' ? 'REFUSED' : 'refused'}  ${gap.objectApiName}${field}${value}${recordType}: ` +
        `${code}, ${gap.rows} row(s)${standsFor}` +
        (gap.detail?.writtenWithoutTheField === true
          ? ' (a real run writes it again without the field)'
          : '') +
        (gap.detail?.linkedToTheRecordItNames === true
          ? ' (a real run links it to the record the target holds)'
          : ''),
    );
  }
  for (const { objectApiName, rows, reason } of rehearsal.notJudgedWhy) {
    lines.push(`  not judged  ${objectApiName}: ${rows} row(s), ${NOT_JUDGED_WORDS[reason]}`);
  }
  if (rehearsal.updatesNotRehearsed > 0) {
    lines.push(
      `  not rehearsed: ${rehearsal.updatesNotRehearsed} of the ${rehearsal.updates} update(s) ` +
        'the run makes after its inserts',
    );
  }
  return lines;
}

/**
 * The rehearsal as `--rehearse --json` gives it: each refusal by a validation
 * rule the run's mute lifts says so, as its line says it (`rehearsalLines`):
 * the bypass that lifts it under `detail.liftedByPermission`, and the set the
 * mute assigns that grants it under `detail.liftedByPermissionSet`. The JSON
 * named the rule and not that the mute lifts it: read alone, the refusal was
 * of a row the run under the mute writes whole.
 */
function rehearsalJson(
  rehearsal: ForgeRehearsal,
  lifted: readonly MutedAutomationAlsoLifted[] | undefined,
): ForgeRehearsal {
  return {
    ...rehearsal,
    gaps: rehearsal.gaps.map((gap) => {
      const by = gapLiftedBy(gap, lifted);
      return by
        ? {
            ...gap,
            detail: {
              ...gap.detail,
              liftedByPermission: by.permission,
              liftedByPermissionSet: by.permissionSet,
            },
          }
        : gap;
    }),
  };
}

/** What `--remove` was given. */
export interface RemoveArgs {
  /** The summary a run printed with `--json`, saved to a file. */
  summaryPath: string;
  /** sf CLI alias of the org the run wrote to. */
  target: string;
  /** Remove also the records changed since the run, and what was added to them since. */
  includeChanged: boolean;
  /** Print the outcome as JSON on stdout, and every other line on stderr. */
  json: boolean;
  /** Delete although the target runs automation as the records go, or could not say what it runs. */
  acceptAutomation: boolean;
  /** Mute the target's automation for the removal, through its own bypass (`--mute-automation`). */
  muteAutomation: boolean;
  /**
   * Remove the rest when the user may not delete the records of some objects
   * of the run, leaving those; without it the removal stops before its first
   * delete and names them.
   */
  leaveUndeletable: boolean;
  /** Before the run's records go, sweep what the target's automation created during the run. */
  sweep: boolean;
  /** List what a sweep would delete, and delete nothing. */
  sweepList: boolean;
  /** With the sweep, take too what it lists as made late (`--sweep-late`). Absent unless given. */
  sweepLate?: true;
  /**
   * With the sweep, take too what it lists as tied to nothing of the run
   * (`--sweep-untied`), unless that is refused. Absent unless given.
   */
  sweepUntied?: true;
  /** The file the removal's entry in the audit trail goes to; undefined = no entry. */
  audit: string | undefined;
  /** Say what the removal would do, and do nothing. Absent unless given. */
  preview?: true;
  /**
   * The user the run wrote as, for a sweep of a run whose summary does not
   * keep it (`--sweep-user`): read otherwise from the run's records, which a
   * removal may have taken. Absent unless given.
   */
  sweepUser?: string;
}

/** The flags a removal reads. */
const REMOVE_FLAGS: ReadonlySet<string> = new Set([
  '--remove',
  '--target',
  '--preview',
  '--include-changed',
  '--json',
  '--accept-automation',
  '--leave-undeletable',
  '--sweep',
  '--sweep-list',
  // Named here, not through SWEEP_CLASS_FLAGS, which is set further down.
  '--sweep-late',
  '--sweep-untied',
  '--audit',
  '--mute-automation',
  '--sweep-user',
]);

/** The flags of a removal that take a value. */
const REMOVE_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--remove',
  '--target',
  '--audit',
  '--sweep-user',
]);

/**
 * The command line of a removal read and checked; exits on `--help` or a bad
 * flag. A flag of the clone is refused rather than ignored: `--dry-run` read
 * as a preview would delete for real. Exported so it can be tested.
 */
export function parseRemoveArgs(argv: string[]): RemoveArgs {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  const get = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    const value = i >= 0 ? args[i + 1] : undefined;
    return value !== undefined && !value.startsWith('--') ? value : undefined;
  };
  const has = (flag: string): boolean => args.includes(flag);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (REMOVE_VALUE_FLAGS.has(arg)) {
      // Its value, unless the flag was given none and the next is a flag.
      if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) i++;
      continue;
    }
    if (arg === '--dry-run') {
      // A removal that ignored it would delete for real: the word for a
      // removal that writes nothing is --preview.
      process.stderr.write(
        '--remove does not take --dry-run: a removal that did not read it would delete for ' +
          'real. --preview says what the removal would do, and writes nothing. Run with --help ' +
          'for usage.\n',
      );
      process.exit(2);
    }
    if (!REMOVE_FLAGS.has(arg)) {
      process.stderr.write(
        `--remove takes --target, --preview, --include-changed, --accept-automation, --mute-automation, --leave-undeletable, --sweep, --sweep-late, --sweep-untied, --sweep-list, --sweep-user, --json and --audit, not "${arg}". ` +
          'Run with --help for usage.\n',
      );
      process.exit(2);
    }
  }
  const summaryPath = get('--remove');
  const target = get('--target');
  if (!summaryPath || !target) {
    process.stderr.write(
      '--remove takes the file a run printed its --json summary to, and --target the org ' +
        'the run wrote to. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  if (has('--sweep') && has('--sweep-list')) {
    process.stderr.write(
      '--sweep deletes and --sweep-list only lists: give one of them. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  // A preview writes nothing, so it has nothing to record; with --sweep, it
  // reads what the sweep would take, as the removal reads it before asking.
  const withPreview = [
    '--sweep-list',
    ...(has('--sweep') ? [] : SWEEP_CLASS_FLAGS),
    '--audit',
  ].filter((flag) => has(flag));
  if (has('--preview') && withPreview.length > 0) {
    process.stderr.write(
      `--preview writes nothing: give it without ${withPreview.join(', ')}. Run with --help for usage.\n`,
    );
    process.exit(2);
  }
  const classes = sweepClassArgsOf(args);
  if ('refusal' in classes) {
    process.stderr.write(`${classes.refusal} Run with --help for usage.\n`);
    process.exit(2);
  }
  const sweepUser = sweepUserArg(get('--sweep-user'), has('--sweep-user'), {
    sweeps: has('--sweep') || has('--sweep-list'),
  });
  return {
    summaryPath,
    target,
    includeChanged: has('--include-changed'),
    json: has('--json'),
    acceptAutomation: has('--accept-automation'),
    muteAutomation: has('--mute-automation'),
    leaveUndeletable: has('--leave-undeletable'),
    sweep: has('--sweep'),
    sweepList: has('--sweep-list'),
    ...classes,
    audit: auditArg(args),
    ...(has('--preview') ? { preview: true as const } : {}),
    ...(sweepUser !== undefined ? { sweepUser } : {}),
  };
}

/**
 * The user `--sweep-user` names, checked: a user's id, given with `--sweep`
 * or `--sweep-list`, whose queries it goes into; exits 2 otherwise. Nothing
 * when the line does not give it.
 */
function sweepUserArg(
  value: string | undefined,
  given: boolean,
  line: { sweeps: boolean },
): string | undefined {
  if (!given) return undefined;
  if (!line.sweeps) {
    process.stderr.write(
      '--sweep-user goes with --sweep or --sweep-list: it names the user the run wrote as, ' +
        'whose records the sweep looks for. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  if (value === undefined || !SF_ID_RE.test(value) || !value.startsWith('005')) {
    process.stderr.write(
      `--sweep-user takes the id of a user, 005 and 12 or 15 more letters and digits, not ` +
        `"${value ?? ''}". Run with --help for usage.\n`,
    );
    process.exit(2);
  }
  return value;
}

/**
 * What a sweep refused for the user the run wrote as is told: the flag that
 * names that user, and how to read the id of the user sf signs in as, when
 * the summary keeps none and the line gave none. A run's records gone, or
 * created by several users, the sweep was refused with no way to go on.
 * Nothing for any other refusal. Exported so it can be tested.
 */
export function sweepUserHint(
  refusal: string | undefined,
  run: { kept: boolean; given: boolean; target: string },
): string | undefined {
  if (refusal === undefined || run.kept || run.given) return undefined;
  if (!/user the run wrote as|different users/.test(refusal)) return undefined;
  return (
    `  --sweep-user <id> names the user the run wrote as, which its summary does not keep: ` +
    `"sf org display user --target-org ${run.target}" gives the id of the user sf signs in ` +
    'as, the one a run of this machine wrote as'
  );
}

/** A Salesforce id, as every id of a summary is. */
const summaryIdSchema = z.string().regex(SF_ID_RE, 'not a Salesforce id');

/** A date as the command writes one, `toISOString()`. */
const summaryDateSchema = z.iso.datetime();

/** An automation a run's mute named, as its summary keeps it: words only, said back. */
const mutedEntrySchema = z.object({
  objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
  kind: z.enum(['flow', 'trigger', 'process', 'workflowRule']),
  name: z.string().max(255),
});

/**
 * What a run's mute kept quiet and what still ran, as its summary keeps it
 * (`MutedAutomation`): a sweep says it with what it found, since what still
 * ran may have made it. The rest of the mute is not read. Exported for the
 * removals of Sync and Seed, whose summaries keep it in their result.
 */
export const runMuteSchema = z.object({
  silenced: z.array(mutedEntrySchema.extend({ permission: z.string().max(255) })),
  stillRan: z.array(
    mutedEntrySchema.extend({
      why: z.enum(['noBypass', 'managedPackage', 'notRead', 'noPermissionSet']),
    }),
  ),
});

/**
 * The first of `values` that is a Salesforce id: the user a run wrote as,
 * wherever its summary or its file keeps it. It goes into a sweep's queries:
 * anything else is left out, and the removal reads the user from the run's
 * records. Exported so it can be tested.
 */
export function runUserIdOf(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && SF_ID_RE.test(value)) return value;
  }
  return undefined;
}

/**
 * What a removal reads of a `--json` summary. The file is external input,
 * anyone may have edited it, and its ids end up in the removal's queries and
 * deletes: each is checked for an id, and each object for an API name, before
 * any org is contacted.
 */
const runSummarySchema = z.object({
  tool: z.literal('sandforge-clone'),
  version: z.literal(1),
  source: z.string(),
  target: z.string().min(1),
  targetOrgId: summaryIdSchema.optional(),
  // The record a clone of one record started from, or the tables a clone of
  // whole tables read: what its lines call the run.
  record: z.string().optional(),
  objects: z
    .array(
      z.object({
        objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
        where: z.string().max(512).optional(),
      }),
    )
    // As many as a graph holds nodes: a clone of the whole org read back from
    // its journal names every object it copied.
    .max(2_000)
    .optional(),
  // A clone of the whole org: its removal says the sweep is off unless asked.
  wholeOrg: z.literal(true).optional(),
  // A clone from records: the object of its roots, and whether a query chose
  // them or the line named them. One that does not read is left unsaid.
  roots: z
    .object({
      objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
      from: z.enum(['query', 'records']),
    })
    .optional()
    .catch(undefined),
  dryRun: z.literal(false),
  // Below none in a summary a clone wrote across a clock the machine set
  // back (`elapsedSince`): read as a run that took none, never refused.
  elapsedMs: z.number().transform((ms) => Math.max(0, ms)),
  finishedAt: summaryDateSchema.optional(),
  // The journal of the run, and which part of it this summary is of: where a
  // summary past the bound keeps the ids.
  journal: z.string().min(1).max(4096).optional(),
  part: z.number().int().nonnegative().optional(),
  result: z.object({
    remapInJournal: z.literal(true).optional(),
    // Of a clone from records, its roots as the run read them: what its
    // lines count it by.
    roots: z.object({ read: z.number().int().nonnegative() }).optional().catch(undefined),
    remapTable: z.record(summaryIdSchema, summaryIdSchema),
    existingSourceIds: z.array(summaryIdSchema),
    updatedSourceIds: z.array(summaryIdSchema),
    createdByObject: z.array(
      z.object({
        objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
        sourceIds: z.array(summaryIdSchema),
      }),
    ),
    withTheirRecordSourceIds: z.array(summaryIdSchema).optional(),
    // The records a Bulk API job of the run wrote that no row was matched to,
    // by target id, as its journal keeps them: the run's, which its removal
    // takes with the rest of their object.
    unattributed: z
      .array(
        z.object({
          objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
          ids: z.array(summaryIdSchema),
        }),
      )
      .optional(),
    writtenBetween: z.object({ first: summaryDateSchema, last: summaryDateSchema }).optional(),
    mayHaveBeenWritten: z
      .array(
        z.object({
          objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
          sourceIds: z.array(summaryIdSchema),
        }),
      )
      .optional(),
    // The user the run wrote as: what the target's automation made for it
    // was created as that user. Absent from a run that did not keep it, whose
    // removal reads it from the run's own records.
    runUserId: summaryIdSchema.optional(),
  }),
  // What the run's mute kept quiet, and what still ran: the sweep says it
  // with what it found, as what still ran may have made it.
  mutedAutomation: runMuteSchema
    .optional()
    // A mute that does not read is left unsaid; the run's records still go.
    .catch(undefined),
});

/** A summary a removal can take its run back from. */
export type RunSummary = z.infer<typeof runSummarySchema>;

/**
 * The summary `--remove` and `--verify` take a run back from, read from the
 * file they are given: a summary as `parseRunSummary` reads it, its ids read
 * from the part of the journal it names whenever that journal is there; or
 * the journal of a run itself, every part of it, as one run. Exported so it
 * can be tested.
 *
 * The journal is written call by call, and the summary of a run of whole
 * tables object by object: killed part way, one said 60 records written
 * while its journal held 5 400, and a removal from the summary would have
 * left 5 340 behind. Read from the journal, the summary's ids are what the
 * run wrote, and what a reconciliation found since of the calls it had under
 * way; the summary's own stand when the journal is gone.
 *
 * @param target - The org the command was told to reach: what a journal,
 *   which names its org by id, is reached by.
 */
export async function runSummaryOfFile(
  filePath: string,
  text: string,
  target: string,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<{ summary: RunSummary } | { refusal: string }> {
  const newline = text.indexOf('\n');
  const first = newline >= 0 ? text.slice(0, newline) : text;
  if (/^\{"run":/.test(first)) return runSummaryOfJournal(filePath, target, journals);
  const read = parseRunSummary(text);
  if ('refusal' in read) return read;
  const { journal, part } = read.summary;
  const kept =
    journal !== undefined && part !== undefined ? await journals.readAt(journal, part) : undefined;
  if (!kept) {
    if (!read.summary.result.remapInJournal) return read;
    const objects = (read.summary.objects ?? []).map((object) => object.objectApiName);
    if (journal === undefined || part === undefined) {
      return {
        refusal:
          'keeps the ids of its records in a journal it does not name. ' +
          journalGoneWords(target, objects),
      };
    }
    return {
      refusal:
        `keeps the ids of its records in ${journal}, which cannot be read. ` +
        journalGoneWords(target, objects),
    };
  }
  return {
    summary: {
      ...read.summary,
      result: {
        ...read.summary.result,
        remapTable: kept.remap.table,
        existingSourceIds: kept.remap.linked,
        updatedSourceIds: [],
        createdByObject: kept.remap.createdByObject,
        ...(kept.remap.withTheirRecord
          ? { withTheirRecordSourceIds: kept.remap.withTheirRecord }
          : {}),
        ...(kept.unattributed ? { unattributed: kept.unattributed } : {}),
      },
    },
  };
}

/**
 * What still takes back the records of a run whose ids were kept in a
 * journal that is gone, as the panel says it (`JOURNAL_GONE`) in the
 * command's words: the checkpoint taken before the run, or the emptying of
 * its objects — every record of them, not only the run's. It said the
 * journal could not be read, and nothing more. Exported so it can be tested.
 *
 * @param objects - The objects the run read, when its summary names them.
 */
export function journalGoneWords(target: string, objects: readonly string[] = []): string {
  const named = objects.length > 0 ? objects.join(',') : '<its objects>';
  return (
    `Its records can no longer be removed or verified from here. A checkpoint taken before ` +
    `the run takes ${target} back: ${commandOf('checkpoint')} list --org ${target} names ` +
    `them, ${commandOf('checkpoint')} rewind --org ${target} --checkpoint <id> rewinds to ` +
    `one. Without one, ${commandOf('empty')} --target ${target} --objects ${named} --dry-run ` +
    "says what emptying its objects would delete: every record of them, not only the run's."
  );
}

/** The summary of every part of the run the journal at `filePath` keeps: see `runSummaryOfFile`. */
async function runSummaryOfJournal(
  filePath: string,
  target: string,
  journals: ForgeRunJournal,
): Promise<{ summary: RunSummary } | { refusal: string }> {
  const read = await journals.readAt(filePath, 'all');
  if (!read) return { refusal: 'is not the journal of a run.' };
  const end = await journals.lastEndAt(filePath);
  // A run a killed process left has no end: its journal's last write is when it stopped.
  const recordedAt = end?.at ?? statSync(filePath).mtime.toISOString();
  const elapsed = Date.parse(recordedAt) - Date.parse(read.startedAt);
  const startedWith = read.resume?.startedWith;
  const record = read.resume?.recordId ?? startedWith?.config.recordId;
  // A clone from records names its roots, as its journal does once it read
  // them: their object, and whether a query chose them.
  const fromRecords = read.roots ?? (startedWith?.config.queryScope === 'records' ? {} : undefined);
  const rootObject =
    read.roots?.objectApiName ??
    startedWith?.graph.nodes.find((node) => node.level === 0)?.objectApiName;
  const roots =
    fromRecords && rootObject !== undefined
      ? {
          objectApiName: rootObject,
          from:
            startedWith?.config.inputMode === 'soql' || read.roots?.query !== undefined
              ? ('query' as const)
              : ('records' as const),
        }
      : undefined;
  // A clone of whole tables names the tables its graph took, each under its
  // filter; a clone of the whole org, the objects it copied.
  const wholeOrg = !record && startedWith?.config.inputMode === 'org';
  const objects =
    !record && !fromRecords && startedWith && (startedWith.config.inputMode === 'soql' || wholeOrg)
      ? startedWith.graph.nodes
          .filter((node) => node.included)
          .map(({ objectApiName }) => {
            const where = startedWith.config.objectSoqlFilters?.[objectApiName];
            return where !== undefined ? { objectApiName, where } : { objectApiName };
          })
      : undefined;
  const parsed = runSummarySchema.safeParse({
    tool: 'sandforge-clone',
    version: 1,
    source: read.resume?.sourceOrgId ?? '',
    target,
    targetOrgId: read.targetOrgId,
    record: record ?? (objects ? undefined : ''),
    ...(objects ? { objects } : {}),
    ...(wholeOrg ? { wholeOrg: true } : {}),
    ...(roots ? { roots } : {}),
    dryRun: false,
    elapsedMs: Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0,
    finishedAt: recordedAt,
    journal: filePath,
    result: {
      ...(read.roots ? { roots: { read: read.roots.ids.length } } : {}),
      remapTable: read.remap.table,
      existingSourceIds: read.remap.linked,
      updatedSourceIds: [],
      createdByObject: read.remap.createdByObject,
      // What the platform wrote with the run's records goes with them, as a
      // summary says it: said to stay, it was ten person accounts' contacts.
      ...(read.remap.withTheirRecord
        ? { withTheirRecordSourceIds: read.remap.withTheirRecord }
        : {}),
      // The user it wrote as, which the journal keeps: what the target made
      // for the run is told by it, as from a summary.
      ...(read.runUserId ? { runUserId: read.runUserId } : {}),
      ...(read.unattributed ? { unattributed: read.unattributed } : {}),
    },
  });
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.map(String).join('.') || 'the journal'}: ${issue.message}`);
    return {
      refusal: `is a journal the command cannot take a run back from: ${issues.join('; ')}.`,
    };
  }
  return { summary: parsed.data };
}

/**
 * The summary a `--json` run printed, read for a removal, or why it cannot be
 * one, said after the file's name: not JSON, not this command's, a dry run's,
 * which wrote nothing to take back, one printed before the summary said which
 * records the run created, or one whose ids or names are not what they should
 * be. Exported so it can be tested.
 */
export function parseRunSummary(text: string): { summary: RunSummary } | { refusal: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err: unknown) {
    return { refusal: `is not JSON (${err instanceof Error ? err.message : String(err)}).` };
  }
  const header = z.object({ tool: z.literal('sandforge-clone'), dryRun: z.boolean() });
  const run = header.safeParse(raw);
  if (!run.success) return { refusal: 'is not a summary sandforge clone printed with --json.' };
  if (run.data.dryRun) {
    return {
      refusal:
        'is the summary of a dry run, which wrote nothing to the target: there is nothing of it to remove.',
    };
  }
  const refused = refusalOfSummary(raw, 'sandforge-clone');
  if (refused) return { refusal: refusedSummaryWords(refused) };
  const recorded = z.object({ result: z.object({ createdByObject: z.array(z.unknown()) }) });
  if (!recorded.safeParse(raw).success) {
    return {
      refusal:
        'does not say which records the run created (createdByObject): it was printed before ' +
        'the summary said so, and the records the run created cannot be told from those the ' +
        'target already held. sandforge cleanup remains for such a run.',
    };
  }
  const parsed = runSummarySchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.map(String).join('.') || 'the summary'}: ${issue.message}`);
    return { refusal: `is not a summary a removal can read: ${issues.join('; ')}.` };
  }
  return { summary: parsed.data };
}

/**
 * What removing a run's records takes from its target, read from its summary
 * as the wizard reads a run's history entry (`forgeRunCreatedRecords`): per
 * object, the records the run created, children before their parents, the
 * last written first. A record the target held before the run — linked to,
 * matched by name, or written over by `--upsert` — is never the run's to
 * remove, whichever row maps to it. Exported so it can be tested.
 */
export function removalPlan(summary: RunSummary): ForgeRunObjectRecords[] {
  const { result } = summary;
  const plan = forgeRunCreatedRecords({
    idRemapTable: result.remapTable,
    idRemapExisting: [...result.existingSourceIds, ...result.updatedSourceIds],
    idRemapCreated: result.createdByObject,
  });
  return withUnattributed(plan, result.unattributed);
}

/**
 * What a removal leaves of what the target held before the run, said with its
 * plan and by its preview: the records the run linked to, but for those the
 * platform wrote with a record it created and those linked to a record it
 * created itself, which go with that one, and the records --upsert wrote over.
 */
function heldRecordsStayLine(summary: RunSummary): string {
  return (
    `${heldRecordsStaying(summary)} record(s) the target already held, which the run linked ` +
    'to or wrote over, stay'
  );
}

/** The records {@link heldRecordsStayLine} says stay, counted. */
function heldRecordsStaying(summary: RunSummary): number {
  return (
    forgeRunLinkedKept({
      idRemapTable: summary.result.remapTable,
      idRemapExisting: summary.result.existingSourceIds,
      idRemapCreated: summary.result.createdByObject,
      idRemapWithTheirRecord: summary.result.withTheirRecordSourceIds,
    }).length + summary.result.updatedSourceIds.length
  );
}

/**
 * What a removal is about to take, said before it deletes anything: the run
 * and the org, the records per object, and what stays — the records the target
 * already held, and, without `--include-changed`, those changed since the run.
 * Exported so it can be tested.
 */
export function removalPlanLines(
  summary: RunSummary,
  plan: readonly ForgeRunObjectRecords[],
  args: Pick<RemoveArgs, 'target' | 'includeChanged'>,
): string[] {
  const planned = plan.reduce((sum, object) => sum + object.ids.length, 0);
  const ended = summary.result.writtenBetween?.last ?? summary.finishedAt;
  return [
    `the clone of ${cloneSubjectOf(subjectOfSummary(summary))} wrote to ${args.target}${ended ? ` until ${ended}` : ''}; ` +
      `a removal deletes the ${planned} record(s) it created, children first:`,
    ...plan.map((object) => `  ${object.objectApiName}: ${object.ids.length}`),
    ...quoteCopiesLines(plan),
    heldRecordsStayLine(summary),
    args.includeChanged
      ? 'records changed since the run go too, and what was added to them since'
      : 'records changed since the run stay, as do those records added since depend on ' +
        `(${ownOptionWords('--include-changed', 'removal')} takes them)`,
  ];
}

/**
 * What a removal of one part of a run cut and taken up takes after its own
 * records, said with its plan: what an earlier removal of another part left,
 * per part and object. Nothing when there is none. Exported so it can be
 * tested.
 */
export function partsLeftLines(
  left: ReadonlyArray<{ part: Pick<RunPart, 'part'>; plan: readonly ForgeRunObjectRecords[] }>,
): string[] {
  return left.flatMap(({ part, plan }) => [
    `then the ${idsOf(plan).length} record(s) of the run's part ${part.part} (its summary's ` +
      '"part") an earlier --remove of that part left, once these are gone:',
    ...plan.map((object) => `  ${object.objectApiName}: ${object.ids.length}`),
  ]);
}

/**
 * What a plan says, before anything is read, of the lines the platform copies
 * when a run creates a quote and lines under it, or under its opportunity:
 * set as the quote its opportunity syncs, the quote gets a copy of each line
 * item the run inserts, which the run's id map does not hold. The removal
 * reads them as it begins and takes them with the run's own lines, counted
 * apart (`platformCopiesWords`); `--preview` counts them. Nothing for a plan
 * without a quote and its lines. Exported so it can be tested.
 */
export function quoteCopiesLines(plan: readonly ForgeRunObjectRecords[]): string[] {
  const objects = new Set(plan.filter((o) => o.ids.length > 0).map((o) => o.objectApiName));
  const lines = objects.has('QuoteLineItem') || objects.has('OpportunityLineItem');
  if (!objects.has('Quote') || !lines) return [];
  return [
    '  and the lines the platform copied between a quote the run synced and its opportunity, ' +
      'read as the removal begins and counted apart (--preview counts them)',
  ];
}

/**
 * Of an object's records, those the platform copied as the run wrote — the
 * lines of a quote the run synced with its opportunity, which the id map does
 * not hold —, said beside its counts: a plan of 2 quote lines once ended in
 * 4 deleted of 4, and nothing said where the other 2 came from. Of the
 * duplicate record sets the target's duplicate rules made of the run's
 * records, which the run never wrote, said so. Empty when there were none.
 * Exported so it can be tested.
 */
export function platformCopiesWords(object: {
  objectApiName?: string;
  planned: number;
  platformCopies?: number;
}): string {
  const copies = object.platformCopies ?? 0;
  if (copies <= 0) return '';
  const wrote = object.planned - copies;
  if (object.objectApiName === DUPLICATE_SET_OBJECT) {
    return (
      ` (${wrote > 0 ? `${wrote} the run wrote, and ` : ''}${copies} the target's duplicate ` +
      "rules made of the run's records)"
    );
  }
  return (
    ` (${wrote} the run wrote, and ${copies} the platform copied between the ` +
    'quote the run synced and its opportunity)'
  );
}

/**
 * What a removal took along that was not the run's, said under its object's
 * counts: the records added or changed since that the org deleted with the
 * ones the removal deleted, as a removal including changes asks. Taken unsaid,
 * a contact made by hand under an account of a Frozen load went with the
 * account, and the removal said "Contact: 4 deleted of 4", the load's four.
 * So is what came with the run's records that it did not write, made by the
 * platform or the target's automation as it wrote: the contact a trigger
 * made with an account of a load, unsaid, went with the account the same
 * way. Empty when it took none. Exported so it can be tested.
 *
 * @param of - What the removal takes back, as the command calls it.
 */
export function tookAlongLines(
  object: Pick<ForgeUndoObjectResult, 'tookAlong' | 'cameAlong'>,
  of: 'run' | 'load' = 'run',
): string[] {
  const taken = object.tookAlong;
  const came = object.cameAlong;
  return [
    ...(taken && taken.count > 0
      ? [
          `      took along ${taken.count} record(s) that were not the ${of}'s, added or changed ` +
            `since it: ${taken.objects.join(', ')}`,
        ]
      : []),
    ...(came && came.count > 0
      ? [
          `      took along ${came.count} record(s) the ${of} did not write that came with its ` +
            `records, made as it wrote: ${came.objects.join(', ')}`,
        ]
      : []),
  ];
}

/** What became of one object's records in a removal: the counts that are not zero. */
function removalCounts(object: ForgeUndoObjectResult): string {
  return [
    object.deleted > 0 ? `${object.deleted} deleted` : '',
    object.alreadyGone > 0 ? `${object.alreadyGone} already gone` : '',
    (object.notVisible ?? 0) > 0
      ? `${object.notVisible} not visible to this user (neither found nor in the recycle bin)`
      : '',
    object.keptChanged > 0 ? `${object.keptChanged} kept, changed since the run` : '',
    object.keptDependents > 0
      ? `${object.keptDependents} kept for records that stay` +
        (object.heldBy.length > 0 ? ` (${object.heldBy.join(', ')})` : '')
      : '',
    object.refused > 0 ? `${object.refused} refused` : '',
    (object.notReached ?? 0) > 0 ? `${object.notReached} not reached` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * The files attached to an object's records the removal deleted, which stay in
 * the org: the run did not create them, and the removal leaves them there.
 */
function filesLeftLine(files: ForgeRemovalFilesLeft): string {
  const more = files.count > files.names.length ? ', …' : '';
  return (
    `${files.count} file(s) attached to them stay in the org, as the run did not create them: ` +
    `${files.names.join(', ')}${more}`
  );
}

/**
 * What a removal did, as the Frozen command says it: how it ended, then per
 * object what became of its records — deleted, already gone, kept as changed
 * since the run, kept for the records that stay and which, refused — with the
 * org's words and the files left in the org, and the objects that go with
 * their parent unchecked. Exported so it can be tested.
 */
export function removalLines(
  status: ForgeUndoStatus,
  objects: readonly ForgeUndoObjectResult[],
  mayHaveBeenWritten = 0,
): string[] {
  const unchecked = [...new Set(objects.flatMap((o) => o.unchecked))];
  return [
    `removal: ${status.toUpperCase()}`,
    ...objects.flatMap((o) => [
      `  ${o.objectApiName}: ${removalCounts(o) || 'nothing'} of ${o.planned}${platformCopiesWords(o)}`,
      ...tookAlongLines(o),
      ...o.reasons.map((reason) => `      ${reason}`),
      ...(o.filesLeft && o.filesLeft.count > 0 ? [`      ${filesLeftLine(o.filesLeft)}`] : []),
    ]),
    ...(unchecked.length > 0
      ? [`not checked, deleted with their parent: ${unchecked.join(', ')}`]
      : []),
    // Records a call of the run may have written before its answer was lost:
    // no id of theirs is known, and nothing here reaches them.
    ...(mayHaveBeenWritten > 0
      ? [
          `not reachable: ${mayHaveBeenWritten} record(s) a call of the run may have written ` +
            'before its answer was lost may be in the org, under ids the run never learned',
        ]
      : []),
  ];
}

/** What a sweep could not tell of the target's automation, said in a line or two. */
function sweepGapLines(listing: Pick<ForgeSweepListing, 'automationGaps'>): string[] {
  const gaps = listing.automationGaps;
  if (!gaps) return [];
  return [
    ...(gaps.error
      ? [
          `  the target's automation could not all be read (${gaps.error}): what it creates may be missed`,
        ]
      : []),
    ...(gaps.flowsNotRead > 0
      ? [
          `  ${gaps.flowsNotRead} flow(s) on the run's objects not read: what they create is not looked at`,
        ]
      : []),
    ...(gaps.triggers > 0
      ? [
          `  ${gaps.triggers} Apex trigger(s) on the run's objects: what they create no metadata says`,
        ]
      : []),
  ];
}

/** What a sweep could not look at, and the hand work that refuses it. */
function sweepNoteLines(listing: Pick<ForgeSweepListing, 'unread' | 'handWork'>): string[] {
  return [
    ...listing.unread.map((unread) => `  not looked at: ${unread.objectApiName}: ${unread.reason}`),
    ...listing.handWork.map(
      (count) =>
        `  created by the run's user in the window, where neither the run nor its automation writes: ` +
        `${count.objectApiName}: ${count.count} (left)`,
    ),
  ];
}

/** Objects named in one line at most; the rest are counted. */
const OBJECTS_NAMED = 10;

/**
 * Why a run is refused past `--max-total`, and what narrows it: the options of
 * this script's line. Relayed by a command that takes none of them — the MCP
 * server's `clone_record`, an environment's apply, which gives each clone its
 * dry run's count — they are this script's own: told "raise --max-total", an
 * agent had no parameter to raise it with. Relayed by a command that holds
 * the run to the count of its plan (`relayHoldsToItsPlan`), which sets the
 * ceiling itself, it is said as that command holds it: an environment's dry
 * run by the resource's `maxTotal`, a run by the count its plan gave, past
 * which a source that grew since is refused. Told "raise its --max-total",
 * the reader of an apply had nothing to raise. Exported so it can be tested.
 *
 * @param dryRun - Whether the run is a dry run, which an environment holds to its file's ceiling.
 */
export function maxTotalRefusal(rows: number, max: number, dryRun = false): string {
  if (relayTakes('--max-total')) {
    return (
      `The run would write ${rows} records, more than --max-total ${max}: narrow the clone ` +
      '(--max, --exclude-object, --filter), or raise --max-total.'
    );
  }
  if (relayHoldsToItsPlan()) {
    return dryRun && relayedByAnEnvironment()
      ? `The run would write ${rows} records, more than the ${max} the resource's maxTotal ` +
          'holds it to: narrow the resource in the file, or raise its maxTotal.'
      : `The run would write ${rows} records, more than the ${max} its plan counted: the ` +
          'source holds more records than when it was planned. Plan again.';
  }
  return (
    `The run would write ${rows} records, more than the ${max} ` +
    `${ownOptionWords('--max-total')} holds it to: narrow the clone with this script's own ` +
    '--max, --exclude-object or --filter, or raise its --max-total.'
  );
}

/**
 * An option of a sweep, as a line names it to whoever reads it: the option
 * itself on this script's own output, or relayed by a command that takes it
 * (`sandforge-env destroy`, its `--sweep`); relayed by a command whose line
 * does not take it (an apply of `sandforge-env`, the MCP server's
 * `run_remove`), this script's own removal given it. Exported so it can be
 * tested.
 */
export function sweepOptionWords(option: string): string {
  if (relayTakes(option)) return option;
  const sweep = option === '--sweep-list' || option === '--sweep' ? '' : '--sweep ';
  return `this script's own removal with ${sweep}${option}`;
}

/**
 * What takes what a sweep kept, as a line says it: the option, or, relayed
 * by `sandforge-env`, which keeps what came late and what is tied to nothing,
 * that it keeps them and what takes them.
 */
function takenByWords(option: string): string {
  const by = relayedBy();
  return by === undefined
    ? `${option} takes them`
    : `${by} keeps them; ${sweepOptionWords(option)} takes them`;
}

/** `names`, the first {@link OBJECTS_NAMED} of them, and how many more. */
function someOf(names: readonly string[]): string {
  const more = names.length - OBJECTS_NAMED;
  return `${names.slice(0, OBJECTS_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Records per object, as a line says them: `Task: 2, Asset: 1`. */
function countsOfObjects(counts: readonly ForgeRemovalLeftCount[]): string {
  return counts.map((count) => `${count.objectApiName}: ${count.count}`).join(', ');
}

/**
 * What of one object's records falls in each class of a sweep, in words.
 * What changed since the run is said changed since the run: "by someone
 * else" was said of a task the run's own user had changed.
 */
function classWords(classes: ForgeSweepClasses, take: SweepClassArgs): string {
  const changed = classes.changed ?? 0;
  return [
    classes.made > 0
      ? `${classes.made} made for the run` +
        ((classes.sameSave ?? 0) > 0 ? ` (${classes.sameSave} in the same save)` : '')
      : '',
    classes.madeOver > 0 ? `${classes.madeOver} under records the run wrote over` : '',
    classes.late > 0 ? `${classes.late} late` : '',
    classes.untied > 0 ? `${classes.untied} tied to nothing of the run` : '',
    changed > 0
      ? `${changed} of them changed since the run${take.includeChanged === true ? '' : ', kept'}`
      : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** The classes of a sweep, as `ForgeSweepClasses` counts them. */
type SweepClassName = keyof NonNullable<ForgeSweepClasses['changedIn']>;

/**
 * Of one object's records in `name`, those a sweep that takes the class
 * deletes: all but what changed since the run, unless it includes what
 * changed, which it keeps.
 */
function goingIn(classes: ForgeSweepClasses, name: SweepClassName, take: SweepClassArgs): number {
  return classes[name] - (take.includeChanged === true ? 0 : (classes.changedIn?.[name] ?? 0));
}

/**
 * What a sweep takes of what it found, as it is asked: what is made for the
 * run, what came late with `--sweep-late`, what is tied to nothing with
 * `--sweep-untied` unless that is refused; of each, what changed since the
 * run only with `--include-changed`. A reload's list said "would delete 31"
 * of 31 tasks, and the reload kept the one changed since.
 */
function takenOf(listing: ForgeSweepListing, take: SweepClassArgs): number {
  const untiedTaken = take.sweepUntied === true && listing.untied?.refusal === undefined;
  return listing.found.reduce((sum, object) => {
    const classes = object.classes;
    // An object past the bound has no class, and none of its records goes.
    if (!classes) return sum;
    return (
      sum +
      goingIn(classes, 'made', take) +
      goingIn(classes, 'madeOver', take) +
      (take.sweepLate === true ? goingIn(classes, 'late', take) : 0) +
      (untiedTaken ? goingIn(classes, 'untied', take) : 0)
    );
  }, 0);
}

/**
 * Per object, what a class a list read before a sweep is asked to take would
 * delete: what changed since the run in it stays, unless it is included.
 */
function goingOfClass(
  listing: ForgeSweepListing,
  name: 'late' | 'untied',
  counts: readonly ForgeRemovalLeftCount[],
  take: SweepClassArgs,
): ForgeRemovalLeftCount[] {
  return counts.flatMap((count) => {
    const classes = listing.found.find(
      (object) => object.objectApiName === count.objectApiName,
    )?.classes;
    const going = classes ? Math.min(count.count, goingIn(classes, name, take)) : count.count;
    return going > 0 ? [{ objectApiName: count.objectApiName, count: going }] : [];
  });
}

/**
 * What a sweep lists and keeps, said with what it takes: what came late, what
 * is tied to nothing — and why taking it is refused, when it is —, the objects
 * past the most it looks at, what the run's mute kept quiet and what still ran,
 * and, to whoever reads the list before a sweep, what it cannot tell from the
 * automation's (`handWorkTakenLines`). A list read before a sweep asked to
 * take what came late or is tied to nothing (`--sweep-list --sweep-late`)
 * says what each would take, of what it already counted it would delete:
 * said as "it would delete too", the one late item of a replay read as two.
 *
 * @param before - Whether the list is read before a sweep, not as one begins.
 */
function sweepClassLines(
  listing: ForgeSweepListing,
  take: SweepClassArgs,
  before: boolean,
): string[] {
  const lines: string[] = [];
  const late = listing.late ?? [];
  if (late.length > 0 && take.sweepLate !== true) {
    lines.push(
      `kept, made late — tied to the run but created more than a minute after the record it ` +
        `hangs from, or by the org's Automated Process user: ${countsOfObjects(late)} ` +
        `(${takenByWords('--sweep-late')})`,
    );
  } else if (before && take.sweepLate === true) {
    const going = goingOfClass(listing, 'late', late, take);
    lines.push(
      `of what it would delete, made late, which --sweep-late takes: ` +
        (going.length > 0 ? countsOfObjects(going) : late.length > 0 ? 'none' : 'none found'),
    );
  }
  const untied = listing.untied;
  if (untied && untied.objects.length > 0) {
    if (untied.refusal !== undefined) {
      lines.push(
        `kept, tied to nothing of the run: ${countsOfObjects(untied.objects)} — ` +
          `--sweep-untied is refused: ${untied.refusal}`,
      );
    } else if (take.sweepUntied !== true) {
      lines.push(
        `kept, created as the run's user in its window but tied to nothing of it: ` +
          `${countsOfObjects(untied.objects)} (${takenByWords('--sweep-untied')})`,
      );
    } else if (before) {
      const going = goingOfClass(listing, 'untied', untied.objects, take);
      lines.push(
        `of what it would delete, tied to nothing of the run, which --sweep-untied takes: ` +
          (going.length > 0 ? countsOfObjects(going) : 'none'),
      );
    }
  } else if (before && take.sweepUntied === true) {
    lines.push(
      untied?.refusal !== undefined
        ? `with --sweep-untied, it would delete nothing tied to nothing of the run: ` +
            `--sweep-untied is refused: ${untied.refusal}`
        : 'of what it would delete, tied to nothing of the run, which --sweep-untied takes: ' +
            'none found',
    );
  }
  if (listing.notLooked && listing.notLooked.length > 0) {
    lines.push(
      `not looked at, past the ${SWEEP_LOOK_BOUND} objects a sweep counts: ` +
        someOf(listing.notLooked),
    );
  }
  if (listing.muted) {
    const { silenced, stillRan } = listing.muted;
    lines.push(
      `the run's mute kept ${silenced.length} automation(s) quiet; ` +
        (stillRan.length > 0
          ? `what still ran may have made what is listed: ${someOf(
              stillRan.map((entry) => `${entry.name} (${entry.objectApiName})`),
            )}`
          : 'nothing of what the run fired still ran'),
    );
  }
  if (before) lines.push(...handWorkTakenLines(listing, take));
  return lines;
}

/**
 * What a sweep cannot tell from the automation's among what it would take,
 * said to whoever reads its list before it: a record made by hand as the
 * run's user where the automation makes them — under the run's records within
 * a minute of them, within a quarter of an hour with `--sweep-late`, anywhere
 * in the window with `--sweep-untied` — and one changed by hand before the
 * run's last write, which reads as unchanged. Run for real on the trap org, a
 * reload's list with --sweep-untied said none of it, and counted among what
 * it deletes a task the load's user had edited. Nothing when it takes none of
 * those classes.
 */
function handWorkTakenLines(listing: ForgeSweepListing, take: SweepClassArgs): string[] {
  // An object past the most a sweep counts is not swept: the page says
  // nothing of it either.
  const holds = (name: 'made' | 'madeOver' | 'late' | 'untied'): boolean =>
    listing.found.some((object) => !object.overBound && (object.classes?.[name] ?? 0) > 0);
  const made = holds('made') || holds('madeOver');
  const where = [
    made ? MADE_WHERE : '',
    // Said alone, what came late names the records it is made under.
    take.sweepLate === true && holds('late')
      ? `under ${made ? 'them' : "the run's records"} within a quarter of an hour with --sweep-late`
      : '',
    take.sweepUntied === true && listing.untied?.refusal === undefined && holds('untied')
      ? "anywhere in the run's window with --sweep-untied"
      : '',
  ].filter(Boolean);
  if (where.length === 0) return [];
  return [
    `${handWorkWords(`${where.join(', or ')}${where.length > 1 ? ',' : ''}`)}: check the ` +
      'names before a --sweep',
  ];
}

/** Where a sweep takes what the target's automation made for the run, asked nothing more. */
const MADE_WHERE = "under the run's records within a minute of them";

/**
 * What a sweep cannot tell from the automation's work among what it takes,
 * in words: said by the list read before a sweep (`handWorkTakenLines`), and
 * by a removal whose advice is a sweep (`automationHeldLines`).
 *
 * @param where - Where the sweep takes what it takes: {@link MADE_WHERE}, and
 *   what more it is asked to take.
 */
function handWorkWords(where: string): string {
  return (
    `a record made by hand as the run's user ${where} reads as the automation's, and one ` +
    "changed by hand before the run's last write as unchanged"
  );
}

/**
 * What a sweep would delete, said before anything is: the window and the
 * objects looked at, per object the records found with a few of their names
 * — names, never ids — and how many fall in each class; what it lists and
 * keeps, and why; what could not be looked at, and why the
 * sweep would be refused. Exported so it can be tested.
 *
 * @param take - What the removal asks the sweep to take beside what is made
 *   for the run (`--sweep-late`, `--sweep-untied`), said as the sweep begins;
 *   absent, the list is read before one.
 * @param before - Whether the list is read before a sweep: by default, when
 *   nothing is asked of it. A `--sweep-list` asked what came late or is tied
 *   to nothing is read before one, and counts and names what each would take.
 */
export function sweepListingLines(
  listing: ForgeSweepListing,
  target: string,
  take?: SweepClassArgs,
  before = take === undefined,
): string[] {
  const found = takenOf(listing, take ?? {});
  // The counts under it are of what it found: 4 tasks listed under "it would
  // delete 2 record(s)" read as 4 going, when 2 were late and stayed.
  const all = listing.found.reduce((sum, object) => sum + object.count, 0);
  const atLeast = listing.found.some((object) => object.overBound) ? ' or more' : '';
  return [
    listing.window
      ? `a sweep looks in ${target} for what the run's user created from ${listing.window.from} ` +
        `to ${listing.window.to} that the run's id map does not hold, in: ${someOf(listing.looked)}`
      : `a sweep of ${target} cannot tell the window the run wrote in`,
    ...(listing.found.length > 0
      ? [
          `it found ${all}${atLeast} record(s) and would delete ` +
            (found > 0 ? `${found} of them, children first` : 'none of them') +
            '; per object, all it found:',
          ...listing.found.map(
            (object) =>
              `  ${object.objectApiName}: ${object.count}` +
              (object.overBound ? ' or more (over the bound: none would be deleted)' : '') +
              (object.classes ? ` — ${classWords(object.classes, take ?? {})}` : '') +
              (object.names.length > 0
                ? ` (${object.names.join(', ')}${object.count > object.names.length ? ', …' : ''})`
                : ''),
          ),
        ]
      : listing.window
        ? ['it finds nothing to delete']
        : []),
    ...sweepClassLines(listing, take ?? {}, before),
    ...sweepGapLines(listing),
    ...sweepNoteLines(listing),
    ...(listing.refusal ? [`sweep refused: ${listing.refusal}`] : []),
  ];
}

/**
 * The listing of a sweep whose command said nothing of it yet: one that takes
 * nothing asks nothing (`SweepOptions.approve`), and a `--sweep` that kept all
 * it found, late or tied to nothing, did not say so. Undefined once it was
 * said, for a sweep stopped before it read, and for one refused, whose result
 * says why. Exported so it can be tested.
 *
 * @param said - What the sweep's question said, when it asked one.
 */
export function sweepUnsaid(
  parts: Pick<SweepParts, 'listing'> | undefined,
  said: ForgeSweepListing | undefined,
): ForgeSweepListing | undefined {
  const listing = parts?.listing;
  return said === undefined && listing?.refusal === undefined ? listing : undefined;
}

/**
 * Why a removal that kept records of the run for records hanging from them
 * kept them, when those records are likely the target's automation's —
 * created under the run's records during the run, as its user, and changed
 * since by no one else (`ForgeUndoObjectResult.heldByAutomation`) —, and
 * what takes them. Its one advice was `--include-changed`, which takes a
 * colleague's work too. Nothing when no record was so kept. Exported so it
 * can be tested.
 *
 * A removal whose run the target can no longer date — its summary built from
 * its journal, whose records that dated it this removal deleted, or one that
 * never said when it wrote — offers no sweep: a sweep of it is refused, for
 * want of the window to look in. Live, the removal of a run's journal said
 * "--sweep takes them first" of a contact role made by hand between its two
 * parts, and `--sweep-list` of the same journal was refused.
 *
 * What holds them is said as the org dated it: a record created after the
 * last write of the run, or of its part that wrote them, is the automation
 * run late or a person working as the run's user, never "during the run". A
 * sweep it offers is said with what that sweep takes that may not be the
 * run's, in the words of the list read before one (`handWorkWords`): live, a
 * cut part's removal offered `--sweep` for a contact role made by hand five
 * seconds after the part, which that sweep would have deleted. The records
 * of another part of the run, which an earlier removal of that part left and
 * this one took up (`part`), are its sweep's to take, never this summary's:
 * live, the resume's removal said "--sweep takes them first" of the cut
 * part's records, and its own sweep, looking in the resume's window, found
 * nothing.
 *
 * What a sweep does with them is said as it does it: one that hangs from a
 * record of the run through a relationship the org deletes along is not
 * deleted first, it holds that record no more, and goes with it as the
 * removal deletes it (`heldByAutomationAlong`). Live, a removal said
 * "--sweep takes them first" of a contact role made by hand under the run's
 * contact, which went with the contact.
 *
 * @param asked - Whether the removal had a sweep: what it left of them, it
 *   left for a reason its listing says; whether a sweep could not tell the
 *   window the run wrote in now (`windowUntold`); whether the run was cut and
 *   taken up (`inParts`); and, for the records of another part than the
 *   summary's, that part (`part`).
 */
export function automationHeldLines(
  objects: ReadonlyArray<
    Pick<
      ForgeUndoObjectResult,
      | 'heldByAutomation'
      | 'heldByAutomationAfterRun'
      | 'heldByAutomationAlong'
      | 'automationHolders'
    >
  >,
  asked: { sweep?: boolean; windowUntold?: boolean; inParts?: boolean; part?: number },
): string[] {
  const held = objects.reduce((sum, object) => sum + (object.heldByAutomation ?? 0), 0);
  if (held === 0) return [];
  const after = Math.min(
    held,
    objects.reduce((sum, object) => sum + (object.heldByAutomationAfterRun ?? 0), 0),
  );
  const along = Math.min(
    held,
    objects.reduce((sum, object) => sum + (object.heldByAutomationAlong ?? 0), 0),
  );
  const takes = sweepTakesWords(held, along);
  const holders = [...new Set(objects.flatMap((object) => object.automationHolders ?? []))];
  const named = holders.length > 0 ? ` (${someOf(holders)})` : '';
  const by = `likely by the target's automation${named}`;
  const byHand =
    'delete them by hand, then remove the run again; ' +
    `${ownOptionWords('--preview', 'removal')} says what of it their delete leaves changed ` +
    `since, which ${ownOptionWords('--include-changed', 'removal')} takes`;
  if (asked.part === undefined && asked.sweep !== true && asked.windowUntold === true) {
    return [
      `${held} record(s) of the run kept for records created under them as its user, within a ` +
        `minute of them, ${by}: a sweep cannot take them, as it cannot tell the window the run ` +
        `wrote in now — ${byHand}`,
    ];
  }
  const end =
    asked.part !== undefined
      ? "that part's last write"
      : asked.inParts === true
        ? "the last write of the run's part that wrote them"
        : "the run's last write";
  const when =
    after === 0
      ? 'during the run, as its user'
      : after === held
        ? `as its user after ${end}, within a minute of them`
        : `as its user during the run or, under ${after} of them, after ${end}, within a ` +
          'minute of them';
  const whose =
    asked.part === undefined
      ? 'of the run'
      : `of the run's part ${asked.part} (its summary's "part")`;
  const what =
    `${held} record(s) ${whose} kept for records created under them ${when}, ` +
    (after === 0 ? by : `by the target's automation or by hand${named}`);
  const handWork = handWorkWords(MADE_WHERE);
  if (asked.part !== undefined) {
    const ofPart = (option: string): string =>
      `${relayedBy() === undefined ? '--remove' : "this script's own removal"} of part ` +
      `${asked.part}'s summary with ${option}`;
    return [
      `${what}: ` +
        (asked.sweep === true
          ? "this removal's sweep looked in its own part's window alone, and did not see them; "
          : "a sweep of this summary looks in its own part's window alone, and leaves them; ") +
        `${ofPart('--sweep')} ${takes} (${ofPart('--sweep-list')} shows them; ` +
        `${handWork}: check the names before it), or ${byHand}`,
    ];
  }
  return [
    asked.sweep === true
      ? `${what}: the sweep left them — ${sweepOptionWords('--sweep-list')} says why; ` +
        `${sweepOptionWords('--sweep-late')} takes those it lists as late, ` +
        `${ownOptionWords('--include-changed', 'removal')} those changed after the run's last write`
      : `${what}: ${sweepOptionWords('--sweep')} ${takes} ` +
        `(${sweepOptionWords('--sweep-list')} shows them); ${handWork}: check the names before ` +
        (relayTakes('--sweep') ? 'a --sweep' : sweepOptionWords('--sweep')),
  ];
}

/**
 * What a sweep does with what holds `held` records of the run, `along` of
 * them held only by records that hang from them through a relationship the
 * org deletes along: it deletes the others first; those, it lets go with the
 * records they hang from, which then hold nothing back.
 */
function sweepTakesWords(held: number, along: number): string {
  const withThem = 'the removal deletes those, and the org takes them along';
  if (along <= 0) return 'takes them first';
  if (along >= held) return `takes them with the run's records they hang from: ${withThem}`;
  return (
    `takes them first, but for those under ${along} of the run's records, which go with ` +
    `them: ${withThem}`
  );
}

/** What a sweep's result calls each class of what it left. */
const SWEEP_LEFT_WORDS: Readonly<Record<ForgeSweepLeftClass['class'], string>> = {
  late: 'made late',
  untied: 'tied to nothing of the run',
};

/**
 * What a sweep found and left, by class, with the option that takes each or
 * why that option takes nothing: its status stays what it did to what it was
 * asked to take, and a `success` with five tasks left said so only in the line
 * before the first delete.
 */
function sweepLeftLines(left: readonly ForgeSweepLeftClass[]): string[] {
  return left.map(({ class: kept, objects, option, refusal }) => {
    const what = `  left, ${SWEEP_LEFT_WORDS[kept]}: ${countsOfObjects(objects)}`;
    return refusal !== undefined
      ? `${what} — ${option} is refused: ${refusal}`
      : `${what} (${takenByWords(option)})`;
  });
}

/**
 * What a sweep did: how it ended, per object what became of the records it
 * found — deleted, and of those, what waited for the run's records; already
 * gone, and of those, what went with the run's records it left to go along
 * with them; kept as changed since the run, or for records that stay under
 * them; refused with the org's words — what it found and left, by class, what
 * it could not look at, and why it was refused when it was. Exported so it
 * can be tested.
 */
export function sweepLines(result: ForgeSweepResult): string[] {
  return [
    `sweep: ${result.status.toUpperCase()}`,
    ...result.objects.flatMap((object) => {
      const after = object.afterRemoval ?? 0;
      // Of those, what hung from a record of the run the org did not take
      // along: no record of the run pointed at them.
      const under = Math.min(object.afterRemovalUnder ?? 0, after);
      const along = object.withRemoval ?? 0;
      const afterWords = [
        after - under > 0
          ? `${after - under} once the records of the run that point at them were gone`
          : '',
        under > 0
          ? `${under} once the removal was through: the org had not taken them along with the ` +
            'records of the run they hung from'
          : '',
      ].filter(Boolean);
      const counts = [
        object.deleted > 0
          ? `${object.deleted} deleted` +
            (afterWords.length > 0 ? ` (${afterWords.join('; ')})` : '')
          : '',
        object.alreadyGone > 0
          ? `${object.alreadyGone} already gone` +
            (along > 0
              ? ` (${along} with the records of the run they hung from, as the removal ` +
                'deleted those: the org took them along)'
              : '')
          : '',
        object.keptChanged > 0 ? `${object.keptChanged} kept, changed since the run` : '',
        (object.keptDependents ?? 0) > 0
          ? `${object.keptDependents} kept for records that stay` +
            ((object.heldBy ?? []).length > 0 ? ` (${(object.heldBy ?? []).join(', ')})` : '')
          : '',
        object.refused > 0 ? `${object.refused} refused` : '',
      ]
        .filter(Boolean)
        .join(', ');
      return [
        `  ${object.objectApiName}: ${counts || 'nothing'} of ${object.found}`,
        ...object.reasons.map((reason) => `      ${reason}`),
      ];
    }),
    ...sweepLeftLines(result.left ?? []),
    // Kept, then read back gone once the run's records were: never left.
    ...(result.goneAlong ?? []).map(
      ({ class: kept, objects }) =>
        `  ${SWEEP_LEFT_WORDS[kept]}, no longer in the org once the records of the run were ` +
        `gone: ${countsOfObjects(objects)}`,
    ),
    ...sweepGapLines(result),
    ...sweepNoteLines(result),
    ...(result.refusal ? [`  ${result.refusal}`] : []),
  ];
}

/**
 * Of a run cut and taken up, the records its journal names of the parts other
 * than the summary's, by target id: what each created, and what each linked
 * to. A sweep of one part's summary leaves them, as the run's own: the
 * removal of each part takes its records. Live, a resume that wrote 51 s
 * after the cut part's opportunity had its lines, quote and prices listed by
 * the cut part's --sweep-list as made for the run, to delete, and listed as
 * made late, which --sweep-late takes, when it wrote later; that part's
 * removal said they went with the resume's. Empty for a run of one part and
 * for the journal itself. Exported so it can be tested.
 */
export function otherPartIdsOf(run: Pick<RunInParts, 'parts' | 'part'> | undefined): string[] {
  return partsBeside(run).flatMap((other) => [...idsOf(other.created), ...other.linked]);
}

/** Of a run cut and taken up, its parts other than the summary's; none for the journal itself. */
function partsBeside(run: Pick<RunInParts, 'parts' | 'part'> | undefined): RunPart[] {
  const part = run?.part;
  return part === undefined ? [] : (run?.parts ?? []).filter((other) => other.part !== part);
}

/**
 * What a sweep of one part's summary says it leaves of the run's other parts
 * (`otherPartIdsOf`): each part with records left — with what the sweep found
 * pointing at them (`ForgeSweepListing.otherParts`) — and what takes them:
 * the removal of that part's summary, or of this one once its own are gone,
 * for a part an earlier removal was asked for and left (`partsLeft`).
 * Exported so it can be tested.
 */
export function otherPartsSweepLines(
  run: Pick<RunInParts, 'parts' | 'part' | 'earlier'> | undefined,
  listing?: Pick<ForgeSweepListing, 'otherParts'>,
): string[] {
  const asked = new Set(run?.earlier?.partsRemoved ?? []);
  return partsBeside(run).flatMap((other) => {
    const hanging = (listing?.otherParts ?? [])
      .filter(({ part }) => part === other.part)
      .flatMap(({ objects }) => objects)
      .reduce((sum, object) => sum + object.count, 0);
    const left = idsOf(stillLeft(other.created, run?.earlier?.removalLeft)).length + hanging;
    if (left === 0) return [];
    return [
      `a sweep of this summary leaves the ${left} record(s) of the run's part ${other.part} ` +
        `(its summary's "part"), the run's own, never the target's automation's: ` +
        (asked.has(other.part)
          ? 'an earlier --remove of that part left them, which the removal of this summary ' +
            'takes up once its own records are gone'
          : "--remove of that part's summary takes them"),
    ];
  });
}

/**
 * What a sweep of a summary's run is told of it: when the target dated its
 * writes, what it created, every record its id map holds — written, linked
 * to, matched or written over — the user it kept it wrote as, and what the
 * target's automation creates as the run's objects are written, read now;
 * and what ties a record to the run (`SweepTies`), so that the sweep takes
 * only what is tied to it. Of a run cut and taken up (`ofTheRun`), its id map
 * is every part's (`otherPartIdsOf`), and what points at a record another
 * part created is that part's (`SweepInput.otherParts`). Exported so it can
 * be tested.
 */
export async function cliSweepInput(
  conn: Connection,
  target: string,
  summary: RunSummary,
  created: readonly ForgeRunObjectRecords[],
  ties: SweepTies,
  {
    signal,
    ofTheRun,
    user,
    automation: read,
  }: {
    signal?: AbortSignal;
    ofTheRun?: Pick<RunInParts, 'parts' | 'part'>;
    /** The user `--sweep-user` names: the run's when its summary keeps none. */
    user?: string;
    /** What the target runs on the run's objects, read already: the run's gate's, read again otherwise. */
    automation?: ForgeTargetAutomation;
  } = {},
): Promise<SweepInput> {
  let automation: ForgeTargetAutomation | { error: string };
  try {
    automation =
      read ??
      (await targetAutomationReader(conn).read(
        target,
        created.map((object) => object.objectApiName),
      ));
  } catch (err: unknown) {
    automation = { error: extractErrorMessage(err) };
  }
  const runUserId = summary.result.runUserId ?? user;
  const otherParts = partsBeside(ofTheRun).map(({ part, created: theirs }) => ({
    part,
    created: theirs,
  }));
  return {
    writtenBetween: summary.result.writtenBetween,
    created,
    remap: new Set(
      [...Object.values(summary.result.remapTable), ...otherPartIdsOf(ofTheRun)].map((id) =>
        id.slice(0, 15),
      ),
    ),
    ...(otherParts.length > 0 ? { otherParts } : {}),
    automation: sweepAutomationOf(automation),
    ...(runUserId ? { runUserId } : {}),
    ties,
    ...(signal ? { signal } : {}),
  };
}

// ─── What a removal's sweep is told of the run, and what it says ─────────────

/** The flags that have a sweep take more of what it lists, each only beside `--sweep`. */
export const SWEEP_CLASS_FLAGS: readonly string[] = ['--sweep-late', '--sweep-untied'];

/** What a removal's command line asks its sweep to take beside what is tied to the run. */
export interface SweepClassArgs {
  /** Take too what the sweep lists as made late (`--sweep-late`). */
  sweepLate?: true;
  /** Take too what it lists as tied to nothing of the run (`--sweep-untied`), unless that is refused. */
  sweepUntied?: true;
  /**
   * Take too, of what it takes, what changed since the run
   * (`--include-changed`): kept otherwise, and counted so by its list.
   */
  includeChanged?: boolean;
}

/**
 * `--sweep-late` and `--sweep-untied` as a removal's command line gives
 * them, or why they cannot be read: each takes more of what the sweep lists,
 * and a removal without `--sweep` takes none of it. Read without it, a CI
 * line that meant to take what came late would have taken nothing, and said
 * so nowhere. Beside `--sweep-list`, the list says what each would take: it
 * refused them, and could not show what a `--sweep --sweep-untied` would
 * delete. Exported so it can be tested.
 */
export function sweepClassArgsOf(args: readonly string[]): SweepClassArgs | { refusal: string } {
  const given = SWEEP_CLASS_FLAGS.filter((flag) => args.includes(flag));
  if (given.length > 0 && !args.includes('--sweep') && !args.includes('--sweep-list')) {
    return {
      refusal:
        `${given.join(' and ')} ${given.length === 1 ? 'takes' : 'take'} more of what --sweep ` +
        `lists: give ${given.length === 1 ? 'it' : 'them'} with --sweep, or with --sweep-list ` +
        `to see what ${given.length === 1 ? 'it' : 'they'} would take.`,
    };
  }
  return {
    ...(args.includes('--sweep-late') ? { sweepLate: true as const } : {}),
    ...(args.includes('--sweep-untied') ? { sweepUntied: true as const } : {}),
  };
}

/** What a sweep is asked to take beside what is tied to the run, as `SweepOptions` takes it. */
export function sweepClassOptions(
  args: SweepClassArgs,
): Pick<SweepOptions, 'sweepLate' | 'sweepUntied'> {
  return {
    ...(args.sweepLate ? { sweepLate: true } : {}),
    ...(args.sweepUntied ? { sweepUntied: true } : {}),
  };
}

/**
 * A sweep in parts as the removal is handed it (`RunRemovalOptions`): its
 * first part made once the removal has read the run's records, before its
 * first delete; what it takes, which holds none of the run's records back;
 * its last part once they are deleted. Nothing without a sweep. Exported so
 * it can be tested.
 */
export function sweepPartsOptions(
  parts: SweepParts | undefined,
): Pick<RunRemovalOptions, 'sweep' | 'automationMade' | 'afterRemoval'> {
  if (!parts) return {};
  return {
    // The removal's sizes and smaller calls, which the sweep spends with it.
    sweep: (splitting) => parts.first(splitting),
    automationMade: parts.automationMade,
    afterRemoval: (splitting) => parts.afterRemoval(splitting),
  };
}

/**
 * The org a removal's sweep works on: the removal's, its counts sent five to
 * a composite (`sweepCountsOf`), which costs the org one request of its day
 * as one query does. Sent one by one, the counts of a sweep that looks at the
 * children of an account, some 165 objects on a scratch org, would take a
 * request each. Exported so it can be tested.
 */
export function sweepOrgOf(conn: Connection, context: string, signal?: AbortSignal): SweepOrg {
  const org = removalOrg(conn, context);
  // Built over the removal's org rather than copied from it, so that an org
  // whose methods live on its prototype keeps them.
  const counted = Object.create(org) as SweepOrg;
  counted.counts = sweepCountsOf(compositeReader(compositeConnectionOf(conn), signal));
  return counted;
}

/** A span on this machine's clock, in epoch milliseconds. */
export interface MachineSpan {
  from: number;
  to: number;
}

/** The run a removal takes back, as the other runs of this machine are told from it. */
export interface OwnRun {
  /** Its journal, for a clone. */
  journal?: string;
  /** Its run id, for a Sync or a Seed run. */
  runId?: string;
  /** The records it created: a run that created one of them is the same run. */
  ids: readonly string[];
  /**
   * Of a clone cut and taken up, its parts other than the one removed, each
   * with what it created and when it wrote, on this machine's clock: the
   * run's own, its id map holds them, but what is tied to nothing of the part
   * removed may be theirs, as the panel reads the run's other entries.
   */
  otherParts?: ReadonlyArray<{ ids: readonly string[]; from: number; to: number }>;
}

/** What {@link otherRunsOf} looks for. */
export interface OtherRunsInput {
  /** The org the run wrote to, by its Organization Id. */
  organizationId: string;
  /** Its alias, for a Sync or a Seed run file that names its org by it alone. */
  alias?: string;
  /**
   * When the run wrote, on this machine's clock; undefined when it cannot be
   * told, and every run of the org is then taken for one of its window.
   */
  span: MachineSpan | undefined;
  own: OwnRun;
  /** The folder the runs are kept in (`SANDFORGE_JOURNAL_DIR`): {@link journalDirOf} unless told. */
  journalDir?: string;
}

/**
 * When a Sync or a Seed run wrote, on this machine's clock, as its file keeps
 * it: its first write — its start, for a file written before it kept that —
 * to its end, or its last write for a run that never ended. Undefined when
 * the file says neither end. Exported so it can be tested.
 */
export function syncRunSpanOf(
  run: Pick<SyncRunKept, 'startedAt' | 'firstWrittenAt' | 'lastWriteAt' | 'lastWrittenAt' | 'end'>,
): MachineSpan | undefined {
  const from = Date.parse(run.firstWrittenAt ?? run.startedAt);
  const to = Date.parse(run.end?.at ?? run.lastWriteAt ?? run.lastWrittenAt ?? '');
  return Number.isFinite(from) && Number.isFinite(to)
    ? { from, to: Math.max(from, to) }
    : undefined;
}

/** Whether two org ids name the same org, an 18-character id and its first 15 alike. */
function sameOrgId(a: string | undefined, b: string): boolean {
  return a !== undefined && a.length >= 15 && a.slice(0, 15) === b.slice(0, 15);
}

/**
 * The records of the runs of this machine's command lines that wrote to the
 * same org within the run's window, each run's ids together
 * (`SweepTies.otherRuns`): the clones whose journals are kept in the journal
 * folder, the Sync and Seed runs whose files are. A sweep never takes them,
 * and while there is one, it takes nothing tied to nothing of the run, whose
 * it is cannot be told: on an org every session writes to as one user, two
 * runs a minute apart, or the resources of one environment applied back to
 * back, swept each other's records. The panel's runs, kept in the editor's
 * storage, and the runs of another machine or of a CI are not seen. Each run
 * is told by the span this machine's clock gave it, widened as the sweep's
 * window is (`SWEEP_LEAD_MS` before, `SWEEP_TRAIL_MS` after). A file that does
 * not read is passed over. Exported so it can be tested.
 */
export async function otherRunsOf(input: OtherRunsInput): Promise<Array<{ ids: string[] }>> {
  const dir = input.journalDir ?? journalDirOf();
  const ownKeys = new Set(input.own.ids.map((id) => id.slice(0, 15)));
  const inWindow = (from: number, to: number): boolean =>
    !input.span ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    (from <= input.span.to + SWEEP_TRAIL_MS && to >= input.span.from - SWEEP_LEAD_MS);
  const others: Array<{ ids: string[] }> = [];
  const add = (ids: readonly string[]): void => {
    if (ids.length === 0 || ids.some((id) => ownKeys.has(id.slice(0, 15)))) return;
    others.push({ ids: [...ids] });
  };

  // The clones, each by its journal.
  const forgeRuns = joinPath(dir, 'forge-runs');
  let names: string[] = [];
  try {
    names = readdirSync(forgeRuns).filter((name) => name.endsWith('.ndjson'));
  } catch {
    // No clone kept a journal here.
  }
  const journals = nodeRunJournal(dir);
  for (const name of names) {
    const path = joinPath(forgeRuns, name);
    if (input.own.journal !== undefined && resolvePath(input.own.journal) === resolvePath(path)) {
      continue;
    }
    try {
      const head = await journals.headAt(path);
      if (!head || !sameOrgId(head.targetOrgId, input.organizationId)) continue;
      const end = await journals.lastEndAt(path);
      const to = Date.parse(end?.at ?? '') || statSync(path).mtimeMs;
      if (!inWindow(Date.parse(head.startedAt), to)) continue;
      const read = await journals.readAt(path, 'all');
      add(read?.created.flatMap((object) => object.ids) ?? []);
    } catch {
      // A journal that does not read is passed over, as the removal's own reads it.
    }
  }

  // The run's other parts, each as a run of its own: see `OwnRun.otherParts`.
  for (const part of input.own.otherParts ?? []) {
    if (inWindow(part.from, part.to)) add(part.ids);
  }

  // The Sync and Seed runs, each by its file.
  for (const runs of [nodeSyncRunCreations(dir), nodeSyncRunCreations(dir, SEED_RUNS_DIR)]) {
    let listed: SyncRunKept[] = [];
    try {
      listed = await runs.list();
    } catch {
      continue;
    }
    for (const run of listed) {
      if (input.own.runId !== undefined && run.runId === input.own.runId) continue;
      const toTheOrg =
        sameOrgId(run.targetOrganizationId, input.organizationId) ||
        (run.targetOrganizationId === undefined &&
          (sameOrgId(run.targetOrgId, input.organizationId) ||
            (input.alias !== undefined && run.targetOrgId === input.alias)));
      if (!toTheOrg) continue;
      const from = Date.parse(run.firstWrittenAt ?? run.startedAt);
      // A run with no end stopped as it wrote, at its last write, or is
      // writing still: up to now.
      const to = run.end
        ? Date.parse(run.end.at)
        : Date.parse(run.lastWriteAt ?? run.lastWrittenAt ?? '') || Date.now();
      if (!inWindow(from, to)) continue;
      // What it wrote over counts: a run that only updated wrote in the
      // window as much as one that created.
      add([...run.created, ...(run.overwritten ?? [])].flatMap((object) => object.ids));
    }
  }
  return others;
}

/**
 * What tells a sweep the records tied to the run from the rest, beside the
 * records it created (`SweepTies`): the other runs of this machine in its
 * window, what its mute kept quiet and what still ran, when its first
 * removal began, and what an earlier sweep found made for it, and made late.
 * Exported so it can be tested.
 *
 * @param removalSpans - When the earlier removals of the run that wrote ran:
 *   the first one's start ends what can be the run's.
 * @param made - The ids an earlier sweep of the run found made for it, as
 *   its removals keep them.
 * @param late - The ids an earlier sweep found made late for it and left.
 */
export function commandSweepTies(input: {
  otherRuns: ReadonlyArray<{ readonly ids: readonly string[] }>;
  muted?: Pick<MutedAutomation, 'silenced' | 'stillRan'>;
  removalSpans?: readonly ForgeRemovalSpan[];
  made?: readonly string[];
  late?: readonly string[];
}): SweepTies {
  const began = input.removalSpans
    ?.map((span) => span.first)
    .filter((first) => Number.isFinite(Date.parse(first)))
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return {
    otherRuns: input.otherRuns,
    ...(input.muted
      ? { muted: { silenced: input.muted.silenced, stillRan: input.muted.stillRan } }
      : {}),
    ...(began !== undefined ? { removalBegan: began } : {}),
    ...(input.made && input.made.length > 0 ? { madeEarlier: input.made } : {}),
    ...(input.late && input.late.length > 0 ? { lateEarlier: input.late } : {}),
  };
}

/**
 * What tells the records tied to a summary's run from the rest of what its
 * user created in its window (`commandSweepTies`): the other runs of this
 * machine that wrote to the org meanwhile, its mute, its earlier removals,
 * and what their sweeps found made for it, and made late. Read for a sweep,
 * its listing, a preview asked with one, and the read a run makes as it
 * ends (`orgReactionCli.ts`). Exported for that read.
 */
export async function summarySweepTies(
  organizationId: string,
  target: string,
  summary: RunSummary,
  created: readonly ForgeRunObjectRecords[],
  earlier: EarlierRemovals | undefined,
  ofTheRun: Pick<RunInParts, 'parts' | 'part'> | undefined,
): Promise<SweepTies> {
  const finished = Date.parse(summary.finishedAt ?? '');
  const otherParts = partsBeside(ofTheRun).map((other) => ({
    ids: idsOf(other.created),
    from: Date.parse(other.startedAt ?? ''),
    to: Date.parse(other.endedAt ?? ''),
  }));
  return commandSweepTies({
    otherRuns: await otherRunsOf({
      organizationId,
      alias: target,
      span: Number.isFinite(finished)
        ? { from: finished - summary.elapsedMs, to: finished }
        : undefined,
      own: {
        ...(summary.journal !== undefined ? { journal: summary.journal } : {}),
        ids: created.flatMap((object) => object.ids),
        ...(otherParts.length > 0 ? { otherParts } : {}),
      },
    }),
    ...(summary.mutedAutomation ? { muted: summary.mutedAutomation } : {}),
    ...(earlier ? { removalSpans: earlier.removalSpans } : {}),
    ...(earlier?.made ? { made: earlier.made } : {}),
    ...(earlier?.late ? { late: earlier.late } : {}),
  });
}

/** The exit code of a removal that left records of the run in the org. */
const RECORDS_LEFT_EXIT = 3;

/**
 * Where a removal keeps what it left on the run's records, beside the summary
 * it took the run back from — `clone-summary.removals.json` for
 * `clone-summary.json` — and never the summary itself. Exported so it can be
 * tested.
 */
export function removalsPath(summaryPath: string): string {
  return /\.json$/i.test(summaryPath)
    ? summaryPath.replace(/\.json$/i, '.removals.json')
    : `${summaryPath}.removals.json`;
}

/**
 * The run a removals file is of, by the records it created: no two runs
 * create the same record, so the same records are the same run, however its
 * summary was saved or laid out since. Exported so it can be tested.
 */
export function runKey(plan: readonly ForgeRunObjectRecords[]): string {
  const keys = plan.flatMap((object) => object.ids.map((id) => id.slice(0, 15))).sort();
  return createHash('sha256').update(keys.join(',')).digest('hex');
}

/**
 * A date as the org writes one and a removal reads it back: a record's
 * `LastModifiedDate` comes as `2026-10-01T10:00:05.000+0000`, an offset
 * `z.iso.datetime()` refuses.
 */
const orgDateSchema = z
  .string()
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/.test(value) &&
      Number.isFinite(Date.parse(value)),
    'not a date',
  );

/**
 * What a removal keeps beside the summary for the next one: what the
 * removals of the run left on records they did not delete, by record id, and
 * when each that wrote to the org ran and as which user — what the wizard
 * keeps in a run's history entry (`removalStamps`, `removalSpans`) — and the
 * run's records they have not taken (`removalLeft`). External input as the
 * summary is: every id is checked for an id, every date for a date. A file
 * written before removals kept `removalLeft` reads all the same: the next
 * removal sets out to take every record the run created.
 */
const runRemovalsSchema = z.object({
  tool: z.literal('sandforge-clone'),
  version: z.literal(1),
  /** The run's {@link runKey}. */
  run: z.string(),
  removalStamps: z.record(summaryIdSchema, orgDateSchema),
  removalSpans: z.array(
    z.object({ first: orgDateSchema, last: orgDateSchema, userId: summaryIdSchema }),
  ),
  removalLeft: z.array(summaryIdSchema).optional(),
  /** What the sweeps run with its removals took (`ForgeSweepMark`). */
  sweep: z
    .object({
      sweptAt: summaryDateSchema,
      deleted: z.number().int().nonnegative(),
      keptChanged: z.number().int().nonnegative(),
      refused: z.number().int().nonnegative(),
    })
    .optional(),
  /**
   * What the sweeps of the run found made for it, by id (`SweepParts.made`):
   * the next sweep takes them as made still, though the record of the run
   * they were tied to is gone and the lookup that told it with it.
   */
  made: z
    .array(summaryIdSchema)
    .max(MADE_KEPT_PER_OBJECT * 100)
    .optional(),
  /**
   * What the sweeps of the run found made late for it, by id
   * (`SweepParts.late`): late still for the next sweep, which takes them with
   * `--sweep-late`. Left by a sweep that did not take them, their tie went
   * with the run's record, and the next sweep found them in no class.
   */
  late: z
    .array(summaryIdSchema)
    .max(MADE_KEPT_PER_OBJECT * 100)
    .optional(),
  /**
   * Of a run cut and taken up, kept beside its journal: the parts a removal
   * was asked for, by their place in the journal — the journal's own removal
   * asks for every one. What such a removal left, the removal of another
   * part takes once that part's own records are gone.
   */
  partsRemoved: z.array(z.number().int().nonnegative()).max(10_000).optional(),
});

/** What a removal keeps beside the summary for the next one. */
export type RunRemovals = z.infer<typeof runRemovalsSchema>;

/** What earlier removals of a run left on its records, for the next removal to be told. */
export type EarlierRemovals = Pick<
  RunRemovals,
  'removalStamps' | 'removalSpans' | 'removalLeft' | 'sweep' | 'made' | 'late' | 'partsRemoved'
>;

/**
 * What the removals file beside a summary says of the earlier removals of
 * its run: nothing when there is no file; nothing either from the file of
 * another run, as when another run's summary was saved under the same name
 * since, which the next removal replaces; or why it cannot be read, said after
 * the file's name — a file there that the command did not write, which it
 * will not overwrite, or one whose ids or dates are not what they should be.
 * Exported so it can be tested.
 *
 * @param text - The file's content; undefined when there is none.
 * @param run - The {@link runKey} of the summary's run.
 */
export function readEarlierRemovals(
  text: string | undefined,
  run: string,
): { earlier?: EarlierRemovals; otherRun?: true } | { refusal: string } {
  if (text === undefined) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Not JSON: not a file the command wrote, which the header below refuses.
  }
  const header = z.object({ tool: z.literal('sandforge-clone'), run: z.string() }).safeParse(raw);
  if (!header.success) {
    return {
      refusal:
        'is not the record of removals sandforge clone keeps there, and is not overwritten: ' +
        'move it, as the removal keeps there what it leaves on the records of the run.',
    };
  }
  if (header.data.run !== run) return { otherRun: true };
  const parsed = runRemovalsSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.map(String).join('.') || 'the file'}: ${issue.message}`);
    return { refusal: `is not a record of removals a removal can read: ${issues.join('; ')}.` };
  }
  const { removalStamps, removalSpans, removalLeft, sweep, made, late, partsRemoved } = parsed.data;
  return {
    earlier: {
      removalStamps,
      removalSpans,
      ...(removalLeft ? { removalLeft } : {}),
      ...(sweep ? { sweep } : {}),
      ...(made ? { made } : {}),
      ...(late ? { late } : {}),
      ...(partsRemoved ? { partsRemoved } : {}),
    },
  };
}

/**
 * What the removals file holds once a removal has run: what the earlier
 * removals of the run left, with what this one left over it for a record both
 * stamped, when this one ran, and the records of the run still to take — those
 * it set out to take less those it deleted or found gone — as the wizard adds
 * a removal's to the run's history entry. Nothing when this removal stamped
 * nothing, took nothing and did not say when it ran: it has nothing to add.
 * Exported so it can be tested.
 *
 * A second removal of a summary once set out to take every record the run
 * created again: a record the first deleted from an object that skips the
 * recycle bin was found neither in the org nor in the bin, and counted as not
 * visible to the user, and the removal exited 3 for records already gone.
 *
 * @param plan - What this removal set out to take.
 * @param sweep - What the sweeps of the run took, this one's included, when one ran.
 * @param made - What this removal's sweep found made for the run, by id: kept
 *   with what earlier sweeps found ({@link madeKept}).
 * @param late - What it found made late for the run, kept the same way.
 * @param sweptGone - What it said gone (`SweepParts.gone`): kept no more.
 */
export function removalsAfter(
  run: string,
  earlier: EarlierRemovals | undefined,
  outcome: Pick<RunRemovalOutcome, 'stamps' | 'span'> & { gone?: readonly string[] },
  plan: readonly ForgeRunObjectRecords[] = [],
  sweep?: ForgeSweepMark,
  made: Iterable<string> = [],
  late: Iterable<string> = [],
  sweptGone: Iterable<string> = [],
): RunRemovals | undefined {
  const gone = new Set(outcome.gone ?? []);
  const said = [...sweptGone];
  const kept = madeKept(earlier?.made, made, said);
  const keptLate = madeKept(earlier?.late, late, said);
  const findsChanged =
    kept.join() !== (earlier?.made ?? []).join() ||
    keptLate.join() !== (earlier?.late ?? []).join();
  if (
    Object.keys(outcome.stamps).length === 0 &&
    !outcome.span &&
    gone.size === 0 &&
    !sweep &&
    !findsChanged
  ) {
    return undefined;
  }
  const swept = sweep ?? earlier?.sweep;
  const left =
    gone.size > 0
      ? plan.flatMap(({ ids }) => ids.filter((id) => !gone.has(id)))
      : earlier?.removalLeft;
  return {
    tool: 'sandforge-clone',
    version: 1,
    run,
    removalStamps: { ...earlier?.removalStamps, ...outcome.stamps },
    removalSpans: [...(earlier?.removalSpans ?? []), ...(outcome.span ? [outcome.span] : [])],
    ...(left ? { removalLeft: left } : {}),
    ...(swept ? { sweep: swept } : {}),
    ...(kept.length > 0 ? { made: kept } : {}),
    ...(keptLate.length > 0 ? { late: keptLate } : {}),
    ...(earlier?.partsRemoved ? { partsRemoved: earlier.partsRemoved } : {}),
  };
}

/** A run cut and taken up, as a removal of one of its summaries, or of its journal, reads it. */
export interface RunInParts {
  /** Its parts, as its journal says them. */
  parts: RunPart[];
  /** The part the summary is of; undefined for the journal itself, every part. */
  part?: number;
  /** What the removals of the run keep beside its journal, read by each. */
  file: string;
  /** The {@link runKey} of every record the run created, its parts together. */
  key: string;
  /** Those records, per object. */
  created: ForgeRunObjectRecords[];
  /** What that file says the removals of the run left. */
  earlier?: EarlierRemovals;
}

/**
 * The run a summary is one part of, when the run was cut and taken up and
 * its journal is there: its parts, and what its removals keep beside its
 * journal — the file the journal's own removal keeps, which a removal of any
 * of its summaries reads and adds to as well. Undefined for a run of one
 * part, or whose journal is gone; why that file cannot be read, said after
 * its name, refuses the removal as its own file does. Exported so it can be
 * tested.
 */
export async function runInPartsOf(
  summary: Pick<RunSummary, 'journal' | 'part'>,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<RunInParts | { refusal: string } | undefined> {
  const journal = summary.journal;
  if (journal === undefined || !existsSync(journal)) return undefined;
  const parts = await runPartsOf(journal, journals);
  const whole = parts.length > 1 ? await journals.readAt(journal, 'all') : undefined;
  if (!whole) return undefined;
  const file = removalsPath(journal);
  let text: string | undefined;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      return {
        refusal: `${file} cannot be read: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  const key = runKey(whole.created);
  const read = readEarlierRemovals(text, key);
  if ('refusal' in read) return { refusal: `${file} ${read.refusal}` };
  return {
    parts,
    ...(summary.part !== undefined ? { part: summary.part } : {}),
    file,
    key,
    created: whole.created,
    ...(read.earlier ? { earlier: read.earlier } : {}),
  };
}

/**
 * Of a run cut and taken up, the parts other than the summary's that an
 * earlier removal was asked for and left records of, each with those
 * records: held, most often, by the records of the summary's own part, which
 * the removal of that part takes first. Exported so it can be tested.
 */
export function partsLeft(
  run: Pick<RunInParts, 'parts' | 'part' | 'earlier'>,
): Array<{ part: RunPart; plan: ForgeRunObjectRecords[] }> {
  const asked = new Set(run.earlier?.partsRemoved ?? []);
  return run.parts.flatMap((part) => {
    if (part.part === run.part || !asked.has(part.part)) return [];
    const plan = stillLeft(part.created, run.earlier?.removalLeft);
    return plan.length > 0 ? [{ part, plan }] : [];
  });
}

/**
 * Of the journal of a run cut and taken up, removed whole, `plan` as the
 * removal takes it: the records of the run's last part first, then those of
 * each part before it, the latest first — a part's records hang from those
 * of the parts before it — each part read against its own span, with what
 * the parts after it wrote, as the removals of its summaries read it. Read
 * over the run's whole window, the gap between its parts included, a contact
 * a colleague changed between the parts was taken for the run's own write
 * and went, and so did a contact role someone made then. A part with no
 * record left in `plan` is passed over. Undefined for a run of one part.
 * Exported so it can be tested.
 */
export function journalPartsOf(
  run: Pick<RunInParts, 'parts'>,
  plan: readonly ForgeRunObjectRecords[],
): Array<{ part: RunPart; plan: ForgeRunObjectRecords[] }> | undefined {
  if (run.parts.length < 2) return undefined;
  return [...run.parts]
    .sort((a, b) => b.part - a.part)
    .flatMap((part) => {
      const ofPart = stillLeft(plan, idsOf(part.created));
      return ofPart.length > 0 ? [{ part, plan: ofPart }] : [];
    });
}

/**
 * Of a run cut and taken up, the parts other than the summary's that no
 * removal was asked for yet and whose records are of objects among those
 * holding what this removal kept for records that stay, each with those
 * objects: the records of the same run, most often — the resume's quote and
 * lines under the opportunity the cut part wrote —, which the removal of that
 * part takes first, then what this one left. Live, removing the cut part
 * first kept seven records for the resume's, and said only that
 * `--include-changed` took them. Empty when nothing was so kept. The lines
 * the platform copied onto a quote of that part count as its own, as its
 * removal takes them (`objectsRemovedOf`).
 */
function heldByOtherParts(
  run: Pick<RunInParts, 'parts' | 'part' | 'earlier'>,
  objects: ReadonlyArray<Pick<ForgeUndoObjectResult, 'keptDependents' | 'heldBy'>>,
): Array<{ part: number; objects: string[] }> {
  const holders = [...new Set(objects.flatMap((o) => (o.keptDependents > 0 ? o.heldBy : [])))];
  const asked = new Set(run.earlier?.partsRemoved ?? []);
  const objectsOf = (part: RunPart): string[] =>
    stillLeft(part.created, run.earlier?.removalLeft).map((o) => o.objectApiName);
  return run.parts.flatMap((part) => {
    if (part.part === run.part || asked.has(part.part)) return [];
    const wrote = new Set(
      objectsRemovedOf(
        objectsOf(part),
        run.parts.flatMap((other) => (other.part === part.part ? [] : objectsOf(other))),
      ),
    );
    const held = holders.filter((object) => wrote.has(object));
    return held.length > 0 ? [{ part: part.part, objects: held }] : [];
  });
}

/** What {@link heldByOtherParts} found, said after the removal's result: what takes it. */
function heldByOtherPartsLines(
  held: ReadonlyArray<{ part: number; objects: readonly string[] }>,
): string[] {
  return held.map(
    ({ part, objects }) =>
      `of what this removal kept for records that stay, what the run's part ${part} (its ` +
      `summary's "part") holds — its ${objects.join(', ')} records — goes with --remove of ` +
      "that part's summary, once that part's own records are gone, without --include-changed",
  );
}

/**
 * The run's other parts, as a removal of `part` hands them over to be read
 * before its first write (`RunRemovalOptions.otherParts`): those with records
 * left, each dated as its journal dates it, with what the run's removals
 * stamped and what its later parts wrote. Exported so it can be tested.
 */
export function otherPartsOf(
  run: Pick<RunInParts, 'parts' | 'earlier'>,
  part: number,
  stamps: Readonly<Record<string, string>>,
): Array<{ part: number; alongside: RunPartAlongside }> {
  return run.parts.flatMap((other) => {
    if (other.part === part) return [];
    const plan = stillLeft(other.created, run.earlier?.removalLeft);
    const span = machineSpanOf(other);
    if (plan.length === 0 || !span) return [];
    const laterParts = laterPartsOf(run.parts, other.part);
    return [
      {
        part: other.part,
        alongside: {
          plan,
          span,
          ...(Object.keys(stamps).length > 0 ? { removalStamps: stamps } : {}),
          ...(laterParts.length > 0 ? { laterParts } : {}),
        },
      },
    ];
  });
}

/**
 * The objects of what the run's other parts left in the org, beside the
 * summary's part: an opportunity among them may sync with a quote of this
 * part, whose lines the platform copied, and the removal takes those copies
 * on an object the part never wrote (`objectsRemovedOf`). None for the
 * journal's own removal, whose plan holds every part, or a run of one part.
 */
function otherPartObjectsOf(
  run: Pick<RunInParts, 'parts' | 'earlier' | 'part'> | undefined,
): string[] {
  if (run?.part === undefined) return [];
  return [
    ...new Set(
      run.parts.flatMap((other) =>
        other.part === run.part
          ? []
          : stillLeft(other.created, run.earlier?.removalLeft).map((o) => o.objectApiName),
      ),
    ),
  ];
}

/**
 * What the file beside a run's journal holds once a removal of one of its
 * summaries has run: what the run's removals left on its records, this one's
 * stamps over them — those it left on the records of every part —, when
 * each of its calls ran, the run's records still to take, and the parts it
 * was asked for. Nothing when it stamped nothing, took nothing, did not say
 * when it ran and was asked for no part not asked for before. Exported so it
 * can be tested.
 */
export function runRemovalsAfter(
  run: Pick<RunInParts, 'key' | 'created' | 'earlier'>,
  taken: {
    stamps: Readonly<Record<string, string>>;
    spans: readonly ForgeRemovalSpan[];
    gone: readonly string[];
    parts: readonly number[];
  },
): RunRemovals | undefined {
  const earlier = run.earlier;
  const asked = [...new Set([...(earlier?.partsRemoved ?? []), ...taken.parts])].sort(
    (a, b) => a - b,
  );
  if (
    Object.keys(taken.stamps).length === 0 &&
    taken.spans.length === 0 &&
    taken.gone.length === 0 &&
    asked.length === (earlier?.partsRemoved?.length ?? 0)
  ) {
    return undefined;
  }
  const gone = new Set(taken.gone.map((id) => id.slice(0, 15)));
  const left = (earlier?.removalLeft ?? idsOf(run.created)).filter(
    (id) => !gone.has(id.slice(0, 15)),
  );
  return {
    tool: 'sandforge-clone',
    version: 1,
    run: run.key,
    removalStamps: { ...earlier?.removalStamps, ...taken.stamps },
    removalSpans: spansOf(earlier?.removalSpans, taken.spans),
    removalLeft: left,
    ...(earlier?.sweep ? { sweep: earlier.sweep } : {}),
    ...(earlier?.made ? { made: earlier.made } : {}),
    ...(earlier?.late ? { late: earlier.late } : {}),
    partsRemoved: asked,
  };
}

/**
 * What the removals of the parts of a journal, made one after the other by
 * one command, leave beside it, as one removal leaves it: the stamps of each
 * — those on the records of the parts it did not take too —, when the first
 * began to when the last ended, and every record they took. Exported so it
 * can be tested.
 */
export function removalsOfParts(
  done: ReadonlyArray<Pick<RunRemovalOutcome, 'stamps' | 'otherPartStamps' | 'span' | 'gone'>>,
): Pick<RunRemovalOutcome, 'stamps' | 'span' | 'gone'> {
  const stamps: Record<string, string> = {};
  for (const one of done) {
    for (const each of [...(one.otherPartStamps ?? []), one.stamps]) Object.assign(stamps, each);
  }
  const spans = done.flatMap((one) => (one.span ? [one.span] : []));
  const span = spans.reduce<ForgeRemovalSpan | undefined>(
    (all, one) =>
      all
        ? {
            ...all,
            first: Date.parse(one.first) < Date.parse(all.first) ? one.first : all.first,
            last: Date.parse(one.last) > Date.parse(all.last) ? one.last : all.last,
          }
        : one,
    undefined,
  );
  return { stamps, ...(span ? { span } : {}), gone: done.flatMap((one) => one.gone) };
}

/**
 * What a removal of one part of a run is told of the earlier removals of the
 * run, its own and those of the run's other parts and of its journal: their
 * stamps over its own, when each ran, and what its own left. Exported so it
 * can be tested.
 */
export function earlierOfTheRun(
  own: EarlierRemovals | undefined,
  run: EarlierRemovals | undefined,
): EarlierRemovals | undefined {
  if (!run) return own;
  return {
    ...own,
    removalStamps: { ...own?.removalStamps, ...run.removalStamps },
    removalSpans: spansOf(own?.removalSpans, run.removalSpans),
  };
}

/**
 * Write a JSON file — the removals file, a run's summary — whole or not at
 * all: a process stopped while it wrote would leave half a file, which the
 * next removal refuses. Says why it could not, or nothing once it is written.
 * Exported so it can be tested.
 *
 * @param ownerOnly - Whether only its owner may read it: what a removal
 *   keeps names the run's records and the org, as the run files do. The
 *   summary is the user's, written under their umask, as a shell writes one.
 */
export function writeWhole(path: string, value: unknown, ownerOnly = false): string | undefined {
  const written = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(written, JSON.stringify(value, null, 2) + '\n', {
      encoding: 'utf8',
      ...(ownerOnly ? { mode: OWNER_ONLY_FILE_MODE } : {}),
    });
    if (ownerOnly) shutOwnerOnlySync(written, OWNER_ONLY_FILE_MODE);
    renameSync(written, path);
    return undefined;
  } catch (err: unknown) {
    try {
      rmSync(written, { force: true });
    } catch {
      // Left where it is: the removals file itself is untouched.
    }
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Remove from its target the records a run created, from the summary the run
 * printed with `--json`: the removal the wizard runs on a run of its History
 * (`removeRunRecords`), on the plan it reads from a history entry, dated by
 * the target's own dates of the run's writes. Exported so it can be tested.
 *
 * The summary, and what earlier removals of it kept beside it, are read and
 * checked before any org is contacted; then the target is typed, and refused
 * unless it is a sandbox and the org the run wrote to. What the removal left
 * on the run's records is kept beside the summary for the next one. Exits 0
 * when every record planned went, deleted or found gone,
 * {@link RECORDS_LEFT_EXIT} when some stayed, 2 on a bad command line or a
 * summary or removals file that cannot be read, 1 when the removal could not
 * run.
 *
 * The lock of the run's journal is held while the removal deletes, and let
 * go once it ends, however it ends: a run that would take the journal up
 * meanwhile is refused, the removal named.
 */
export async function removeMain(argv: string[] = process.argv): Promise<void> {
  const held: { lock?: { release(): void } } = {};
  try {
    await removeUnderItsLock(argv, held);
  } finally {
    held.lock?.release();
  }
}

/** {@link removeMain}, the lock of the run's journal kept in `held` once taken. */
async function removeUnderItsLock(
  argv: string[],
  held: { lock?: { release(): void } },
): Promise<void> {
  const t0 = Date.now();
  const args = parseRemoveArgs(argv);
  // In --json mode stdout carries the outcome alone, for a parser to read.
  const say = (line: string): void => (args.json ? console.error(line) : console.log(line));

  let text: string;
  try {
    text = readFileSync(args.summaryPath, 'utf8');
  } catch (err: unknown) {
    process.stderr.write(
      `--remove ${args.summaryPath} cannot be read: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(2);
  }
  let read = await runSummaryOfFile(args.summaryPath, text, args.target);
  if ('refusal' in read) {
    process.stderr.write(`--remove ${args.summaryPath} ${read.refusal}\n`);
    process.exit(2);
  }
  // A run still writing its journal is no run to take back: its records would
  // be deleted under it as it goes on, and what it writes after never offered
  // for removal. Refused before any org is reached, its preview too, the run
  // named as the lock it holds on its journal names it. The removal itself
  // takes that lock for as long as it deletes: a --resume given meanwhile,
  // from this terminal, another or VS Code, went on writing under it.
  const writingRefusal = (writing: ForgeRunLockHolder): RunRefusal => ({
    code: RUN_WRITING,
    message:
      `${forgeRunWritingWords(writing)}. A removal now would delete under it what it goes on ` +
      `writing: ${forgeRunStopWords(writing)}, then remove it. Nothing was read or deleted.`,
  });
  const journalToHold = read.summary.journal;
  if (args.preview) {
    const writing = journalToHold !== undefined ? forgeRunWriting(journalToHold) : undefined;
    if (writing) refuseBeforeAnyRead(writingRefusal(writing));
    return previewRemoval(args, read.summary, say, t0);
  }
  if (journalToHold !== undefined) {
    const taken = lockForgeRun(journalToHold, {
      journalId: basename(journalToHold).replace(/\.ndjson$/, ''),
      ranFrom: 'commandLine',
      target: args.target,
      removes: true,
    });
    if ('busy' in taken) refuseBeforeAnyRead(writingRefusal(taken.busy));
    held.lock = taken.lock;
  }
  /** The org, reached once: before the plan when the run's journal has calls to look for. */
  let reached: { session: SfOrg; conn: Connection; org: TypedOrg } | undefined;
  const reach = async (): Promise<{ session: SfOrg; conn: Connection; org: TypedOrg }> => {
    if (!reached) {
      const session = await loadOrg(args.target);
      const conn = makeConn(session);
      reached = { session, conn, org: await typeOrg(conn) };
    }
    return reached;
  };
  // The insert calls the run had under way when it stopped, their answer
  // never kept: looked for in the target before the removal is planned, and
  // what it holds of them kept in the journal as the run's, removed with the
  // rest. A run killed during a call left that call's records behind.
  const journalOfRun = read.summary.journal;
  if (
    journalOfRun !== undefined &&
    existsSync(journalOfRun) &&
    nodeRunJournal(journalDirOf()).callsInFlightAt(journalOfRun) > 0
  ) {
    const { conn, org } = await reach();
    if (read.summary.targetOrgId !== undefined && !sameRecord(read.summary.targetOrgId, org.id)) {
      refuseBeforeAnyRead(otherOrgRefusal(read.summary.targetOrgId));
    }
    const reconciled = await nodeRunJournal(journalDirOf()).reconcileAt(
      journalOfRun,
      inFlightTargetOf(conn),
    );
    for (const line of inFlightLines(reconciled, args.target, 'removal')) say(line);
    // What a job that ended wrote is in the journal, whichever row each
    // record is: removed with the run's. Live, the line said the journal
    // named none of 2 522 rows whose 2 520 records it named. A job the org
    // has not ended is said on its own line, with what it may still write:
    // live, the line said the rows of a job open, nothing processed, stayed.
    const underway = (reconciled.underway ?? []).reduce((sum, { rows }) => sum + rows, 0);
    const unnamed = unnamedUncertainRows(reconciled) - underway;
    if (unnamed > 0) {
      say(
        `  the journal names none of the ${unnamed} row(s) that may be in ${args.target}: they ` +
          `stay, and ${sweepOptionWords('--sweep-list')} shows what the run's user created in ` +
          "the run's window",
      );
    }
    read = await runSummaryOfFile(
      args.summaryPath,
      readFileSync(args.summaryPath, 'utf8'),
      args.target,
    );
    if ('refusal' in read) {
      process.stderr.write(`--remove ${args.summaryPath} ${read.refusal}\n`);
      process.exit(2);
    }
  }
  let { summary } = read;
  // The run's records go from the org it wrote to, and from no other. A
  // summary that names that org by its id is checked against the org's own
  // once it answers, whatever alias names it now; one printed before the
  // summary carried the id has its alias alone.
  if (summary.targetOrgId === undefined && summary.target !== args.target) {
    process.stderr.write(
      `The run wrote to ${summary.target}, and its records are removed from that org only: ` +
        `give --target ${summary.target}.\n`,
    );
    process.exit(2);
  }

  /** Records of the run a call may have written before its answer was lost, which no removal reaches. */
  const unreachable = (summary.result.mayHaveBeenWritten ?? []).reduce(
    (sum, { sourceIds }) => sum + sourceIds.length,
    0,
  );
  /** Records of the run an earlier removal of this summary took: not planned again. */
  let removedEarlier = 0;
  /** What the sweep found, said before its first delete: what it took, and what it listed and kept. */
  let sweepListing: ForgeSweepListing | undefined;
  /** What the removal muted of the target's automation, asked with --mute-automation. */
  let mutedAutomation: MutedAutomation | undefined;
  /** Why it stopped for objects its user may not delete, once it did. */
  let undeletableRefused: RunRefusal | undefined;
  /** Of a run cut and taken up, its parts not removed yet whose records may hold what it kept. */
  let keptForParts: Array<{ part: number; objects: string[] }> = [];
  /**
   * Whether a sweep of the run could not tell the window it wrote in once
   * this removal ended: a sweep is then refused, and none is offered.
   */
  let windowUntold = false;
  /** Whether the run was cut and taken up: its journal says two parts or more. */
  let ranInParts = false;
  /**
   * Of a run cut and taken up, removed by one of its summaries: what this
   * removal took of the summary's own part, and, part by part, of what an
   * earlier removal of another part left, which it took up after: what holds
   * what it kept of those is that part's sweep's to take, not this summary's.
   */
  let byPart:
    | {
        own: ForgeUndoObjectResult[];
        others: Array<{ part: number; objects: ForgeUndoObjectResult[] }>;
      }
    | undefined;
  /** What kept records of the run for what the automation likely made under them, and what takes it. */
  const heldLines = (objects: ForgeUndoObjectResult[]): string[] => {
    const asked = { sweep: args.sweep, windowUntold, inParts: ranInParts };
    if (!byPart) return automationHeldLines(objects, asked);
    return [
      ...automationHeldLines(byPart.own, asked),
      ...byPart.others.flatMap(({ part, objects: ofPart }) =>
        automationHeldLines(ofPart, { ...asked, part }),
      ),
    ];
  };
  /**
   * @param removalsFile - Where what the removal left on the run's records
   *   was kept, when it was.
   * @param sweep - What the sweep did, when one ran.
   */
  const output = (
    status: ForgeUndoStatus,
    objects: ForgeUndoObjectResult[],
    orgId?: string,
    removalsFile?: string,
    sweep?: ForgeSweepResult,
  ) => {
    if (args.json) {
      process.stdout.write(
        JSON.stringify(
          {
            tool: 'sandforge-clone',
            version: 1,
            action: 'remove',
            summary: args.summaryPath,
            target: args.target,
            ...(orgId ? { targetOrgId: orgId } : {}),
            includeChanged: args.includeChanged,
            result: {
              status,
              planned: objects.reduce((sum, o) => sum + o.planned, 0),
              objects,
              ...(unreachable > 0 ? { mayHaveBeenWritten: unreachable } : {}),
              ...(removedEarlier > 0 ? { removedEarlier } : {}),
              ...(sweep ? { sweep } : {}),
              ...(sweepListing ? { sweepListing } : {}),
              // Of a clone of the whole org removed without its sweep, as
              // the panel's removal says it: what the target's automation
              // made during the run stays.
              ...(wholeOrgSweepLine(summary, args) !== undefined
                ? { wholeOrgNotSwept: true as const }
                : {}),
              ...(mutedAutomation ? { mutedAutomation } : {}),
              ...(keptForParts.length > 0 ? { heldByOtherParts: keptForParts } : {}),
            },
            ...(removalsFile ? { removalsFile } : {}),
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        ) + '\n',
      );
      for (const line of heldLines(objects)) console.error(line);
      for (const line of heldByOtherPartsLines(keptForParts)) console.error(line);
      return;
    }
    // A sweep alone took none of the run's records: only its own lines are said.
    if (objects.length > 0 || !sweep) {
      for (const line of removalLines(status, objects, unreachable)) console.log(line);
    }
    if (sweep) for (const line of sweepLines(sweep)) console.log(line);
    for (const line of heldLines(objects)) console.log(line);
    for (const line of heldByOtherPartsLines(keptForParts)) console.log(line);
    if (removalsFile) {
      console.log(
        `what this removal left on the run's records is kept in ${removalsFile}, ` +
          'which the next --remove of this summary reads',
      );
    }
    console.log(`\ndone in ${elapsedSince(t0)}ms`);
  };

  const created = removalPlan(summary);
  if (created.length === 0) {
    say('The run created no record: there is nothing of it to remove.');
    output('success', []);
    return;
  }

  // What earlier removals of this summary left on the run's records, which the
  // wizard keeps in the run's history and the command beside the summary.
  // Unread, a second removal would take what the first wrote to a record it
  // left — a status given back, an amount its deleted children changed — for
  // a change since the run, and keep the record. Read and checked before any
  // org is contacted, as the summary is.
  const run = runKey(created);
  const removalsFile = removalsPath(args.summaryPath);
  let removalsText: string | undefined;
  try {
    removalsText = readFileSync(removalsFile, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      process.stderr.write(
        `${removalsFile} cannot be read: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(2);
    }
  }
  const before = readEarlierRemovals(removalsText, run);
  if ('refusal' in before) {
    process.stderr.write(`${removalsFile} ${before.refusal}\n`);
    process.exit(2);
  }
  const { otherRun, earlier: ownEarlier } = before;
  // A run cut and taken up: what the removals of its other parts, and of its
  // journal, left on its records is read too, kept beside its journal.
  const inParts = await runInPartsOf(summary);
  if (inParts && 'refusal' in inParts) {
    process.stderr.write(`${inParts.refusal}\n`);
    process.exit(2);
  }
  ranInParts = inParts !== undefined;
  const ofTheRun =
    inParts && resolvePath(removalsFile) !== resolvePath(inParts.file) ? inParts : undefined;
  const earlier = earlierOfTheRun(ownEarlier, ofTheRun?.earlier);

  say(`sandforge clone --remove  ${args.summaryPath}  from ${args.target}`);
  const sweepOff = wholeOrgSweepLine(summary, args);
  if (sweepOff !== undefined) say(sweepOff);
  // What earlier removals took is not planned again, as the panel plans only
  // what a run's history entry says is left (`forgeRemovalPlanLeft`).
  const ownPlan = forgeRemovalPlanLeft({
    objects: created,
    removalLeft: ownEarlier?.removalLeft,
  });
  const plan = stillLeft(ownPlan, ofTheRun?.earlier?.removalLeft);
  const count = (objects: readonly ForgeRunObjectRecords[]): number =>
    objects.reduce((sum, object) => sum + object.ids.length, 0);
  removedEarlier = count(created) - count(plan);
  if (count(created) > count(ownPlan)) {
    say(
      `${count(created) - count(ownPlan)} record(s) removed by an earlier --remove of this summary`,
    );
  }
  if (count(ownPlan) > count(plan)) {
    say(
      `${count(ownPlan) - count(plan)} record(s) removed by an earlier --remove of the run's ` +
        'other part or of its journal',
    );
  }
  // What an earlier removal of another part of the run was asked for and
  // left, its records held by this part's: taken once this part's are gone.
  const leftByOtherParts = ofTheRun ? partsLeft(ofTheRun) : [];
  // The journal of a run cut and taken up, removed whole: each part read
  // against its own span, the last first.
  const wholeRun = inParts && !('refusal' in inParts) && !ofTheRun ? inParts : undefined;
  const byParts = wholeRun ? journalPartsOf(wholeRun, plan) : undefined;
  // Asked to take what changed since the run, a removal reads again the sets
  // the target's duplicate rules made of the run's records, whatever is left
  // of them: an earlier removal may have kept one as changed since the run,
  // which no plan names. Live, a set kept so stayed in the org, empty, and
  // the second removal, with --include-changed, said nothing was left.
  const setsAgain = args.includeChanged && summary.result.runUserId !== undefined;
  // A sweep, or its listing, still has the run's window to look in.
  if (
    plan.length === 0 &&
    leftByOtherParts.length === 0 &&
    !args.sweep &&
    !args.sweepList &&
    !setsAgain
  ) {
    say('nothing left of the run to remove');
    output('success', []);
    return;
  }
  const { session, conn, org } = await reach();
  /** The removal's entry in the audit trail, with --audit; one operation id for the process. */
  const audited = new Map([[org.id, { alias: args.target, username: session.username }]]);
  const operationId = `sandforge-clone-${randomUUID()}`;
  /** The removal's mute, planned from what it read; its lease is taken before the first delete. */
  let removalMute: RunMute | undefined;
  const recordRemoval = (run: Omit<WriteRun, 'action' | 'module' | 'operationId' | 'orgId'>) =>
    recordCliRun(args.audit, audited, {
      action: 'cleanup_delete',
      module: 'forge',
      operationId,
      orgId: org.id,
      ...run,
      ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
    });
  // A listing deletes nothing; a removal and a sweep delete, and a
  // production org is refused before either reads anything.
  const refusal = args.sweepList ? undefined : productionRefusal(args.target, org, 'remove');
  if (refusal) endRefused({ code: 'PRODUCTION_TARGET', message: refusal });
  if (summary.targetOrgId !== undefined && !sameRecord(summary.targetOrgId, org.id)) {
    refuseBeforeAnyRead(otherOrgRefusal(summary.targetOrgId));
  }
  /** The summary as given, when it said no window of its own: dated from its journal, if at all. */
  const undated = summary.result.writtenBetween === undefined ? summary : undefined;
  summary = await datedFromItsJournal(conn, summary);

  // Read only for a sweep, or its listing.
  const sweepTies = (): Promise<SweepTies> =>
    summarySweepTies(org.id, args.target, summary, created, earlier, ofTheRun);

  if (args.sweepList) {
    // What a sweep would delete, read and said; nothing is deleted, the
    // run's own records included.
    const listing = await listSweep(
      sweepOrgOf(conn, 'sandforge clone --sweep-list'),
      await cliSweepInput(conn, args.target, summary, created, await sweepTies(), {
        ofTheRun,
        ...(args.sweepUser !== undefined ? { user: args.sweepUser } : {}),
      }),
      earlier?.removalSpans ?? [],
    );
    // Read before a sweep, with what --sweep-late and --sweep-untied would
    // take: on stderr with --json, stdout carrying the listing alone. Said
    // only without it, a list read before a sweep lost the warning that what
    // a person made by hand as the run's user reads as the automation's.
    for (const line of sweepListingLines(listing, args.target, args, true)) say(line);
    const hint = sweepUserHint(listing.refusal, {
      kept: summary.result.runUserId !== undefined,
      given: args.sweepUser !== undefined,
      target: args.target,
    });
    if (hint !== undefined) say(hint);
    for (const line of otherPartsSweepLines(ofTheRun, listing)) say(line);
    if (args.json) {
      process.stdout.write(
        JSON.stringify(
          {
            tool: 'sandforge-clone',
            version: 1,
            action: 'sweep-list',
            summary: args.summaryPath,
            target: args.target,
            targetOrgId: org.id,
            listing,
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        ) + '\n',
      );
    } else {
      console.log(`\ndone in ${elapsedSince(t0)}ms`);
    }
    // A list a sweep would be refused for ends as that sweep does: ending 0,
    // it read as an empty list to a script.
    if (listing.refusal !== undefined) process.exit(RECORDS_LEFT_EXIT);
    return;
  }
  const runUserId = summary.result.runUserId;

  // Ctrl-C stops the removal, or the sweep, before its next call to the org,
  // as Cancel does in the panel: an order the removal set to Draft for its
  // delete gets its status back on the way out, where a process killed
  // outright left it a draft. A SIGTERM or a SIGHUP stops it the same way.
  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  // The removal is said first; what the target runs as its records go is
  // asked about once the sweep has read what it takes, below.
  /**
   * Whether the removal takes records of the run: this part's, what another's
   * left, or the sets its records went in, read again (`setsAgain`).
   */
  const takesRecords = plan.length > 0 || leftByOtherParts.length > 0 || setsAgain;
  if (plan.length > 0 || leftByOtherParts.length > 0) {
    sayThePlan();
  } else if (setsAgain) {
    say(
      "nothing left of the run's own records to remove: the duplicate record sets the target's " +
        'rules made of them are read again, and taken changed since the run',
    );
  } else {
    say('nothing left of the run to remove');
  }

  // The sweep goes in three parts around the run's records, as the panel's
  // does (`sweepParts`): before them, what the target's automation made for
  // the run that neither goes with them nor waits for them — a record it hung
  // under one of them after the run's last write would otherwise hold it back
  // as a record that stays; with them, in cascade, what hangs from them; after
  // them, what one of them points at through a lookup the org restricts the
  // delete by, an asset a case of the run names. The removal makes the first
  // once it has read the run's records: a child it deletes under one of them
  // restamps that record when a roll-up counts it, which read afterwards was a
  // change since the run.
  const parts = args.sweep
    ? sweepParts(
        sweepOrgOf(conn, 'sandforge clone --sweep', stop.signal),
        await cliSweepInput(conn, args.target, summary, created, await sweepTies(), {
          signal: stop.signal,
          ofTheRun,
          ...(args.sweepUser !== undefined ? { user: args.sweepUser } : {}),
        }),
        {
          includeChanged: args.includeChanged,
          // What the earlier removals of the run changed while they ran is no
          // change since the run.
          removalSpans: earlier?.removalSpans ?? [],
          ...sweepClassOptions(args),
          // What it found, said before the first delete: --sweep asked for it.
          approve: async (listing) => {
            sweepListing = listing;
            say('');
            for (const line of sweepListingLines(listing, args.target, args)) say(line);
            const hint = sweepUserHint(listing.refusal, {
              kept: summary.result.runUserId !== undefined,
              given: args.sweepUser !== undefined,
              target: args.target,
            });
            if (hint !== undefined) say(hint);
            for (const line of otherPartsSweepLines(ofTheRun, listing)) say(line);
            return undefined;
          },
        },
      )
    : undefined;

  // The sweep reads what it takes and says it here, before the lease: the
  // lease is held for the deletes alone. It deletes at its turn.
  if (parts) {
    const releaseStop = onStopSignal(interrupt);
    try {
      await parts.ask();
    } finally {
      releaseStop();
    }
    const unsaid = sweepUnsaid(parts, sweepListing);
    if (unsaid) {
      sweepListing = unsaid;
      say('');
      for (const line of sweepListingLines(unsaid, args.target, args)) say(line);
      for (const line of otherPartsSweepLines(ofTheRun, unsaid)) say(line);
    }
  }

  // What the target runs as the records go is read on what the removal and
  // the sweep delete together, before the first delete and before the lease.
  // Read before the sweep, a Flow on an asset the run never wrote refused the
  // sweep's delete after the removal had said that nothing fired. A sweep that
  // goes alone asks too; a Ctrl-C during its read asks nothing.
  const sweptObjects = parts?.takes ?? [];
  if ((takesRecords || sweptObjects.length > 0) && !stop.signal.aborted) {
    await checkTheAutomation(sweptObjects);
  }

  // A Ctrl-C during the sweep stops the removal too; with nothing of the run
  // left, the sweep goes alone, under the lease as the removal's would.
  let outcome: RunRemovalOutcome | undefined;
  /** What the removals of what the run's other parts left took, after this part's. */
  const afterOwn: RunRemovalOutcome[] = [];
  if (takesRecords) {
    outcome = await removeThePlan();
    // Stopped before its first delete, for objects the user may not delete:
    // nothing was removed.
    if (outcome.stoppedForUndeletable) {
      if (undeletableRefused) endRefused(undeletableRefused);
      process.exit(1);
    }
  } else if (parts) {
    const held = await takeTheLease();
    const releaseStop = onStopSignal(interrupt);
    try {
      await parts.first();
      await parts.afterRemoval();
    } finally {
      releaseStop();
      if (held) {
        mutedAutomation = await held.release();
        for (const line of muteLines(mutedAutomation, args.target)) say(line);
      }
    }
  }
  const sweep = parts?.result();
  if (sweep) {
    recordCliRun(args.audit, audited, {
      action: 'cleanup_delete',
      module: 'forge',
      operationId: `${operationId}-sweep`,
      orgId: org.id,
      outcome: sweep.status === 'refused' ? 'stopped' : sweep.status,
      ...(sweep.status === 'refused' ? { code: 'SWEEP_REFUSED' } : {}),
      objects: sweepAuditObjects(sweep),
      details: sweepAuditDetails(sweep, run),
      // A sweep alone has no entry of the removal's to name its mute.
      ...(!takesRecords && mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
    });
  }

  /** What the run would remove said, and what earlier removals left that it does not read as a change. */
  function sayThePlan(): void {
    for (const line of removalPlanLines(summary, plan, args)) say(line);
    for (const line of partsLeftLines(leftByOtherParts)) say(line);
    if (ownEarlier) {
      say(
        `what earlier removals of this summary left on the run's records, read from ` +
          `${removalsFile}, is not a change since the run`,
      );
    } else if (otherRun) {
      say(
        `${removalsFile} is of another run: it is not read, and what this removal leaves on ` +
          'the records, if anything, takes its place',
      );
    }
    if (ofTheRun?.earlier) {
      say(
        `what the removals of the run's other part or of its journal left on its records, read ` +
          `from ${ofTheRun.file}, is no change since the run`,
      );
    }
  }

  /**
   * What the target runs as the records go, said before the first delete, and
   * asked as the clone asks about what fires as it inserts: a removal deletes,
   * and what runs before or after a delete runs then, with what fires as an
   * activated order is set back to Draft for its delete.
   *
   * @param swept - The objects the sweep deletes records of, read with the
   *   run's own; it sets none of them back to Draft. So are the copies the
   *   platform made of the run's lines on an object the run never wrote,
   *   which the removal takes with its own.
   */
  /**
   * End the removal refused before its first delete, as a refused run ends:
   * its line names its code, and with --json stdout carries it. Refused for a
   * production org, what fires as it deletes, its mute or objects its user
   * may not delete, it said a sentence on stderr and left stdout empty.
   */
  function endRefused(refused: RunRefusal): never {
    recordRemoval({ outcome: 'stopped', code: refused.code });
    return refuseBeforeAnyRead(refused);
  }

  /**
   * End the removal refused, its line and, with --json, stdout naming its
   * code, with no entry in the audit trail: refused for another org than the
   * one the run wrote to, it deleted nothing from either and reads nothing
   * of the run. It said a sentence on stderr and left stdout empty.
   */
  function refuseBeforeAnyRead(refused: RunRefusal): never {
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedRemovalSummary(
          {
            tool: 'sandforge-clone',
            summary: args.summaryPath,
            target: args.target,
            elapsedMs: elapsedSince(t0),
          },
          refused,
        ),
      );
    }
    return process.exit(1);
  }

  /** Why the removal is refused when the org is not the one the run wrote to. */
  function otherOrgRefusal(wroteTo: string): RunRefusal {
    return {
      code: OTHER_ORG,
      message:
        `${args.target} is not the org the run wrote to (${wroteTo}), and its records are ` +
        'removed from that org only. Nothing was deleted.',
    };
  }

  async function checkTheAutomation(swept: readonly string[]): Promise<void> {
    const runObjects = [
      ...new Set(
        [...plan, ...leftByOtherParts.flatMap((left) => left.plan)].map(
          (object) => object.objectApiName,
        ),
      ),
    ];
    // The sets the target's duplicate rules made of the run's records among
    // them, which the removal takes when the run kept its user; read again,
    // with none of the run's own records left, they are all it takes.
    const removed = [
      ...new Set([
        ...objectsRemovedOf(runObjects, otherPartObjectsOf(ofTheRun), {
          userKept: runUserId !== undefined,
        }),
        ...(runObjects.length === 0 && setsAgain ? [DUPLICATE_SET_OBJECT] : []),
        ...swept,
      ]),
    ];
    const drafted = setBackToDraftOf(runObjects);
    const read = await targetAutomationReader(conn).read(args.target, removed);
    say('');
    for (const line of removalAutomationLines(read, args.target, removed.length, drafted)) {
      say(line);
    }
    // Asked to mute, the removal plans it from what it read, and asks only
    // for what still runs; refused, it deletes nothing.
    if (args.muteAutomation) {
      const draftedSet = new Set(drafted);
      try {
        removalMute = await muteForRun(async () => muteOrgOf(conn), read, {
          writes: (objectApiName, write) =>
            write === 'delete' || (write === 'update' && draftedSet.has(objectApiName)),
        });
        mutedAutomation = removalMute.muted;
        for (const line of muteLines(removalMute.muted, args.target)) say(`  ${line}`);
      } catch (err: unknown) {
        if (!isMuteRefusedError(err)) throw err;
        endRefused(err.refusal);
      }
    }
    const automation = removalMute?.automation ?? read;
    const automationStop = removalAutomationRefusal(automation, args.target, {
      drafted,
      // The sets that keep it quiet, which --mute-automation assigns under a
      // lease: never a command assigning them by hand, with the user's name.
      assign: bypassesToAssign(automation, removalBypassesOf(automation, drafted)),
      // Relayed by a command that does not mute, the mute is not offered.
      mayMute: removalMute === undefined && relayTakes('--mute-automation'),
    });
    if (automationStop && !args.acceptAutomation) {
      endRefused({ code: 'AUTOMATION_NOT_ACCEPTED', message: automationStop });
    }
  }

  /**
   * The mute's lease, taken before the first delete and given back as the
   * removal ends, whatever it ended on; none once a stop came, or for a
   * removal that mutes nothing. Refused, nothing is deleted.
   */
  async function takeTheLease() {
    const held =
      removalMute?.prepared && !stop.signal.aborted
        ? await removalMute.prepared
            .acquire(`sandforge clone --remove ${operationId}`)
            .catch((err: unknown) => {
              if (!isMuteRefusedError(err)) throw err;
              return endRefused(err.refusal);
            })
        : undefined;
    if (held) mutedAutomation = held.outcome;
    return held;
  }

  /** The removal of what is left of the run, its sweep first, recorded as it always was. */
  async function removeThePlan(): Promise<RunRemovalOutcome> {
    // The lease, taken right before the first write, once every question is
    // answered: the removal asks what to do of the records its user may not
    // delete once it has read them, and a lease taken before it kept the sets
    // assigned while the question stayed open, for nothing once it was answered
    // no. A stop before then assigns nothing.
    let held: HeldMute | undefined;
    const releaseStop = onStopSignal(interrupt);
    const span = summary.result.writtenBetween;
    // The run's span as the target dated it, as the wizard passes a history
    // entry's. A run the target did not date is dated by its records and by
    // when it ended, read on the org's clock as the removal starts.
    const runSpan = span
      ? { runStartedAt: new Date(span.first), runEndedAt: new Date(span.last) }
      : {
          runDurationMs: summary.elapsedMs,
          ...(summary.finishedAt ? { runRecordedAt: new Date(summary.finishedAt) } : {}),
        };
    let removal: RunRemovalOutcome = NOTHING_REMOVED;
    /** What it took up of each other part's records an earlier removal of that part left. */
    const ofOtherParts: Array<{ part: number; objects: ForgeUndoObjectResult[] }> = [];
    const onUndeletable = undeletableAnswer(args.leaveUndeletable, args.target, (refused) => {
      undeletableRefused = refused;
    });
    // Of the journal of a run in parts, its last part first, against its own
    // span; the parts before it then, each against its own.
    const [first, ...partsBefore] = byParts ?? [];
    const runParts = ofTheRun ?? (first ? wholeRun : undefined);
    const firstPart = ofTheRun?.part ?? first?.part.part;
    // Of a run cut and taken up, its other parts, read before the first write:
    // what this part's deletes restamp of their records is the run's doing.
    const alongside =
      runParts && firstPart !== undefined
        ? otherPartsOf(runParts, firstPart, earlier?.removalStamps ?? {})
        : [];
    const laterParts =
      runParts && firstPart !== undefined ? laterPartsOf(runParts.parts, firstPart) : [];
    try {
      if (plan.length > 0 || setsAgain) {
        const firstPlan = first ? first.plan : plan;
        removal = await removeRunRecords(removalOrg(conn, 'sandforge clone --remove'), firstPlan, {
          ...((first && machineSpanOf(first.part)) ?? runSpan),
          ...(earlier
            ? {
                removalStamps: earlier.removalStamps,
                removalSpans: earlier.removalSpans,
              }
            : {}),
          ...sweepPartsOptions(parts),
          ...(runUserId ? { runUserId } : {}),
          ...(laterParts.length > 0 ? { laterParts } : {}),
          ...(alongside.length > 0
            ? { otherParts: alongside.map((other) => other.alongside) }
            : {}),
          includeChanged: args.includeChanged,
          onUndeletable,
          beforeFirstWrite: async () => {
            held = await takeTheLease();
          },
          signal: stop.signal,
        });
      } else {
        held = await takeTheLease();
      }
      // Then what earlier removals of the run's other parts left, each part
      // read against its own span, as its own removal reads it, and told what
      // this one wrote: with this part's records gone, nothing of the run
      // holds them any more.
      const stamped: Record<string, string> = { ...earlier?.removalStamps, ...removal.stamps };
      for (const stamps of removal.otherPartStamps ?? []) Object.assign(stamped, stamps);
      // Each part's records this removal takes: one of another part that
      // stays under a record of this one is the run's own, not what the
      // target's automation made for the run.
      const takenByPart = [
        ...(firstPart !== undefined ? [{ part: firstPart, plan: first ? first.plan : plan }] : []),
        ...[...partsBefore, ...leftByOtherParts].map((left) => ({
          part: left.part.part,
          plan: left.plan,
        })),
      ];
      for (const { part, plan: left } of [...partsBefore, ...leftByOtherParts]) {
        if (removal.stoppedForUndeletable || removal.cancelled || stop.signal.aborted) break;
        // A part of the journal whose lines say no end is read over the run's
        // whole window, as the journal was before it was read part by part.
        const partSpan = machineSpanOf(part) ?? (first ? runSpan : undefined);
        if (!partSpan) continue;
        const spans = spansOf(
          earlier?.removalSpans,
          [removal, ...afterOwn].flatMap((done) => (done.span ? [done.span] : [])),
        );
        const later = laterPartsOf(runParts?.parts ?? [], part.part);
        const taken = await removeRunRecords(removalOrg(conn, 'sandforge clone --remove'), left, {
          ...partSpan,
          removalStamps: stamped,
          removalSpans: spans,
          ...(runUserId ? { runUserId } : {}),
          ...(later.length > 0 ? { laterParts: later } : {}),
          otherPartRecords: takenByPart.flatMap((taken) =>
            taken.part === part.part ? [] : taken.plan,
          ),
          includeChanged: args.includeChanged,
          onUndeletable,
          signal: stop.signal,
        });
        Object.assign(stamped, taken.stamps);
        afterOwn.push(taken);
        if (ofTheRun) ofOtherParts.push({ part: part.part, objects: taken.objects });
      }
    } finally {
      releaseStop();
      if (held) {
        mutedAutomation = await held.release();
        for (const line of muteLines(mutedAutomation, args.target)) say(line);
      }
    }
    if (ofOtherParts.length > 0) byPart = { own: removal.objects, others: ofOtherParts };
    if (removal.stoppedForUndeletable) return removal;
    // A removal after an earlier one of the summary takes what that one left,
    // as the panel records it: with when that one ended, by the org's clock.
    const leftBy = earlier?.removalSpans.at(-1)?.last;
    const objects = mergedUndoObjects(removal.objects, ...afterOwn.map((done) => done.objects));
    const cancelled = removal.cancelled || afterOwn.some((done) => done.cancelled);
    recordRemoval({
      outcome: removalAuditOutcome({ status: removalStatus(objects, cancelled) }),
      objects: removalAuditObjects(objects),
      ...(leftBy ? { leftBy } : {}),
    });
    return removal;
  }

  // Kept beside the summary whatever the removal ended on, cancelled
  // included, as the wizard adds it to the run's history. A file that cannot
  // be written is said, and the removal's own outcome stands: the next one may
  // then read what this one wrote as changes since the run.
  const swept = sweep && sweepMarkOf(sweep, new Date().toISOString(), earlier?.sweep);
  const removals = removalsAfter(
    run,
    earlier,
    outcome && byParts ? removalsOfParts([outcome, ...afterOwn]) : (outcome ?? { stamps: {} }),
    plan,
    swept,
    parts?.made ?? [],
    parts?.late ?? [],
    parts?.gone ?? [],
  );
  // The journal's own removal asks for every part of the run, as one.
  if (removals && inParts && !ofTheRun) {
    removals.partsRemoved = inParts.parts.map((part) => part.part);
  }
  const failure = removals ? writeWhole(removalsFile, removals, true) : undefined;
  if (failure) {
    process.stderr.write(
      `What this removal left on the run's records could not be kept in ${removalsFile} ` +
        `(${failure}): a later --remove of this summary may keep a record this removal wrote ` +
        'to as changed since the run, which --include-changed then takes.\n',
    );
  }
  // Of a run cut and taken up, what this removal took and left is kept beside
  // the run's journal too, for the removals of its other parts and of the
  // journal: what this part's deletes restamped of another part's records is
  // what the removal of that part reads as no change since the run.
  if (ofTheRun?.part !== undefined && outcome && !outcome.stoppedForUndeletable) {
    const done = [outcome, ...afterOwn];
    const stamps: Record<string, string> = {};
    for (const one of done) {
      for (const each of [one.stamps, ...(one.otherPartStamps ?? [])]) Object.assign(stamps, each);
    }
    const ofTheRunNow = runRemovalsAfter(ofTheRun, {
      stamps,
      spans: done.flatMap((one) => (one.span ? [one.span] : [])),
      gone: done.flatMap((one) => one.gone),
      parts: [ofTheRun.part, ...leftByOtherParts.map((left) => left.part.part)],
    });
    const notKept = ofTheRunNow ? writeWhole(ofTheRun.file, ofTheRunNow, true) : undefined;
    if (notKept) {
      process.stderr.write(
        `What this removal left on the run's records could not be kept in ${ofTheRun.file} ` +
          `(${notKept}): a later --remove of the run's other part or of its journal may keep a ` +
          'record this removal wrote to as changed since the run, which --include-changed then ' +
          'takes.\n',
      );
    }
  }
  const objects = mergedUndoObjects(
    outcome?.objects ?? [],
    ...afterOwn.map((done) => done.objects),
  );
  const cancelled = outcome?.cancelled === true || afterOwn.some((done) => done.cancelled);
  const status = removalStatusWithSweep(
    outcome ? removalStatus(objects, cancelled) : 'success',
    sweep,
  );
  if (ofTheRun?.part !== undefined) keptForParts = heldByOtherParts(ofTheRun, objects);
  // A run the target dated only by the records its journal names, or never:
  // read again once they went, a sweep of it may have no window to look in.
  if (undated && !args.sweep && objects.some((object) => (object.heldByAutomation ?? 0) > 0)) {
    windowUntold = (await datedFromItsJournal(conn, undated)).result.writtenBetween === undefined;
  }
  output(status, objects, org.id, removals && !failure ? removalsFile : undefined, sweep);
  if (status !== 'success') process.exit(RECORDS_LEFT_EXIT);
}

// ─── --remove --preview ──────────────────────────────────────────────────────

/** What `--remove --preview` says a removal of the run would do. */
export interface CloneRemovalPreview {
  /**
   * What a removal would set out to take, as `objects` counts it: the run's
   * records, and what it reads with them as it begins and takes with them —
   * the sets the target's duplicate rules made of them, the lines the
   * platform copied under a quote the run synced. Counted from the run's
   * records alone, it said 2 629 where its objects came to 2 631, as the
   * removal then planned them.
   */
  planned: number;
  /** Per object, in the order a removal would take them: children before their parents. */
  objects: RemovalPreviewObject[];
  /** The objects whose records the user may not delete, with how many are in the org. */
  undeletable?: UndeletableObject[];
  /** The names of the users who changed records of the run since, by user Id. */
  userNames: Record<string, string>;
  /**
   * The records the target already held, which the run linked to or wrote
   * over: a removal leaves them where they are. Said with a plan, as the
   * line of `notes` that says they stay, which a pipeline read it out of.
   */
  alreadyHeld?: number;
}

/**
 * What a preview never reads, said with each: what the target's automation
 * does as the records go, and what hangs from them, which a removal reads
 * record by record at each object's turn.
 */
export const CLONE_PREVIEW_UNREAD =
  "not read by a preview: what the target's automation does as the records go — a trigger " +
  'or a flow that deletes, keeps or creates other records — and what hangs from them, which a ' +
  'removal reads at each object’s turn: a record kept for records that stay is counted with ' +
  'those to delete';

/** What `--remove --preview --json` prints: one JSON document, alone on stdout. Exported so it can be tested. */
export function clonePreviewJson(answer: {
  summary: string;
  target: string;
  targetOrgId?: string;
  includeChanged: boolean;
  preview: CloneRemovalPreview;
  /**
   * What a removal run now would be refused for, each in its own words under
   * `refusals`, and beside them, in their order, the code a removal is
   * refused with under `refusalCodes`.
   */
  refusals: readonly RunRefusal[];
  notes: readonly string[];
  elapsedMs: number;
  /** With `--sweep`, what the sweep would take, as `--sweep-list` lists it. */
  sweepListing?: ForgeSweepListing;
}): string {
  return `${JSON.stringify(
    {
      tool: 'sandforge-clone',
      version: 1,
      action: 'remove-preview',
      summary: answer.summary,
      target: answer.target,
      ...(answer.targetOrgId !== undefined ? { targetOrgId: answer.targetOrgId } : {}),
      includeChanged: answer.includeChanged,
      preview: answer.preview,
      ...(answer.sweepListing ? { sweepListing: answer.sweepListing } : {}),
      refusals: answer.refusals.map(({ message }) => message),
      refusalCodes: answer.refusals.map(({ code }) => code),
      notes: answer.notes,
      elapsedMs: answer.elapsedMs,
    },
    null,
    2,
  )}\n`;
}

/** What `--remove --preview` prints without `--json`. Exported so it can be tested. */
export function clonePreviewLines(
  preview: CloneRemovalPreview,
  refusals: readonly RunRefusal[],
  notes: readonly string[],
  includeChanged: boolean,
): string[] {
  const named = (userId: string): string => preview.userNames[userId] ?? userId;
  const lines = ['preview: what a removal would do; nothing was written'];
  for (const o of preview.objects) {
    const counts = [
      o.toDelete > 0 ? `${o.toDelete} to delete` : '',
      includeChanged && o.changedSince > 0 ? `${o.changedSince} of them changed since the run` : '',
      o.alreadyGone > 0 ? `${o.alreadyGone} gone already` : '',
      o.notVisible > 0 ? `${o.notVisible} not visible` : '',
      o.keptChanged > 0 ? `${o.keptChanged} kept, changed since the run` : '',
      o.undeletable > 0 ? `${o.undeletable} left, the user may not delete them` : '',
      o.unread > 0 ? `${o.unread} left, not read` : '',
    ].filter(Boolean);
    lines.push(
      `  ${o.objectApiName}: ${counts.join(', ') || 'nothing'} of ${o.planned}${platformCopiesWords(o)}`,
    );
    const by = Object.entries(o.changedBy).sort((a, b) => b[1] - a[1]);
    if (by.length > 0) {
      lines.push(
        `      last changed by: ${by.map(([userId, n]) => `${named(userId)} ${n}`).join(' · ')}`,
      );
    }
    for (const reason of o.reasons) lines.push(`      ${reason}`);
  }
  for (const refusal of refusals) lines.push(wouldBeRefusedLine(refusal, 'a removal'));
  return [...lines, ...notes];
}

/**
 * Say what a removal of the run would do, and do nothing (`--preview`): the
 * removal's own reading of the run's records before its first write
 * (`removeRunRecords` with `previewOnly`), what the target runs as they go,
 * and what a removal would be refused for, each under the code the removal
 * is refused with — a production org, another org than the one the run
 * wrote to, that automation without `--accept-automation`, objects the user
 * may not delete without `--leave-undeletable`. Nothing is written: not to
 * the org, not to the run's journal, whose calls under way when the run
 * stopped a removal looks for in the target first, not beside the summary;
 * and nothing is asked. A preview only reads, so a production org is read
 * and the refusal a removal would meet is said; an org that is not the one
 * the run wrote to is refused, exit 1, as the removal refuses it, under
 * `OTHER_ORG`.
 *
 * With `--sweep`, what the sweep would take is listed as `--sweep-list` lists
 * it, and what fires as its records go is read with the run's own: previewed
 * without it, `sandforge-env destroy --sweep` blocked nothing, and the
 * removal then refused the sweep's automation, the destroy stopped part way.
 */
async function previewRemoval(
  args: RemoveArgs,
  read: RunSummary,
  say: (line: string) => void,
  t0: number,
): Promise<void> {
  let summary = read;
  const notes: string[] = [];
  /** With --sweep, what the sweep would take, once read. */
  let sweepListing: ForgeSweepListing | undefined;
  const answer = (
    preview: CloneRemovalPreview,
    refusals: readonly RunRefusal[],
    orgId?: string,
  ) => {
    notes.push(CLONE_PREVIEW_UNREAD);
    if (args.json) {
      process.stdout.write(
        clonePreviewJson({
          summary: args.summaryPath,
          target: args.target,
          ...(orgId !== undefined ? { targetOrgId: orgId } : {}),
          includeChanged: args.includeChanged,
          preview,
          refusals,
          notes,
          elapsedMs: elapsedSince(t0),
          ...(sweepListing ? { sweepListing } : {}),
        }),
      );
      return;
    }
    say('');
    for (const line of clonePreviewLines(preview, refusals, notes, args.includeChanged)) say(line);
    say(`\ndone in ${elapsedSince(t0)}ms`);
  };

  say(`sandforge clone --remove  ${args.summaryPath}  --preview  of ${args.target}`);
  if (summary.targetOrgId === undefined && summary.target !== args.target) {
    process.stderr.write(
      `The run wrote to ${summary.target}, and its records are read in that org only: ` +
        `give --target ${summary.target}.\n`,
    );
    process.exit(2);
  }
  /** The org, reached once: before the plan when the run's journal has calls to look for. */
  let reached: { conn: Connection; org: TypedOrg } | undefined;
  const reach = async (): Promise<{ conn: Connection; org: TypedOrg }> => {
    if (reached) return reached;
    const conn = makeConn(await loadOrg(args.target));
    const org = await typeOrg(conn);
    if (summary.targetOrgId !== undefined && !sameRecord(summary.targetOrgId, org.id)) {
      const refused = {
        code: OTHER_ORG,
        message:
          `${args.target} is not the org the run wrote to (${summary.targetOrgId}): its records ` +
          'are read in that org only. Nothing of the run was read.',
      };
      process.stderr.write(`${refusedLine(refused)}\n`);
      if (args.json) {
        process.stdout.write(
          refusedRemovalSummary(
            {
              tool: 'sandforge-clone',
              action: 'remove-preview',
              summary: args.summaryPath,
              target: args.target,
              elapsedMs: elapsedSince(t0),
            },
            refused,
          ),
        );
      }
      process.exit(1);
    }
    reached = { conn, org };
    return reached;
  };
  // The calls the run had under way when it stopped, looked for in the target
  // as the removal looks for them before it plans, and said as it says them:
  // read only — the jobs left open too, which the removal aborts once their
  // hour is past — and kept nowhere, so the removal finds the journal as it
  // was. Live, a preview right after a run was killed as its Bulk API job
  // opened said only that the journal named calls under way; the removal run
  // next named the job, open, and when it would abort it. What the removal
  // would keep of them as the run's is said, not counted: the counts below
  // are of what the summary names.
  const journalOfRun = summary.journal;
  if (
    journalOfRun !== undefined &&
    existsSync(journalOfRun) &&
    nodeRunJournal(journalDirOf()).callsInFlightAt(journalOfRun) > 0
  ) {
    const { conn } = await reach();
    const reconciled = await nodeRunJournal(journalDirOf()).reconcileAt(
      journalOfRun,
      inFlightTargetOf(conn, { leaveOpen: true }),
      { keep: false },
    );
    notes.push(...inFlightLines(reconciled, args.target, 'preview'));
  }
  const unreachable = (summary.result.mayHaveBeenWritten ?? []).reduce(
    (sum, { sourceIds }) => sum + sourceIds.length,
    0,
  );
  if (unreachable > 0) {
    notes.push(
      `${unreachable} record(s) a call of the run may have written before its answer was lost ` +
        'may be in the org, under ids the run never learned: no removal reaches them',
    );
  }
  const created = removalPlan(summary);
  if (created.length === 0) {
    notes.push('The run created no record: there is nothing of it to remove.');
    answer({ planned: 0, objects: [], userNames: {} }, []);
    return;
  }
  // What earlier removals of the summary took, and left on the run's records:
  // read, never written, as the removal reads it before its first delete.
  const removalsFile = removalsPath(args.summaryPath);
  let removalsText: string | undefined;
  try {
    removalsText = readFileSync(removalsFile, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      process.stderr.write(
        `${removalsFile} cannot be read: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(2);
    }
  }
  const before = readEarlierRemovals(removalsText, runKey(created));
  if ('refusal' in before) {
    process.stderr.write(`${removalsFile} ${before.refusal}\n`);
    process.exit(2);
  }
  // A run cut and taken up: what the removals of its other parts, and of its
  // journal, left is read as the removal reads it.
  const inParts = await runInPartsOf(summary);
  if (inParts && 'refusal' in inParts) {
    process.stderr.write(`${inParts.refusal}\n`);
    process.exit(2);
  }
  const ofTheRun =
    inParts && resolvePath(removalsFile) !== resolvePath(inParts.file) ? inParts : undefined;
  const earlier = earlierOfTheRun(before.earlier, ofTheRun?.earlier);
  const ownPlan = forgeRemovalPlanLeft({
    objects: created,
    removalLeft: before.earlier?.removalLeft,
  });
  const plan = stillLeft(ownPlan, ofTheRun?.earlier?.removalLeft);
  const leftByOtherParts = ofTheRun ? partsLeft(ofTheRun) : [];
  const count = (objects: readonly ForgeRunObjectRecords[]): number =>
    objects.reduce((sum, object) => sum + object.ids.length, 0);
  if (count(created) > count(ownPlan)) {
    notes.push(
      `${count(created) - count(ownPlan)} record(s) removed by an earlier --remove of this summary`,
    );
  }
  if (count(ownPlan) > count(plan)) {
    notes.push(
      `${count(ownPlan) - count(plan)} record(s) removed by an earlier --remove of the run's ` +
        'other part or of its journal',
    );
  }
  for (const { part, plan: left } of leftByOtherParts) {
    notes.push(
      `with them, ${count(left)} record(s) of the run's part ${part.part} an earlier --remove ` +
        'of that part left, read against that part, once these are gone',
    );
  }
  // Asked to take what changed since the run, the preview reads again the
  // sets the target's duplicate rules made of the run's records, as the
  // removal does (`setsAgain`).
  const setsAgain = args.includeChanged && summary.result.runUserId !== undefined;
  // A sweep still has the run's window to look in.
  if (plan.length === 0 && leftByOtherParts.length === 0 && !args.sweep && !setsAgain) {
    notes.push('nothing left of the run to remove');
    answer({ planned: 0, objects: [], userNames: {} }, []);
    return;
  }

  const { conn, org } = await reach();
  const refusals: RunRefusal[] = [];
  const production = productionRefusal(args.target, org, 'remove');
  if (production) refusals.push({ code: 'PRODUCTION_TARGET', message: production });
  summary = await datedFromItsJournal(conn, summary);
  // With --sweep, what it would take, listed as the removal lists it before
  // its first delete; nothing is deleted.
  if (args.sweep) {
    sweepListing = await listSweep(
      sweepOrgOf(conn, 'sandforge clone --remove --preview --sweep'),
      await cliSweepInput(
        conn,
        args.target,
        summary,
        created,
        await summarySweepTies(org.id, args.target, summary, created, earlier, ofTheRun),
        { ofTheRun, ...(args.sweepUser !== undefined ? { user: args.sweepUser } : {}) },
      ),
      earlier?.removalSpans ?? [],
    );
    say('');
    for (const line of sweepListingLines(sweepListing, args.target, args, true)) say(line);
    const hint = sweepUserHint(sweepListing.refusal, {
      kept: summary.result.runUserId !== undefined,
      given: args.sweepUser !== undefined,
      target: args.target,
    });
    if (hint !== undefined) say(hint);
    for (const line of otherPartsSweepLines(ofTheRun, sweepListing)) say(line);
  }
  // What the target runs as a removal takes the run back, and as its sweep
  // deletes, read and said as the removal says it before its first delete.
  const runObjects = [
    ...new Set(
      [...plan, ...leftByOtherParts.flatMap((left) => left.plan)].map(
        (object) => object.objectApiName,
      ),
    ),
  ];
  const swept = sweepListing ? sweepTakenObjects(sweepListing, args) : [];
  const removed = [
    ...new Set([
      ...objectsRemovedOf(runObjects, otherPartObjectsOf(ofTheRun), {
        userKept: summary.result.runUserId !== undefined,
      }),
      ...(runObjects.length === 0 && setsAgain ? [DUPLICATE_SET_OBJECT] : []),
      ...swept,
    ]),
  ];
  const drafted = setBackToDraftOf(runObjects);
  const automation = await targetAutomationReader(conn).read(args.target, removed);
  say('');
  for (const line of removalAutomationLines(automation, args.target, removed.length, drafted)) {
    say(line);
  }
  const automationStop = removalAutomationRefusal(automation, args.target, {
    drafted,
    assign: bypassesToAssign(automation, removalBypassesOf(automation, drafted)),
    mayMute: !args.muteAutomation && relayTakes('--mute-automation'),
  });
  if (automationStop && !args.acceptAutomation) {
    refusals.push({ code: 'AUTOMATION_NOT_ACCEPTED', message: automationStop });
  }
  // Nothing of the run left, the sweep goes alone.
  if (plan.length === 0 && leftByOtherParts.length === 0 && !setsAgain) {
    notes.push('nothing left of the run to remove');
    answer({ planned: 0, objects: [], userNames: {} }, refusals, org.id);
    return;
  }
  if (plan.length === 0 && leftByOtherParts.length === 0) {
    notes.push(
      "nothing left of the run's own records to remove: the duplicate record sets the target's " +
        'rules made of them are read again, and taken changed since the run',
    );
  }

  // Ctrl-C stops the reads before the next one; nothing is said of a preview
  // stopped part way.
  const stop = new AbortController();
  let stoppedBy: StopSignal | undefined;
  const releaseStop = onStopSignal((signal) => {
    stoppedBy = signal;
    stop.abort();
  });
  const span = summary.result.writtenBetween;
  const runSpan = span
    ? { runStartedAt: new Date(span.first), runEndedAt: new Date(span.last) }
    : {
        runDurationMs: summary.elapsedMs,
        ...(summary.finishedAt ? { runRecordedAt: new Date(summary.finishedAt) } : {}),
      };
  let outcome: RunRemovalOutcome;
  /** What the previews of what the run's other parts left say, after this part's. */
  const afterOwn: RunRemovalOutcome[] = [];
  // The journal of a run cut and taken up, read whole: each part against its
  // own span, the last first, as its removal reads it.
  const [first, ...partsBefore] = (inParts && !ofTheRun ? journalPartsOf(inParts, plan) : []) ?? [];
  const runParts = ofTheRun ?? (first ? inParts : undefined);
  const firstPart = ofTheRun?.part ?? first?.part.part;
  const laterParts =
    runParts && firstPart !== undefined ? laterPartsOf(runParts.parts, firstPart) : [];
  // The run's other parts, as the removal hands them over: the opportunity
  // whose quote a part synced may be another's, and the lines the platform
  // copied onto that quote are counted then, as the removal takes them.
  // Live, the resume's preview had none, and its removal deleted them.
  const alongside =
    runParts && firstPart !== undefined
      ? otherPartsOf(runParts, firstPart, earlier?.removalStamps ?? {})
      : [];
  const takenByPart = [
    ...(firstPart !== undefined ? [{ part: firstPart, plan: first ? first.plan : plan }] : []),
    ...[...partsBefore, ...leftByOtherParts].map((left) => ({
      part: left.part.part,
      plan: left.plan,
    })),
  ];
  try {
    outcome = await removeRunRecords(
      removalOrg(conn, 'sandforge clone --remove --preview'),
      first ? first.plan : plan,
      {
        ...((first && machineSpanOf(first.part)) ?? runSpan),
        ...(earlier
          ? { removalStamps: earlier.removalStamps, removalSpans: earlier.removalSpans }
          : {}),
        ...(laterParts.length > 0 ? { laterParts } : {}),
        ...(alongside.length > 0 ? { otherParts: alongside.map((other) => other.alongside) } : {}),
        // The user the run wrote as, as the removal is given it: what it
        // takes beside the run's records — the sets the target's duplicate
        // rules made of them — is said as the removal would take it.
        ...(summary.result.runUserId ? { runUserId: summary.result.runUserId } : {}),
        includeChanged: args.includeChanged,
        previewOnly: true,
        signal: stop.signal,
      },
    );
    for (const { part, plan: left } of [...partsBefore, ...leftByOtherParts]) {
      const partSpan = machineSpanOf(part) ?? (first ? runSpan : undefined);
      if (!partSpan || !outcome.preview || stop.signal.aborted) continue;
      const later = laterPartsOf(runParts?.parts ?? [], part.part);
      afterOwn.push(
        await removeRunRecords(removalOrg(conn, 'sandforge clone --remove --preview'), left, {
          ...partSpan,
          ...(earlier
            ? { removalStamps: earlier.removalStamps, removalSpans: earlier.removalSpans }
            : {}),
          ...(later.length > 0 ? { laterParts: later } : {}),
          ...(summary.result.runUserId ? { runUserId: summary.result.runUserId } : {}),
          otherPartRecords: takenByPart.flatMap((taken) =>
            taken.part === part.part ? [] : taken.plan,
          ),
          includeChanged: args.includeChanged,
          previewOnly: true,
          signal: stop.signal,
        }),
      );
    }
  } finally {
    releaseStop();
  }
  const preview =
    outcome.preview && afterOwn.every((done) => done.preview)
      ? {
          objects: mergedPreviewObjects(
            outcome.preview.objects,
            ...afterOwn.map((done) => done.preview?.objects ?? []),
          ),
          userNames: Object.assign(
            {},
            outcome.preview.userNames,
            ...afterOwn.map((done) => done.preview?.userNames ?? {}),
          ) as Record<string, string>,
        }
      : undefined;
  if (!preview) {
    process.stderr.write(
      'interrupted: the preview stopped before it was through, and wrote nothing\n',
    );
    process.exit(stopExitCode(stoppedBy ?? 'SIGINT'));
  }
  const undeletable = [outcome, ...afterOwn].flatMap((done) => done.undeletable ?? []);
  if (undeletable.length > 0 && !args.leaveUndeletable) {
    const named = undeletable.map((o) => `${o.objectApiName} (${o.records} records)`).join(', ');
    refusals.push({
      code: UNDELETABLE_NOT_LEFT,
      message:
        `The user SandForge connects as may not delete the records of ${named} in ` +
        `${args.target}: a removal stops before its first delete, unless given ` +
        '--leave-undeletable, which removes the rest and leaves those.',
    });
  }
  // As the removal says it with its plan: run for real, the removal said
  // what stays, and the preview read first to know what it takes did not.
  const withPlan = plan.length > 0 || leftByOtherParts.length > 0;
  if (withPlan) notes.push(heldRecordsStayLine(summary));
  answer(
    {
      planned: preview.objects.reduce((sum, object) => sum + object.planned, 0),
      objects: preview.objects,
      ...(undeletable.length > 0 ? { undeletable } : {}),
      userNames: preview.userNames,
      ...(withPlan ? { alreadyHeld: heldRecordsStaying(summary) } : {}),
    },
    refusals,
    org.id,
  );
}

/**
 * A summary taken from a run's journal alone, dated as the target dated the
 * run's writes (`writtenBetween`, read by `ForgeRunJournal.writtenBetweenAt`,
 * as the panel dates a run a closed window stopped): from when the first
 * record its journal says it created was created to its last write — the last
 * record it created, or, later, the last it wrote to since, a lookup the
 * second pass filled in or a status given back, as that record was last
 * modified, no later than the journal's last line allows. Built from the
 * journal, a summary said no window, and `--remove <journal> --sweep` was
 * refused for want of one. Read from the recycle bin when the org holds none
 * of them live. A summary that says its window, or whose journal names no
 * record the target holds, live or in its recycle bin, is left as it is.
 * Exported so it can be tested.
 */
export async function datedFromItsJournal(
  conn: Pick<Connection, 'query'>,
  summary: RunSummary,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<RunSummary> {
  if (summary.result.writtenBetween || summary.journal === undefined) return summary;
  if (!existsSync(summary.journal)) return summary;
  // A run whose records a removal took is dated from the recycle bin, which
  // still holds them, as a sweep after its removal is made: dated from the
  // org alone, `--sweep-list` of the journal once the run was removed was
  // refused, "The target did not date this run's writes" (exit 3).
  const inTheBin: Pick<Connection, 'query'> = {
    query: ((soql: string) => conn.query(soql, { scanAll: true })) as Connection['query'],
  };
  const writtenBetween =
    (await journals.writtenBetweenAt(summary.journal, conn)) ??
    (await journals.writtenBetweenAt(summary.journal, inTheBin));
  if (!writtenBetween) return summary;
  return { ...summary, result: { ...summary.result, writtenBetween } };
}

/** Whether two ids name the same record, whichever length each is written in. */
function sameRecord(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

/** What `--verify` was given. */
export interface VerifyArgs {
  /** The summary a run printed with `--json`, saved to a file. */
  summaryPath: string;
  /** sf CLI alias of the org the run wrote to. */
  target: string;
  /** sf CLI alias of the org the run read from; absent, the summary's. */
  source: string | undefined;
  /** Print the verification as JSON on stdout, and every other line on stderr. */
  json: boolean;
  /** The file the verification's entry in the audit trail goes to; undefined = no entry. */
  audit: string | undefined;
  /** Read the values of a run that anonymized too (`--values`). */
  values: boolean;
  /** With `--values`, the file its attestation is written to. */
  out?: string;
  /** With `--values`, the most requests both orgs are sent. */
  maxRequests?: number;
}

/** The flags a verification reads. */
const VERIFY_FLAGS: ReadonlySet<string> = new Set([
  '--verify',
  '--target',
  '--source',
  '--values',
  '--out',
  '--max-requests',
  '--json',
  '--audit',
]);

/** The flags of a verification that take a value. */
const VERIFY_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--verify',
  '--target',
  '--source',
  '--out',
  '--max-requests',
  '--audit',
]);

/**
 * The command line of a verification read and checked; exits on `--help` or
 * a bad flag. A flag of the clone or of a removal is refused rather than
 * ignored: `--include-changed` beside `--verify` would read as a removal.
 * Exported so it can be tested.
 */
export function parseVerifyArgs(argv: string[]): VerifyArgs {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  const get = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    const value = i >= 0 ? args[i + 1] : undefined;
    return value !== undefined && !value.startsWith('--') ? value : undefined;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (VERIFY_VALUE_FLAGS.has(arg)) {
      if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) i++;
      continue;
    }
    if (!VERIFY_FLAGS.has(arg)) {
      process.stderr.write(
        `--verify takes --target, --source, --values, --out, --max-requests, --json and --audit, ` +
          `not "${arg}". Run with --help for usage.\n`,
      );
      process.exit(2);
    }
  }
  const summaryPath = get('--verify');
  const target = get('--target');
  if (!summaryPath || !target || (args.includes('--source') && !get('--source'))) {
    process.stderr.write(
      '--verify takes the file a run printed its --json summary to, --target the org the run ' +
        'wrote to, and --source, when given, the org it read from. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  const values = args.includes('--values');
  const apart = ['--out', '--max-requests'].filter((flag) => args.includes(flag));
  if (!values && apart.length > 0) {
    process.stderr.write(
      `${apart.join(' and ')} go with --values: they write and bound the reading of the run's ` +
        'values. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  const out = values ? outOf(get('--out')) : undefined;
  const maxRequests = values ? maxRequestsOf(get('--max-requests')) : undefined;
  return {
    summaryPath,
    target,
    source: get('--source'),
    json: args.includes('--json'),
    audit: auditArg(args),
    values,
    ...(out !== undefined ? { out } : {}),
    ...(maxRequests !== undefined ? { maxRequests } : {}),
  };
}

/**
 * The rows a run wrote again without the fields the target refused, as its
 * summary names them: read apart from what a removal reads, and nothing from
 * a summary that names none or names them otherwise.
 */
const writtenWithoutSchema = z.object({
  result: z.object({
    writtenWithoutFields: z.array(
      z.object({
        objectApiName: z.string().regex(API_NAME_RE),
        fields: z.array(z.object({ field: z.string().regex(API_NAME_RE) })),
      }),
    ),
  }),
});

/**
 * The lookups a run left empty on a lookup filter's refusal, by record, as
 * its summary names them: read apart from what a removal reads, and nothing
 * from a summary that names none or names them otherwise.
 */
const leftEmptySchema = z.object({
  result: z.object({
    lookupsLeftEmptyByFilter: z.array(
      z.object({
        objectApiName: z.string().regex(API_NAME_RE),
        field: z.string().regex(API_NAME_RE),
        records: z.number().int().nonnegative(),
        recordIds: z.array(summaryIdSchema),
      }),
    ),
  }),
});

/** The exit code each verdict leaves. */
const VERDICT_EXIT: Readonly<Record<ForgeRunVerification['verdict'], number>> = {
  verified: 0,
  partial: 3,
  unstable: 4,
};

/**
 * What a verification found, as the command says it: the verdict and how
 * many readings it took, then per object the records there and those not,
 * the lookups checked and those that do not hold, the records changed since
 * the run, and what could not be checked. Exported so it can be tested.
 */
export function verificationLines(verification: ForgeRunVerification, target: string): string[] {
  const lines = [
    verification.verdict === 'unstable'
      ? `verification: UNSTABLE — no two of ${verification.attempts} readings of ${target} agreed: ` +
        "something still writes to the run's records; verify again once it is done"
      : `verification: ${verification.verdict.toUpperCase()} (${verification.attempts} readings of ${target})`,
    // Of a clone from records, its roots the run wrote or linked to, and of
    // them those the target holds.
    ...(verification.roots
      ? [`  roots: ${verification.roots.inTarget} of ${verification.roots.of} in ${target}`]
      : []),
  ];
  const changed: string[] = [];
  for (const o of verification.objects) {
    if (o.error !== undefined) {
      lines.push(`  ${o.objectApiName}: not read (${o.error})`);
      continue;
    }
    const missing = [
      o.deleted > 0 ? `${o.deleted} in the recycle bin` : '',
      o.notVisible > 0 ? `${o.notVisible} neither there nor in the recycle bin, out of sight` : '',
    ].filter(Boolean);
    // The lookups the run or the target explains, counted apart from those that broke.
    const leftEmpty = o.linksLeftEmptyByFilter ?? 0;
    const byAutomation = o.linksSetByAutomation ?? 0;
    const byTheRun = o.linksLeftEmptyByTheRun ?? 0;
    const explained = [
      byTheRun > 0 ? `${byTheRun} left empty by the run, as it said` : '',
      leftEmpty > 0 ? `${leftEmpty} left empty by the target's lookup filter, as the run said` : '',
      byAutomation > 0 ? `${byAutomation} set by the target's automation during the run` : '',
    ].filter(Boolean);
    const held = o.linksChecked - o.linksBroken - leftEmpty - byAutomation - byTheRun;
    const withTheirRecord = o.withTheirRecord ?? 0;
    const links =
      o.linksUnchecked !== undefined
        ? `lookups not checked (${o.linksUnchecked})`
        : o.linksChecked === 0
          ? 'no lookup the run set to check'
          : o.linksBroken === 0 && explained.length === 0
            ? `lookups: ${o.linksChecked} checked, all hold`
            : `lookups: ${o.linksChecked} checked, ` +
              [
                ...(o.linksBroken > 0 ? [`${o.linksBroken} do not hold`] : [`${held} hold`]),
                ...explained,
              ].join(', ');
    lines.push(
      // An object the run wrote none of has a line for what the platform
      // wrote of it with the run's records: the contact role of an
      // opportunity created with its contact. "0 of 0 there" said nothing.
      o.expected === 0 && withTheirRecord > 0
        ? `  ${o.objectApiName}: none written by the run, and ${withTheirRecord} written by ` +
            'the platform with their record there'
        : `  ${o.objectApiName}: ${o.present} of ${o.expected} there` +
            (missing.length > 0 ? `, ${missing.join(', ')}` : '') +
            (withTheirRecord > 0
              ? `, and ${withTheirRecord} written by the platform with their record`
              : '') +
            `; ${links}`,
    );
    for (const link of o.brokenLinks) {
      lines.push(
        link.found === null
          ? `      ${link.recordId}: ${link.field} is empty, the run set it to ${link.expected}`
          : `      ${link.recordId}: ${link.field} points at ${link.found}, the run set it to ${link.expected}`,
      );
    }
    for (const link of o.explainedLinks ?? []) {
      lines.push(
        link.cause === 'automation'
          ? `      ${link.recordId}: ${link.field} points at ${link.found ?? ''}, which the ` +
              `target's automation created during the run; the run set it to ${link.expected}`
          : link.cause === 'run'
            ? `      ${link.recordId}: ${link.field} is empty: left empty by the run, as it ` +
              `said, rather than set to ${link.expected}`
            : `      ${link.recordId}: ${link.field} is empty: the target's lookup filter refused ` +
              `${link.expected}, and the run left it empty`,
      );
    }
    if (o.recycleBinUnread !== undefined) {
      lines.push(`      the recycle bin could not be read (${o.recycleBinUnread})`);
    }
    if ((o.moreInTheWindow ?? 0) > 0) {
      lines.push(
        `      ${o.moreInTheWindow} more ${o.objectApiName} record(s) were created in ${target} ` +
          "during the run by the run's user than the run wrote" +
          (withTheirRecord > 0 ? ' and the platform wrote with its records' : '') +
          ": the target's automation, another session writing as that user, or a call written twice",
      );
    }
    for (const change of o.changedRecords) {
      changed.push(
        `      ${o.objectApiName} ${change.recordId}: modified ${change.modifiedAt}` +
          (change.modifiedById ? ` by ${change.modifiedById}` : ''),
      );
    }
  }
  const changedCount = verification.objects.reduce((sum, o) => sum + o.changed, 0);
  if (changedCount > 0) {
    lines.push(
      `changed since the run: ${changedCount} record(s), which --remove keeps unless --include-changed`,
      ...changed,
    );
  }
  if (verification.linksUnchecked !== undefined) {
    lines.push(`lookups not checked: ${verification.linksUnchecked}`);
  }
  return lines;
}

/**
 * Verify what a run created, from the summary it printed with `--json`: the
 * verification the wizard runs from a run's results (`RunVerifier`), on the
 * records the summary says the run created, the lookups of a sample of them
 * checked against the source records in the org the run read from. Exported
 * so it can be tested.
 *
 * The summary is read and checked before any org is contacted; the target
 * must be the org the run wrote to. Nothing is written to either org. Exits
 * 0 when verified, 3 when partial, 4 when unstable, 2 on a bad command line
 * or a summary that cannot be read, 1 when the verification could not run.
 */
export async function verifyMain(argv: string[] = process.argv): Promise<void> {
  const t0 = Date.now();
  const args = parseVerifyArgs(argv);
  const say = (line: string): void => (args.json ? console.error(line) : console.log(line));

  let text: string;
  try {
    text = readFileSync(args.summaryPath, 'utf8');
  } catch (err: unknown) {
    process.stderr.write(
      `--verify ${args.summaryPath} cannot be read: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(2);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Not JSON: the summary's own reading says so below.
  }
  const dryRun = z.object({ tool: z.literal('sandforge-clone'), dryRun: z.literal(true) });
  if (dryRun.safeParse(raw).success) {
    process.stderr.write(
      `--verify ${args.summaryPath} is the summary of a dry run, which wrote nothing to the ` +
        'target: there is nothing of it to verify.\n',
    );
    process.exit(2);
  }
  const refused = refusalOfSummary(raw, 'sandforge-clone');
  if (refused) {
    process.stderr.write(
      `--verify ${args.summaryPath} ${refusedSummaryWords(refused, 'verify')}\n`,
    );
    process.exit(2);
  }
  const read = await runSummaryOfFile(args.summaryPath, text, args.target);
  if ('refusal' in read) {
    process.stderr.write(`--verify ${args.summaryPath} ${read.refusal}\n`);
    process.exit(2);
  }
  // What the run anonymized, for --values, read before any org is contacted.
  const anonymized = args.values ? valuesOfSummary(raw, args.summaryPath) : undefined;
  if (anonymized && 'refusal' in anonymized) {
    process.stderr.write(`--values: ${args.summaryPath} ${anonymized.refusal}\n`);
    process.exit(2);
  }
  let { summary } = read;
  if (summary.targetOrgId === undefined && summary.target !== args.target) {
    process.stderr.write(
      `The run wrote to ${summary.target}, and its records are verified in that org only: ` +
        `give --target ${summary.target}.\n`,
    );
    process.exit(2);
  }
  const created = removalPlan(summary);
  if (created.length === 0) {
    say('The run created no record: there is nothing of it to verify.');
    return;
  }
  // What earlier removals of the summary left on the run's records, kept
  // beside it: no change since the run. A file that cannot be read is said,
  // and the verification goes on without it.
  let removalStamps: Readonly<Record<string, string>> | undefined;
  const removalsFile = removalsPath(args.summaryPath);
  let removalsText: string | undefined;
  try {
    removalsText = readFileSync(removalsFile, 'utf8');
  } catch {
    // No removal kept anything beside the summary.
  }
  const earlier = readEarlierRemovals(removalsText, runKey(created));
  let records = created;
  if ('refusal' in earlier) say(`${removalsFile} ${earlier.refusal}`);
  else {
    removalStamps = earlier.earlier?.removalStamps;
    // What an earlier --remove took is not looked for, as the panel verifies
    // what a run's history entry says is left: it read as missing.
    records = forgeRemovalPlanLeft({ objects: created, removalLeft: earlier.earlier?.removalLeft });
    if (records.length === 0) {
      say(
        'An earlier --remove of this summary took every record the run created: there is nothing of it to verify.',
      );
      return;
    }
  }
  const written = writtenWithoutSchema.safeParse(raw);
  const leftEmpty = leftEmptySchema.safeParse(raw);

  say(`sandforge clone --verify  ${args.summaryPath}  in ${args.target}`);
  const session = await loadOrg(args.target);
  const conn = makeConn(session);
  const org = await typeOrg(conn);
  if (summary.targetOrgId !== undefined && !sameRecord(summary.targetOrgId, org.id)) {
    // Under its code, as the removal of the same summary is refused: it said
    // a sentence with no code on stderr and left stdout empty.
    const refused = {
      code: OTHER_ORG,
      message:
        `${args.target} is not the org the run wrote to (${summary.targetOrgId}), and its ` +
        'records are verified in that org only. Nothing of the run was read.',
    };
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedRemovalSummary(
          {
            tool: 'sandforge-clone',
            action: 'verify',
            summary: args.summaryPath,
            target: args.target,
            elapsedMs: elapsedSince(t0),
          },
          refused,
        ),
      );
    }
    process.exit(1);
  }
  summary = await datedFromItsJournal(conn, summary);
  // Of a clone from records, its roots by their source ids, as its journal
  // names them: how many of those it wrote or linked to the target holds.
  const roots =
    summary.roots !== undefined && summary.journal !== undefined && existsSync(summary.journal)
      ? (await nodeRunJournal(journalDirOf()).readAt(summary.journal, 'all'))?.roots
      : undefined;
  const sourceAlias = args.source ?? summary.source;
  let source: SourceOrg | { unavailable: string };
  try {
    source = verifiedOrg(makeConn(await loadOrg(sourceAlias)), 'sandforge clone --verify source');
  } catch (err: unknown) {
    source = {
      unavailable: `the org the run read from, ${sourceAlias}, could not be reached: ${extractErrorMessage(err)}`,
    };
  }
  /** The verification's entry in the audit trail, with --audit, as the panel records one. */
  const audited = new Map([[org.id, { alias: args.target, username: session.username }]]);
  const recordVerification = (run: Pick<WriteRun, 'outcome' | 'verdict' | 'details'>) =>
    recordCliRun(args.audit, audited, {
      action: 'forge_verify',
      module: 'forge',
      operationId: `sandforge-clone-${randomUUID()}`,
      orgId: org.id,
      ...run,
    });
  let verification: ForgeRunVerification;
  try {
    verification = await new RunVerifier({
      target: verifiedOrg(conn, 'sandforge clone --verify'),
      source,
    }).verify({
      records,
      remapTable: summary.result.remapTable,
      ...(summary.result.writtenBetween
        ? {
            runStartedAt: new Date(summary.result.writtenBetween.first),
            runEndedAt: new Date(summary.result.writtenBetween.last),
          }
        : summary.finishedAt
          ? { runRecordedAt: new Date(summary.finishedAt) }
          : {}),
      ...(removalStamps ? { removalStamps } : {}),
      ...(written.success
        ? { writtenWithout: writtenWithoutByObject(written.data.result.writtenWithoutFields) }
        : {}),
      ...(leftEmpty.success
        ? { leftEmptyByFilter: leftEmpty.data.result.lookupsLeftEmptyByFilter }
        : {}),
      // What a clone of the whole org leaves empty and says so, and what the
      // platform wrote with the run's records: verified from its journal on a
      // scratch org, the synced quote read as a broken lookup and the person
      // accounts' contacts as ten created besides, every record there.
      leftEmptyByTheRun: lookupsLeftEmptyByTheRun(summary.wholeOrg === true),
      ...(summary.result.withTheirRecordSourceIds
        ? { withTheirRecord: summary.result.withTheirRecordSourceIds }
        : {}),
      ...(roots ? { roots: { objectApiName: roots.objectApiName, sourceIds: roots.ids } } : {}),
    });
  } catch (err: unknown) {
    recordVerification({ outcome: 'failure' });
    throw err;
  }
  recordVerification({
    outcome: verification.verdict === 'verified' ? 'success' : 'partial',
    verdict: verification.verdict,
    details: verificationTotals(verification),
  });
  if (!args.json) {
    for (const line of verificationLines(verification, args.target)) console.log(line);
  }
  // The values of a run that anonymized, under the lines of its records:
  // the source read again by the ids the run's id map keeps.
  const masking = anonymized
    ? await verifyValuesOfRun(anonymized.values, {
        records,
        remapTable: summary.result.remapTable,
        source: 'unavailable' in source ? source : { org: source, name: sourceAlias },
        target: {
          org: verifiedOrg(conn, 'sandforge clone --verify --values'),
          name: args.target,
          ...(org.sandbox ? { type: 'Sandbox' } : org.edition ? { type: org.edition } : {}),
        },
        ...(args.out !== undefined ? { out: args.out } : {}),
        ...(args.maxRequests !== undefined ? { maxRequests: args.maxRequests } : {}),
        say,
        audit: (verified) =>
          recordCliRun(args.audit, audited, {
            action: 'masking_verify',
            module: 'forge',
            operationId: verified.verificationId,
            orgId: org.id,
            outcome: auditOutcomeOf(verified.verdict),
            objects: [],
            details: { run: verified.backupId, ...cloneMaskingAuditDetails(verified) },
          }),
      })
    : undefined;

  if (args.json) {
    process.stdout.write(
      JSON.stringify(
        {
          tool: 'sandforge-clone',
          version: 1,
          action: 'verify',
          summary: args.summaryPath,
          target: args.target,
          targetOrgId: org.id,
          source: sourceAlias,
          result: verification,
          ...(masking?.verification ? { masking: masking.verification } : {}),
          elapsedMs: elapsedSince(t0),
        },
        null,
        2,
      ) + '\n',
    );
  } else {
    console.log(`\ndone in ${elapsedSince(t0)}ms`);
  }
  // A value left, or values not all read, is the verification's first word:
  // `sandforge dataops verify`'s exit code; else the records' own.
  const code =
    masking !== undefined && masking.code !== 0 ? masking.code : VERDICT_EXIT[verification.verdict];
  if (code !== 0) process.exit(code);
}

/** The events that end an object, after which the summary file says what the run created. */
const OBJECT_ENDS: ReadonlySet<ForgeProgressEvent['status']> = new Set([
  'done',
  'error',
  'stopped',
]);

/**
 * What a clone Ctrl-C stopped says last: that it was stopped, and what
 * --remove takes it back from. Exported so it can be tested.
 *
 * @param summaryPath - The file --summary wrote, when it was given.
 */
export function interruptedLine(summaryPath: string | undefined): string {
  return summaryPath
    ? `interrupted: the clone stopped before it was through; ${summaryPath} says what it created, ` +
        `and --remove ${typedWord(summaryPath)} takes it back`
    : 'interrupted: the clone stopped before it was through; the summary above says what it ' +
        'created, and --remove takes it back from that summary saved to a file (--json)';
}

/** An object a clone starts from, and how its command line named it. */
export interface CloneRoot {
  objectApiName: string;
  /** `--object Report`, or `--record <id>`. */
  named: string;
}

/**
 * What the removal of a clone of the whole org says of its sweep when none is
 * asked: it is off. The run's window spans the hours it wrote in, and a
 * sweep looks at {@link SWEEP_LOOK_BOUND} objects at most, of the hundreds
 * such a run writes: what the target's automation made for it is listed or
 * taken only on asking, never by default. Nothing for any other run, or once
 * a sweep, or its listing, is asked. Exported so it can be tested.
 */
export function wholeOrgSweepLine(
  summary: Pick<RunSummary, 'wholeOrg'>,
  args: Pick<RemoveArgs, 'sweep' | 'sweepList'>,
): string | undefined {
  if (summary.wholeOrg !== true || args.sweep || args.sweepList) return undefined;
  return (
    `the sweep is off for a clone of the whole org: its window spans the hours the run wrote ` +
    `in, and a sweep looks at ${SWEEP_LOOK_BOUND} objects at most; ` +
    `${sweepOptionWords('--sweep-list')} lists what the target's automation made for it, and ` +
    `${sweepOptionWords('--sweep')} takes it`
  );
}

/** The code of a clone refused for an object to start from that no user can create. */
export const ROOT_NEVER_CREATED = 'ROOT_NEVER_CREATED';

/** The code a clone of tables is refused with when it names one no clone writes, exit 2. */
export const TABLE_NEVER_CLONED = 'TABLE_NEVER_CLONED';

/** What a refusal for a root says it did not do: the target's metadata alone was read. */
const NO_RECORD_READ = 'No record was read or written.';

/**
 * Why a clone may not start from `roots`: one of them no user can create in
 * the target, so nothing of what the clone starts from could be written, and
 * nothing hung from it either. Nothing when each may be created, or the target
 * did not say. Read before a row of either org, from the target's describe of
 * each root, and only for one its user may not create, from what the target
 * says of who may (`whyNotCreatableOver`) — unless every copy leaves it out by
 * name already.
 *
 * Run from a report, a clone read the source's reports and its dry run said
 * Report BLOCKING, asking the target's administrator to tick Create on it.
 * Exported so it can be tested.
 */
export async function rootNeverCreatedRefusal(
  roots: readonly CloneRoot[],
  target: string,
  read: {
    /** Whether the target's user may create the object's records; throws when it would not describe it. */
    createable: (objectApiName: string) => Promise<boolean>;
    whyNot: (objectApiNames: readonly string[]) => Promise<ReadonlyMap<string, NotCreatableBy>>;
  },
): Promise<RunRefusal | undefined> {
  const closed: CloneRoot[] = [];
  for (const root of roots) {
    try {
      if ((await read.createable(root.objectApiName)) === false) closed.push(root);
    } catch {
      // A target that would not describe it says so at the run's own describe.
    }
  }
  if (closed.length === 0) return undefined;
  const leftOut = closed.find((root) => isNeverCopied(root.objectApiName));
  if (leftOut) {
    const object = leftOut.objectApiName;
    return {
      code: ROOT_NEVER_CREATED,
      message:
        `${leftOut.named}: SandForge never copies ${object} records, setup or the platform's own, ` +
        `and ${target}'s user may not create them: a clone has nothing to write of what it ` +
        `starts from. ${NO_RECORD_READ}`,
    };
  }
  let answered: ReadonlyMap<string, NotCreatableBy>;
  try {
    answered = await read.whyNot(closed.map((root) => root.objectApiName));
  } catch {
    return undefined;
  }
  for (const root of closed) {
    const by = answered.get(root.objectApiName);
    if (by === undefined || !noUserCreates(by)) continue;
    const object = root.objectApiName;
    const who =
      by === 'platform'
        ? 'the platform writes them itself'
        : "not even one with Modify All Data: they are setup the org keeps as records, or the platform's own";
    return {
      code: ROOT_NEVER_CREATED,
      message:
        `${root.named}: no user can create ${object} records in ${target}, ${who}, and a clone ` +
        `has nothing to write of what it starts from. ${NO_RECORD_READ}`,
    };
  }
  return undefined;
}

/**
 * Why a clone may not start from the record or the query of `roots`: one of
 * an object no clone writes, whoever may create it — a profile, a permission
 * set, a record type —, said with what to start from and where what it
 * stands for is set up. Nothing when each may be cloned. A table of one is
 * refused under its own code (`neverClonedTableRefusal`). Read from the
 * object alone, before a row of either org.
 *
 * Only an object no user can create was refused as a root: a record of a
 * profile, which the target lets its administrator create, gave a dry run
 * that would insert one profile, and its environment's plan proposed to
 * create it. Exported so it can be tested.
 */
export function neverClonedRootRefusal(roots: readonly CloneRoot[]): RunRefusal | undefined {
  const env = relayedByAnEnvironment();
  for (const root of roots) {
    const words = neverClonedRootWords(root.objectApiName, {
      users: env ? 'a users resource of the file' : 'sandforge users',
      // An environment copies no file.
      ...(env ? {} : { files: 'and give --files to copy its files' }),
    });
    if (words !== undefined) {
      return { code: ROOT_NEVER_CREATED, message: `${root.named}: ${words} ${NO_RECORD_READ}` };
    }
  }
  return undefined;
}

/** The root of a clone from a query: the object after its FROM. */
function cloneRootOfQuery(objectApiName: string): CloneRoot {
  return { objectApiName, named: `--query (FROM ${objectApiName})` };
}

/**
 * The objects a clone starts from: each table named, the object after the
 * FROM of the query that chooses its records, or the object the record is
 * of — the records named, of one object — as the source's global describe
 * tells it by the record's key prefix. None when the source names no object
 * of that prefix, or would not list its objects: discovery says so.
 */
async function cloneRootsOf(
  args: Pick<CliArgs, 'record' | 'tables' | 'source'> & Partial<Pick<CliArgs, 'roots'>>,
  describeGlobal: (orgId: string) => Promise<Array<{ name: string; keyPrefix?: string | null }>>,
): Promise<CloneRoot[]> {
  if (args.tables) {
    return args.tables.map(({ objectApiName }) => ({
      objectApiName,
      named: `--object ${objectApiName}`,
    }));
  }
  if (args.roots?.query) return [cloneRootOfQuery(args.roots.query.objectApiName)];
  const record = args.record ?? '';
  if (record === '') return [];
  const prefix = record.slice(0, 3);
  let listed: Array<{ name: string; keyPrefix?: string | null }>;
  try {
    listed = await describeGlobal(args.source);
  } catch {
    return [];
  }
  const object = listed.find((entry) => entry.keyPrefix === prefix)?.name;
  if (!object) return [];
  const named = args.roots?.ids;
  return [
    {
      objectApiName: object,
      named:
        named !== undefined
          ? `--record ${named.length} times (${object} records)`
          : `--record ${record} (a ${object})`,
    },
  ];
}

/**
 * What reads who may be given Create in an org (`readCreateFacts`) through
 * the command's connections and describes, which the run keeps: the describe
 * of `ObjectPermissions` costs the read of the gaps nothing after it.
 */
function createFactsDepsOf(
  conns: ReadonlyMap<string, Connection>,
  describe: (orgId: string, objectName: string) => Promise<DescribeSObjectResult>,
  described: ReadonlySet<string>,
): CreateFactsDeps {
  const conn = (orgId: string): Connection => {
    const c = conns.get(orgId);
    if (!c) throw new Error(`No connection for ${orgId}`);
    return c;
  };
  return {
    describeFields: async (orgId, objectName) => {
      const sent = !described.has(`${orgId}::${objectName}`);
      return { fields: (await describe(orgId, objectName)).fields.map(gapFieldOf), sent };
    },
    query: async (orgId, soql) =>
      answerOf(
        {
          query: async (q) => conn(orgId).query<Record<string, unknown>>(q),
          queryMore: async (url) => conn(orgId).queryMore<Record<string, unknown>>(url),
        },
        soql,
      ),
  };
}

/** The connection the command holds to an org, by its alias. */
function connOf(conns: ReadonlyMap<string, Connection>, orgId: string): Connection {
  const c = conns.get(orgId);
  if (!c) throw new Error(`No connection for ${orgId}`);
  return c;
}

/**
 * The objects a Bulk API job does not write while the run applies the
 * target's assignment rules: a job names no assignment rule, where a REST
 * write asks for them (`forgeWriteHeaders`). As the panel's run leaves them.
 */
const ASSIGNED_BY_RULES: ReadonlySet<string> = new Set(['Lead', 'Case']);

/**
 * How a clone of the whole org sends a large object as Bulk API jobs, as the
 * panel's composition does: each job through `forgeBulkWrite`, on the run's
 * own job limiter, its calls counted with the connection's; the objects an
 * active duplicate rule of the target watches read once, which no job can
 * waive. A job closed and not read back — the org may be writing it still —
 * is noted for the wait before the mute is given back, and counted as a
 * write, which keeps the checkpoint taken first. Exported so it can be tested.
 *
 * @param wrote - Told when the target took a write of a job.
 */
export function wholeOrgWriteDeps(
  conns: ReadonlyMap<string, Connection>,
  args: Pick<CliArgs, 'dryRun' | 'applyAssignmentRules'>,
  lostJobs: LostBulkJobs | undefined,
  wrote: () => void,
): Pick<ForgeExecutorDeps, 'bulkWriteRecords' | 'duplicateRuleObjects'> {
  return {
    bulkWriteRecords: async (orgId, objectName, operation, records, options) => {
      // A dry run sends no job: the executor never asks one of it.
      if (args.dryRun) throw new Error('A dry run sends no Bulk API job.');
      if (args.applyAssignmentRules && ASSIGNED_BY_RULES.has(objectName)) {
        return {
          answers: [],
          rows: [],
          unmatchedIds: [],
          untouched: {
            reason: "the run applies the target's assignment rules, which a job cannot",
            unsupported: true,
          },
          requests: 0,
        };
      }
      try {
        const answer = await forgeBulkWrite(
          jsforceBulk(connOf(conns, orgId)),
          options.bulkManager,
          objectName,
          operation,
          records,
          {
            ...(options.externalIdField ? { externalIdField: options.externalIdField } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.onOpened ? { onOpened: options.onOpened } : {}),
          },
        );
        if (answer.unmatchedIds.length > 0 || answer.answers.some((a) => a.success)) wrote();
        return answer;
      } catch (err: unknown) {
        // Closed and not read back: every row of it may be in the target.
        if (err instanceof BulkJobLostError) {
          wrote();
          lostJobs?.note({
            orgId,
            objectApiName: objectName,
            ...(err.jobId ? { jobId: err.jobId } : {}),
          });
        }
        throw err;
      }
    },
    duplicateRuleObjects: async (orgId) => objectsUnderDuplicateRules(connOf(conns, orgId)),
  };
}

/**
 * Wait for the Bulk API jobs a clone of the whole org closed and could not
 * read back to end, before its mute is given back: the org goes on writing
 * such a job whatever became of the call that sent it, and given back
 * first, the mute let its rows go in with every flow and trigger it was
 * asked to keep quiet. Bounded (`LOST_JOBS_WAIT_MS`); the jobs still running
 * past it are said, and handed back. Exported so it can be tested.
 */
export async function lostJobsBeforeTheMute(
  lostJobs: Pick<LostBulkJobs, 'since' | 'stillRunning'> | undefined,
  target: string,
  say: (line: string) => void,
): Promise<LostBulkJob[]> {
  const lost = lostJobs?.since(0, target) ?? [];
  if (!lostJobs || lost.length === 0) return [];
  say(
    `waiting for ${lost.length} Bulk API job(s) the run could not read back to end, ` +
      'before the mute is given back…',
  );
  const still = await lostJobs.stillRunning(lost);
  if (still.length > 0) {
    const named = still
      .map((job) => `${job.objectApiName}${job.jobId ? ` (${job.jobId})` : ''}`)
      .join(', ');
    say(
      `warning: ${still.length} Bulk API job(s) were still running as the mute was given ` +
        `back: ${named}; their records may have gone in with the target's automation on`,
    );
  }
  return still;
}

/** A query on the Tooling API of one of the command's orgs, every page of it. */
async function toolingAnswerOf(
  conns: ReadonlyMap<string, Connection>,
  orgId: string,
  soql: string,
): Promise<QueryAnswer> {
  const c = conns.get(orgId);
  if (!c) throw new Error(`No connection for ${orgId}`);
  return answerOf(
    {
      query: async (q) => c.tooling.query<Record<string, unknown>>(q),
      queryMore: async (url) => c.tooling.queryMore<Record<string, unknown>>(url),
    },
    soql,
  );
}

/**
 * Run one clone from the given command line, or one removal under `--remove`;
 * exported so its flag checks can be tested.
 */
export async function main(argv: string[] = process.argv): Promise<void> {
  await sweepSamplePlansPastTheirDay();
  if (argv.slice(2).includes('--verify')) return verifyMain(argv);
  if (argv.slice(2).includes('--remove')) return removeMain(argv);
  const interrupts: CloneInterrupts = {};
  try {
    await cloneMain(argv, interrupts);
  } finally {
    // However the clone ended, a refusal at one of its gates included, its
    // Ctrl-C goes with it, and so does the lock it held on its journal.
    interrupts.release?.();
    interrupts.journalLock?.release();
  }
}

/**
 * Remove the plans of samples that dry runs drew a day or more ago, in
 * `forge-samples/` of the journal directory, as the clone starts, whatever
 * it is asked: they hold a production's ids, which no run takes up past
 * their day. Swept only as a sample was drawn, the plan of a dry run no run
 * followed stayed on the machine for as long as no other sample was drawn.
 * The plan a run keeps beside its journal goes with the journal. What
 * cannot be removed is said, and the clone goes on.
 */
async function sweepSamplePlansPastTheirDay(): Promise<void> {
  const storagePath = journalDirOf();
  try {
    await sweepSamplePlans(storagePath, new Date());
  } catch (err: unknown) {
    process.stderr.write(
      'The plans of samples drawn a day ago or more could not all be removed from ' +
        `${joinPath(storagePath, 'forge-samples')} (${extractErrorMessage(err)}).\n`,
    );
  }
}

/**
 * How a clone hears Ctrl-C, and the lock it holds on the journal it writes,
 * for {@link main} to let them go however the clone ends.
 */
interface CloneInterrupts {
  release?: () => void;
  journalLock?: LinkedLock;
}

/**
 * Thrown from the write gate when Ctrl-C came while the checkpoint asked
 * first was taken: nothing of it was kept, nothing written, and the clone
 * ends as one stopped before it started.
 */
class CheckpointTakeInterrupted extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckpointTakeInterrupted';
  }
}

/**
 * Thrown from the write gate when Ctrl-C came while the question of a clone
 * of the whole org waited on the terminal: nothing written, and the clone
 * ends as one stopped before it started.
 */
class QuestionInterrupted extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuestionInterrupted';
  }
}

/**
 * The plan of roots a clone from records is given (`--roots-plan`), read
 * before any org is reached: a run takes the roots it holds, and is refused
 * when it is not there (`ROOTS_PLAN_GONE`) or no longer as it was kept
 * (`ROOTS_PLAN_MISMATCH`), exit 2, the dry run to run first named; a dry run
 * keeps the roots it reads there, and is refused when the file there is no
 * plan, which it would put its own in the place of. Nothing for any other
 * line, or a dry run.
 */
async function rootsPlanOf(args: CliArgs, t0: number): Promise<RootPlan | undefined> {
  const file = args.roots?.plan;
  if (file === undefined) return undefined;
  const refuse = (refused: RunRefusal): never => {
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedSummary(
          {
            tool: 'sandforge-clone',
            source: args.source,
            target: args.target,
            dryRun: args.dryRun,
            elapsedMs: elapsedSince(t0),
          },
          refused,
        ),
      );
    }
    return process.exit(2);
  };
  const dryRun = `${commandOf('clone')} … --dry-run --roots-plan ${file}`;
  if (args.dryRun) {
    if (!existsSync(file)) return undefined;
    try {
      await openRootPlan(file);
    } catch (err: unknown) {
      if (!(err instanceof RootPlanError)) throw err;
      // A plan whose ids changed is a plan all the same: the dry run's own goes in its place.
      let isPlan = false;
      try {
        const kept = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> | null;
        isPlan = kept?.['version'] === 1 && Array.isArray(kept['ids']);
      } catch {
        // Not JSON: no plan.
      }
      if (!isPlan) {
        process.stderr.write(
          `--roots-plan ${file} exists, and is no plan of roots: a dry run puts the records ` +
            'it chooses in its place. Give another file, or move it.\n',
        );
        process.exit(2);
      }
    }
    return undefined;
  }
  try {
    return await openRootPlan(file);
  } catch (err: unknown) {
    if (!(err instanceof RootPlanError)) throw err;
    return refuse(
      err.fault === 'gone'
        ? {
            code: 'ROOTS_PLAN_GONE',
            message:
              `--roots-plan ${file}: no plan of roots is there. The dry run keeps the records ` +
              `its query chooses there, for the run to write those and no other: run ${dryRun} ` +
              'first. Nothing was read or written.',
          }
        : {
            code: 'ROOTS_PLAN_MISMATCH',
            message:
              `--roots-plan ${file}: ${err.message} Run ${dryRun} again, and give the run the ` +
              'plan it keeps. Nothing was read or written.',
          },
    );
  }
}

/** One clone from the given command line: see {@link main}. */
async function cloneMain(argv: string[], interrupts: CloneInterrupts): Promise<void> {
  const t0 = Date.now();
  let args = parseArgs(argv);
  /** A clone of the whole org (`--depth all`): no record, no table, every object the target can take. */
  const wholeOrg = args.depth === 'all';
  // In --json mode stdout carries the summary alone, for a parser to read: a
  // CI job that saved it to a file read the progress lines in front of the
  // JSON, and failed on them. What the run says on the way goes to stderr.
  const say = (line: string): void => (args.json ? console.error(line) : console.log(line));
  say(`sandforge clone  ${args.source} -> ${args.target}  ${cloneInputLine(args)}`);
  for (const line of choicesLines(args)) say(line);
  // A run taken up copies the files it was begun copying, --resume given
  // without --files: its journal keeps them, as it keeps its mute. Lost, the
  // records the part taken up wrote went without their files; given again
  // otherwise than the run began, the resume is refused as set up otherwise.
  if (args.resume && args.files === undefined) {
    const journals = nodeRunJournal(journalDirOf());
    const head = await journals.headAt(resumedJournalPath(args.resume, journals));
    if (head?.resume?.files) {
      args = { ...args, files: head.resume.files };
      say('files: copied as the run taken up was begun, with --files');
    }
  }
  // The plan of roots a run takes (`--roots-plan`), opened before any org is
  // reached; a dry run keeps the roots it reads there, in place of what a
  // dry run before it kept, never in place of a file that is no plan.
  const rootsPlan = await rootsPlanOf(args, t0);

  const sourceOrg = await loadOrg(args.source);
  const targetOrg = await loadOrg(args.target);
  /**
   * How the run was set up and let through, as the panel's entry says it: its
   * anonymization, its contact points, its decisions, what fired as it
   * inserted, and what --accept-automation let through. A command-line run
   * goes without the Review screen.
   */
  let audit: ForgeRunAudit | undefined;
  const runAudit = (): ForgeRunAudit =>
    (audit ??= new ForgeRunAudit(
      {
        ...cloneInputOf(args),
        depth: args.depth,
        sourceOrgId: args.source,
        targetOrgId: args.target,
        anonymizePII: args.anonymize,
        ...modeOfRun(args),
        keepContactPoints: args.keepContactPoints,
        skipEmpty: true,
        batchSize: 'auto',
        excludedObjects: args.excludedObjects,
        ...args.decisions,
      },
      { reviewSkipped: true },
    ));
  const conns = new Map<string, Connection>();
  conns.set(args.source, makeConn(sourceOrg));
  conns.set(args.target, makeConn(targetOrg));
  // Every request the command sends each org, from its first read to its
  // last write, the checkpoint's connection's among the target's: what the
  // summary's `apiRequests` says each was sent, beside what the gate priced,
  // as a seed's says it. The org's own `/limits` count every client of it,
  // read a minute or two late.
  const sentTo = new Map<string, Array<() => number>>(
    [...conns].map(([org, conn]) => [org, [countRequests(conn)]]),
  );
  const sentOf = (org: string): number =>
    (sentTo.get(org) ?? []).reduce((sum, sent) => sum + sent(), 0);
  // Typed before discovery reads a row, so a production target is refused
  // before the run has cost anything. A dry run and a listing only read.
  let targetOrgId: string | undefined;
  /**
   * The orgs the run's entry in the audit trail names, by their own ids: the
   * target once typed, the source typed for it alone.
   */
  const audited = new Map<string, AuditedOrg>();
  let sourceOrgId: string | undefined;
  const operationId = `sandforge-clone-${randomUUID()}`;
  /** A real run's entry; a dry run, a listing and a rehearsal write nothing, and record nothing. */
  /** What the run muted of the target's automation, asked with --mute-automation. */
  let mutedAutomation: MutedAutomation | undefined;
  const recordClone = (run: Omit<WriteRun, 'action' | 'module' | 'operationId' | 'orgId'>) => {
    if (targetOrgId === undefined || args.dryRun || args.listObjects || args.rehearse) return;
    // Of a sample, how it was drawn and what it keeps, once its gate saw it.
    const fit = audit?.fit();
    recordCliRun(args.audit, audited, {
      action: 'forge_execute',
      module: 'forge',
      operationId,
      orgId: targetOrgId,
      ...run,
      ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
      ...(fit ? { fit } : {}),
    });
  };
  /** The target as its Organization record says it is, once typed. */
  let typedTarget: TypedOrg | undefined;
  if (!args.dryRun && !args.listObjects) {
    const target = await typeOrg(conns.get(args.target)!);
    typedTarget = target;
    targetOrgId = target.id;
    audited.set(target.id, { alias: args.target, username: targetOrg.username });
    if (!args.rehearse) {
      sourceOrgId = (await typeOrg(conns.get(args.source)!).catch(() => undefined))?.id;
      if (sourceOrgId)
        audited.set(sourceOrgId, { alias: args.source, username: sourceOrg.username });
    }
    const refusal = productionRefusal(args.target, target, 'clone');
    if (refusal) {
      recordClone({ outcome: 'stopped', code: 'PRODUCTION_TARGET', context: runAudit().context() });
      process.stderr.write(`${refusal}\n`);
      process.exit(1);
    }
  }
  // A clone of the whole org copies a production org's personal data
  // anonymized unless told otherwise: the source is typed for it, from its
  // Organization record, as the target is. A copy of a whole production
  // otherwise landed with every name, address and number it holds.
  /** The source's own id, of a clone of the whole org: what a sample's plan is drawn of. */
  let sourceSalesforceId: string | undefined;
  if (wholeOrg) {
    const typed = await typeOrg(conns.get(args.source)!);
    sourceSalesforceId = typed.id;
    const production = productionRefusal(args.source, typed, 'clone') !== undefined;
    if (production && !args.anonymizeGiven) {
      args = { ...args, anonymize: true };
      if (args.files && !args.files.acceptedAsIs) {
        process.stderr.write(
          `--files: ${args.source} is a production org, whose personal data a clone of the ` +
            'whole org anonymizes unless --no-anonymize is given, and the content of a file ' +
            'cannot be anonymized: add --files-as-is to accept that files are copied as they ' +
            'are, give --no-anonymize, or leave out --files.\n',
        );
        process.exit(2);
      }
    }
    say(
      anonymizeLine(
        args,
        production && !args.anonymizeGiven
          ? `${args.source} being a production org (--no-anonymize copies its personal data as it is)`
          : undefined,
      ),
    );
  } else {
    // Every clone says what it anonymizes, a record's and a query's too: the
    // mode was said for a clone of the whole org alone.
    say(anonymizeLine(args));
  }
  // The records a query chooses, read before anything else of the run: a
  // query that chooses none or more than the run takes is refused here, one
  // statement of the source sent, nothing of the target read.
  const rootsFirst = await rootsChosenFirst(
    args,
    async (soql) => {
      const c = conns.get(args.source)!;
      return (
        await queryAllPages<Record<string, unknown>>(
          {
            query: async (q) => c.query<Record<string, unknown>>(q),
            queryMore: async (url) => c.queryMore<Record<string, unknown>>(url),
          },
          soql,
          FORGE_ROOTS_MAX + 1,
        )
      ).records;
    },
    rootsPlan,
  );
  if (rootsFirst && 'refused' in rootsFirst) {
    const { refused } = rootsFirst;
    recordClone({ outcome: 'stopped', code: refused.code, context: runAudit().context() });
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedSummary(
          {
            tool: 'sandforge-clone',
            source: args.source,
            target: args.target,
            dryRun: args.dryRun,
            elapsedMs: elapsedSince(t0),
            apiRequests: cloneApiRequestsJson(
              { target: sentOf(args.target), source: sentOf(args.source) },
              {},
            ),
          },
          refused,
        ),
      );
    }
    process.exit(1);
  }
  const rootsChosen = rootsFirst?.chosen;
  // An owner mapping to a user the target holds inactive, or holds no user
  // of, is refused here, before discovery reads the source and before the
  // target's automation is read. Refused only once the executor had the run,
  // a clone printed what the target runs and then said "Nothing was read or
  // written." A listing writes nothing, and gives no record an owner.
  if (!args.listObjects) {
    const ownersRefused = await ownerMapRefusalOf(
      args.ownerMappings,
      async (soql) => (await conns.get(args.target)!.query<Record<string, unknown>>(soql)).records,
    );
    if (ownersRefused) {
      recordClone({ outcome: 'stopped', code: ownersRefused.code, context: runAudit().context() });
      const refused = { code: ownersRefused.code, message: ownersRefused.message };
      process.stderr.write(`${refusedLine(refused)}\n`);
      if (args.json) {
        process.stdout.write(
          refusedSummary(
            {
              tool: 'sandforge-clone',
              source: args.source,
              target: args.target,
              dryRun: args.dryRun,
              elapsedMs: elapsedSince(t0),
              apiRequests: cloneApiRequestsJson(
                { target: sentOf(args.target), source: sentOf(args.source) },
                {},
              ),
            },
            refused,
          ),
        );
      }
      process.exit(1);
    }
  }
  // The checkpoint the run takes of what it writes before its first write:
  // scoped at the write gate once the rows are read, taken once the gate lets
  // them through and before the mute's lease, kept or deleted as the run
  // ends. A dry run says what it would hold and cost, and takes nothing. It
  // reads the target through a connection of its own: the run's calls stay
  // the run's.
  const checkpoints: CommandCheckpoints | undefined = args.checkpointFirst
    ? commandCheckpoints({
        module: 'forge',
        operationId,
        request: args.checkpointFirst,
        session: targetOrg,
        org: checkpointOrgOf(targetOrg, typedTarget ?? (await typeOrg(conns.get(args.target)!))),
        connect: (org) => {
          const own = makeConn(org);
          sentTo.get(args.target)?.push(countRequests(own));
          return own;
        },
        journalDir: journalDirOf(),
        say,
      })
    : undefined;
  // Every request either org is sent: the run's calls are the record types'
  // read for it and those sent while the executor has it, as the extension
  // counts them; discovery's and the preflight's are not.
  const requestsOf = [...conns.values()].map(countRequests);
  const requestsSent = (): number => requestsOf.reduce((sum, sent) => sum + sent(), 0);

  const config: ForgeConfig = {
    ...cloneInputOf(args),
    depth: args.depth,
    customDepth: args.depth === 'custom' ? args.customDepth : undefined,
    sourceOrgId: args.source,
    targetOrgId: args.target,
    anonymizePII: args.anonymize,
    ...modeOfRun(args),
    skipEmpty: true,
    batchSize: 'auto',
    // A table is counted under its filter, as the panel's discovery of a query
    // counts the object after FROM: a count of the whole table would say an
    // empty filter's table held rows. A whole org counts each object so too.
    ...((args.tables || wholeOrg) && Object.keys(args.objectSoqlFilters).length > 0
      ? { objectSoqlFilters: args.objectSoqlFilters }
      : {}),
    // A whole org leaves out what --exclude-object names before it counts:
    // left out after discovery, an object was counted and described all the
    // same, and took its place under the 1950 one run writes.
    ...(wholeOrg && args.excludedObjects.length > 0
      ? { excludedObjects: args.excludedObjects }
      : {}),
  };

  const piiDetector = new PIIDetector();
  // The describes sent, which the read of the target's gaps does not count again.
  const described = new Set<string>();
  const describe = describeOnce(async (orgId, name) => {
    described.add(`${orgId}::${name}`);
    const c = conns.get(orgId);
    if (!c) throw new Error(`No connection for ${orgId}`);
    return c.sobject(name).describe();
  });
  /** The source's global describe, read once by org. */
  const globalDescribes = new Map<string, Promise<GlobalObject[]>>();
  const discoveryDeps: GraphDiscoveryDeps = {
    describeObject: async (orgId, name) => adaptDescribe(await describe(orgId, name)),
    // A count asked to take every row — a whole org's tasks and events —
    // goes through the org's `queryAll`, as the panel's does: through
    // `query`, it left out every activity the org archived.
    queryCount: async (orgId, soql, _signal, options) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      const r = await c.query(soql, options?.all ? { scanAll: true } : undefined);
      return r.totalSize;
    },
    // As the extension's discovery reads them: no label, and a text field
    // named for an email address or a phone number read from its API name.
    detectPII: (fields) => personalFieldsByApiName(piiDetector, fields),
    // How the org classifies its fields in Setup, read for a run that anonymizes.
    readFieldClassification: async (orgId, objects) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return readOrgClassification(toolingReadOf(c), objects);
    },
    describeGlobal: (orgId) => {
      // Read once: what the record to clone is an object of is asked before
      // discovery, which asks it again.
      let listed = globalDescribes.get(orgId);
      if (!listed) {
        const c = conns.get(orgId);
        if (!c) throw new Error(`No connection for ${orgId}`);
        // A walk reads the names and the key prefixes alone; a whole org
        // settles its objects by what the user may do with each, as the
        // panel's describe gives it.
        listed = c.describeGlobal().then((r) =>
          r.sobjects.map((s): GlobalObject =>
            wholeOrg
              ? {
                  name: s.name,
                  keyPrefix: s.keyPrefix ?? null,
                  queryable: s.queryable,
                  createable: s.createable,
                  updateable: s.updateable,
                  deletable: s.deletable,
                  customSetting: s.customSetting,
                  layoutable: s.layoutable,
                }
              : { name: s.name, keyPrefix: s.keyPrefix ?? null },
          ),
        );
        globalDescribes.set(orgId, listed);
      }
      return listed;
    },
    // What a whole org reads beside: the names the target's Tooling API
    // serves (metadata, never copied), the source's own figure of each
    // object's records, kept for one it could not count in time, and who may
    // be given Create in the target.
    ...(wholeOrg
      ? {
          toolingObjects: async (orgId: string) => {
            const c = conns.get(orgId);
            if (!c) throw new Error(`No connection for ${orgId}`);
            return (await c.tooling.describeGlobal()).sobjects.map((sobject) => sobject.name);
          },
          recordCounts: async (orgId: string) => {
            const c = conns.get(orgId);
            if (!c) throw new Error(`No connection for ${orgId}`);
            return c.request<unknown>(`/services/data/v${c.version}/limits/recordCount`);
          },
          createFacts: async (orgId: string) =>
            (await readCreateFacts(createFactsDepsOf(conns, describe, described), orgId)).facts,
        }
      : {}),
  };

  // An object no user can create is none to start a clone from: refused with
  // its code before a row of either org is read, never said BLOCKING after
  // discovery read the source's reports.
  const roots = await cloneRootsOf(args, discoveryDeps.describeGlobal);
  const rootRefused =
    (await rootNeverCreatedRefusal(roots, args.target, {
      createable: async (name) => (await describe(args.target, name)).createable !== false,
      whyNot: (names) =>
        whyNotCreatableOver(
          (orgId, soql) => toolingAnswerOf(conns, orgId, soql),
          async (orgId) =>
            (await readCreateFacts(createFactsDepsOf(conns, describe, described), orgId)).facts,
        )(args.target, names),
    })) ??
    // A record or a query of an object no clone writes, which a user may
    // create all the same: a profile. A table of one is refused below.
    (args.tables === undefined ? neverClonedRootRefusal(roots) : undefined);
  if (rootRefused) {
    recordClone({ outcome: 'stopped', code: rootRefused.code, context: runAudit().context() });
    process.stderr.write(`${refusedLine(rootRefused)}\n`);
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            tool: 'sandforge-clone',
            source: args.source,
            target: args.target,
            dryRun: args.dryRun,
            refused: rootRefused,
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        )}\n`,
      );
    }
    process.exit(1);
  }
  // A table no clone writes, refused before a row of either org is read with
  // what it is: never reached by discovery, it was refused after it with
  // "raise --depth or --max-nodes", which reaches it no better. Exit 2, a
  // line to give otherwise.
  const neverCloned = (args.tables ?? []).flatMap(({ objectApiName }) => {
    const refusal = neverClonedTableRefusal(objectApiName);
    return refusal !== undefined ? [refusal] : [];
  });
  if (neverCloned.length > 0) {
    const refused = {
      code: TABLE_NEVER_CLONED,
      message: `${neverCloned.join(' ')} ${NO_RECORD_READ}`,
    };
    recordClone({ outcome: 'stopped', code: refused.code, context: runAudit().context() });
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedSummary(
          {
            tool: 'sandforge-clone',
            source: args.source,
            target: args.target,
            dryRun: args.dryRun,
            elapsedMs: elapsedSince(t0),
          },
          refused,
        ),
      );
    }
    process.exit(2);
  }

  say('discovery…');
  const discovery = new GraphDiscoveryService(discoveryDeps);
  const beforeDiscovery = { source: sentOf(args.source), target: sentOf(args.target) };
  const discovered = wholeOrg
    ? await discoverTheWholeOrg(discovery, config, say)
    : await discovery.discover(
        config,
        args.maxNodes === undefined ? undefined : { maxNodes: args.maxNodes },
      );
  // What discovery cost each org, said: of a whole org it lists every object,
  // counts each and describes those that hold records, and a dry run on a
  // scratch org sent the source 246 requests that nothing named.
  const discoveryRequests = {
    source: sentOf(args.source) - beforeDiscovery.source,
    target: sentOf(args.target) - beforeDiscovery.target,
  };
  if (wholeOrg) say(discoveryRequestsLine(discoveryRequests, args.source, args.target));
  const root = wholeOrg ? undefined : discovered.nodes[0]?.objectApiName;
  if (root !== undefined && args.excludedObjects.includes(root)) {
    // An environment gives no flag: the template its file names left the
    // object out, and its reader was told of a flag never given.
    process.stderr.write(
      `${envWords(`--exclude-object ${root}`, `the resource's template leaves out ${root}`)}: ` +
        `the ${args.tables ? 'first table' : 'record'} to clone is of this object, and nothing ` +
        'would be left to clone.\n',
    );
    process.exit(2);
  }
  // A table named and never reached would read nothing, and the run would say
  // it had cloned what it was given: refused before a row is read.
  const notReached = args.tables ? tablesNotReached(discovered, args.tables) : [];
  if (notReached.length > 0) {
    process.stderr.write(
      `${tablesNotReachedWords(notReached, {
        root: root ?? args.tables?.[0]?.objectApiName ?? '',
        objects: discovered.nodes.length,
        depth: args.depth,
        customDepth: args.customDepth,
        truncated: discovered.truncated === true,
        // An environment names its tables, depth and maxNodes in its file.
        env: relayedByAnEnvironment(),
      })}\n`,
    );
    process.exit(2);
  }
  // The config the run goes with: a clone of whole tables leaves out every
  // object discovery reached that the command line does not name; a clone of
  // the whole org, what --exclude-object names.
  const runConfig = args.tables
    ? tablesRunConfig(args, discovered)
    : wholeOrg
      ? wholeOrgRunConfig(args)
      : config;
  const objectsLeftOut = runConfig.excludedObjects ?? args.excludedObjects;
  // Listed as excluded and out of the plan; the run leaves them out as well,
  // and those discovery never reached, which it would otherwise add.
  const shaped = wholeOrg
    ? wholeOrgGraphOf(discovered, new Set(objectsLeftOut))
    : withTemplateFields(
        withObjectsLeftOut(discovered, new Set(objectsLeftOut)),
        args.anonymizeFields,
      );
  // A run that anonymizes takes the fields the source org classifies as
  // personal in Setup as it takes the detector's, as Review does in the
  // panel: read for the objects it writes, one Tooling request each.
  const classification = args.anonymize
    ? await discovery.readClassification(
        config.sourceOrgId,
        shaped.nodes.filter((node) => node.included).map((node) => node.objectApiName),
      )
    : undefined;
  const graph = classification ? withForgeClassification(shaped, classification, true) : shaped;
  if (classification) for (const line of forgeClassificationLines(classification)) say(line);
  if (args.anonymize) say(anonymizedFieldsLine(anonymizedFieldsOf(graph)));
  const plan = new ForgePlanGenerator().generate(graph);
  say(
    wholeOrg
      ? wholeOrgGraphLine(graph, plan, args.source)
      : graphLine(graph, plan, args.maxNodes ?? DEFAULT_MAX_NODES),
  );

  if (args.listObjects) {
    // The question a user asks when an object they expected is missing from a
    // clone: is it in the graph at all? Nothing answered it before, and the
    // answer decides whether to raise --max-nodes or to look elsewhere.
    const listed = listedObjects(graph);
    const rows = listed.map(
      (o) =>
        `  ${o.objectApiName.padEnd(42)}${String(o.recordCount).padStart(8)}` +
        `  depth ${o.depth}${o.included ? '' : '  (excluded)'}`,
    );
    say(`\nobjects in the graph (${graph.nodes.length}):`);
    say(rows.join('\n'));
    if (graph.truncated) {
      say(
        '\nThe graph was truncated: discovery stopped before it had walked ' +
          'everything. Raise --max-nodes if an object you need is missing.',
      );
    }
    // With --json the lines above go to stderr, and stdout carried nothing at
    // all: saved to a file, the listing was an empty one. stdout carries the
    // objects as JSON, as it carries a clone's summary.
    if (args.json) {
      process.stdout.write(
        JSON.stringify(
          {
            tool: 'sandforge-clone',
            version: 1,
            action: 'list-objects',
            source: args.source,
            target: args.target,
            ...(args.tables
              ? { tables: args.tables }
              : wholeOrg
                ? { wholeOrg: true }
                : { record: args.record }),
            graph: graphJson(graph, plan),
            objects: listed,
            // Of the whole org, what discovery left out of the source, each with why.
            ...(wholeOrg ? { leftOut: wholeOrgLeftOutOf(graph) } : {}),
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        ) + '\n',
      );
    }
    return;
  }

  // The fields the line leaves out, matched to the source's whatever their
  // case, read before a row is: one that names no field of the source leaves
  // nothing out, and the run would write it with every row — the email of
  // every contact the user believed kept back. A real run is refused here,
  // exit 2, a line to give otherwise; a dry run says it, as a real run would
  // be refused for it.
  const exclusionsUnmatched = await fieldExclusionsUnmatchedOf(
    args.fieldExclusions,
    graph,
    async (object) => (await describe(args.source, object)).fields.map((field) => field.name),
  );
  const exclusionsRefused: RunRefusal | undefined =
    exclusionsUnmatched.length > 0
      ? {
          code: FIELD_EXCLUSION_UNMATCHED,
          message: fieldExclusionsUnmatchedRefusal(exclusionsUnmatched, args.choicesFrom).replace(
            / Nothing was read or written\.$/,
            '',
          ),
        }
      : undefined;
  if (exclusionsRefused !== undefined && !args.dryRun) {
    recordClone({
      outcome: 'stopped',
      code: FIELD_EXCLUSION_UNMATCHED,
      context: runAudit().context(),
    });
    const refused = {
      code: FIELD_EXCLUSION_UNMATCHED,
      message: fieldExclusionsUnmatchedRefusal(exclusionsUnmatched, args.choicesFrom),
    };
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedSummary(
          {
            tool: 'sandforge-clone',
            source: args.source,
            target: args.target,
            dryRun: args.dryRun,
            elapsedMs: elapsedSince(t0),
            apiRequests: cloneApiRequestsJson(
              { target: sentOf(args.target), source: sentOf(args.source) },
              {},
              wholeOrg ? discoveryRequests : undefined,
            ),
          },
          refused,
        ),
      );
    }
    process.exit(2);
  }
  // Its summary names them again, with the rest of what the run found.
  if (exclusionsRefused !== undefined) say(`  ${wouldBeRefusedLine(exclusionsRefused)}`);

  // A clone of the whole org that copies no object is refused here, before
  // the target's automation is read and before a journal is opened: run, it
  // ended `success` with nothing written and kept a journal.
  const nothing = wholeOrg ? nothingToClone(graph) : undefined;
  if (nothing) {
    recordClone({ outcome: 'stopped', code: nothing.code, context: runAudit().context() });
    process.stderr.write(`${refusedLine(nothing)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedSummary(
          {
            tool: 'sandforge-clone',
            source: args.source,
            target: args.target,
            dryRun: args.dryRun,
            elapsedMs: elapsedSince(t0),
            apiRequests: cloneApiRequestsJson(
              { target: sentOf(args.target), source: sentOf(args.source) },
              {},
              discoveryRequests,
            ),
          },
          nothing,
        ),
      );
    }
    process.exit(1);
  }

  /**
   * End a run refused before the target's automation is read, nothing
   * written — a sample's plan, a run to take up —: its line names its code,
   * with --json the summary on stdout carries it, and the exit is the code's
   * (`sampleRefusalExit`): 2 for a plan to give otherwise, 1 for what the
   * orgs or the journal refuse.
   */
  const refuseBeforeRead = (refused: RunRefusal): never => {
    recordClone({ outcome: 'stopped', code: refused.code, context: runAudit().context() });
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedSummary(
          {
            tool: 'sandforge-clone',
            source: args.source,
            target: args.target,
            dryRun: args.dryRun,
            elapsedMs: elapsedSince(t0),
            apiRequests: cloneApiRequestsJson(
              { target: sentOf(args.target), source: sentOf(args.source) },
              {},
              discoveryRequests,
            ),
          },
          refused,
        ),
      );
    }
    return process.exit(sampleRefusalExit(refused.code));
  };
  // A sample of the whole org (--fit share): its plans go under the journal
  // directory, a dry run's in forge-samples/ for a day, swept as the next
  // clone starts, a run's beside its journal. Each is the setup it is drawn
  // for by a fingerprint of its own — the run's, the plan it replays aside —,
  // the target typed for it by a dry run too: a dry run's plan is taken up
  // only by the run of the same setup, into the same org.
  const storagePath = journalDirOf();
  let drawFingerprint = '';
  /** The plan of a dry run the line replays (`--fit-plan`), opened and held to its setup. */
  let replayed: SamplePlan | undefined;
  if (args.sample) {
    const sampleTarget = targetOrgId ?? (await typeOrg(conns.get(args.target)!)).id;
    const sampleSetup = { ...(sourceSalesforceId ? { sourceOrgId: sourceSalesforceId } : {}) };
    drawFingerprint = forgeRunFingerprint(graph, cliRunSetup(args, sampleTarget, sampleSetup));
    const planDir = args.sample.options.plan;
    if (planDir !== undefined) {
      try {
        replayed = await SamplePlan.open(planDir, {
          sourceOrgId: args.source,
          fingerprint: drawFingerprint,
        });
        if (replayed.ageMs(new Date()) >= SAMPLE_PLAN_MAX_AGE_MS) {
          throw new SamplePlanError('gone', 'The plan of this sample is a day old or more.');
        }
      } catch (err: unknown) {
        const stop = sampleGateErrorOf(err, 'replay');
        if (!stop) throw err;
        refuseBeforeRead({
          code: stop.code,
          message: stop.message.replace(
            / Nothing was written\.$/,
            ` Given: ${planDir}. Nothing was written.`,
          ),
        });
      }
    }
  }

  // The journal of a run that writes, which says how it was set up: a run
  // taken up from one is refused before anything more is read when its org or
  // its setup is not the run's it takes up.
  const journals = !args.dryRun && !args.rehearse ? nodeRunJournal(storagePath) : undefined;
  /** The setup the journal is begun with, of a sample the plan it writes when it replays one. */
  const setupOfTheRun = (orgId: string, planSha256?: string): Record<string, unknown> =>
    cliRunSetup(args, orgId, {
      ...(sourceSalesforceId ? { sourceOrgId: sourceSalesforceId } : {}),
      ...(planSha256 ? { planSha256 } : {}),
    });
  const fingerprint =
    targetOrgId !== undefined
      ? forgeRunFingerprint(graph, setupOfTheRun(targetOrgId, replayed?.sha256))
      : '';
  let journalPath: string | undefined;
  /** How the part the run takes up ended: said again of this part when it writes nothing. */
  let resumedEnd: { status: ForgeRunPartEnd; forgeId: string } | undefined;
  /**
   * Whether the run mutes the target's automation: asked to, or taking up a
   * run that was. Its journal did not keep the choice, and a muted run taken
   * up ran unmuted.
   */
  let muteAutomation = args.muteAutomation;
  if (journals && targetOrgId !== undefined && args.resume) {
    journalPath = resumedJournalPath(args.resume, journals);
    // Its lock taken before the journal is read for the calls under way, which
    // writes to it: a run that still writes the journal, in another terminal
    // or in VS Code, is named, and nothing is done — two runs taking it up at
    // once would each write what the other writes.
    const held = lockForgeRun(journalPath, {
      journalId: basename(journalPath).replace(/\.ndjson$/, ''),
      ranFrom: 'commandLine',
      target: args.target,
      resumes: true,
    });
    if ('busy' in held) {
      return refuseBeforeRead({
        code: RUN_WRITING,
        message:
          `--resume ${journalPath}: ${forgeRunWritingWords(held.busy)}. Two runs would write ` +
          `it at once: ${forgeRunStopWords(held.busy)}, then take it up. Nothing was written.`,
      });
    }
    interrupts.journalLock = held.lock;
    const resumedOrg = targetOrgId;
    const refusal = await resumeRefusal(journals, journalPath, {
      target: args.target,
      targetOrgId,
      graph,
      setup: setupOfTheRun(targetOrgId),
      sample: {
        asked: args.sample !== undefined,
        setupWith: (planSha256) => setupOfTheRun(resumedOrg, planSha256),
      },
      config: runConfig,
      ...(args.record ? { record: args.record } : {}),
    });
    // Each by its code, as any refusal before a row is read: a sample's plan
    // to give otherwise exits 2, a run the journal cannot take up 1. They
    // exited 2, a bad command line, their code said nowhere.
    if (refusal) refuseBeforeRead(refusal);
    resumedEnd = await journals.lastEndAt(journalPath);
    if ((await journals.headAt(journalPath))?.resume?.muteAutomation === true) {
      muteAutomation = true;
    }
    say(`taking up the run of ${journalPath}`);
    // The insert calls the run had under way when it stopped, their answer
    // never kept: looked for in the target before anything is read or
    // written, and what it holds of them kept as the run's. Taken up from the
    // journal alone, a run killed during a call wrote that call's rows twice.
    const reconciled = await journals.reconcileAt(
      journalPath,
      inFlightTargetOf(conns.get(args.target)!),
    );
    for (const line of inFlightLines(reconciled, args.target)) say(line);
    if (uncertainRows(reconciled) > 0 && !args.writeUncertain) {
      // With --json, `refused.retryAt` says when the same resume may go, when
      // waiting for the jobs under way is all it takes.
      const retryAt = uncertainRetryAt(reconciled);
      const refused: RunRefusal & { retryAt?: string } = {
        code: 'RESUME_UNCERTAIN',
        message: uncertainRefusal(reconciled, args.target),
        ...(retryAt !== undefined ? { retryAt } : {}),
      };
      refuseBeforeRead(refused);
    }
  }

  // Ctrl-C stops the run as the panel's Stop does, through the same registry
  // of what is under way (`ForgeStops.stop`), from the read of what the
  // target runs until the executor is through. Before the executor has the
  // run, nothing is written, and the run is recorded stopped before it
  // started, as the panel records one stopped while it read the target's
  // automation or record types; once the executor has it, the run stops
  // between two calls to the org and says what it created. Killed outright
  // before then, a clone left no entry in the trail. A second Ctrl-C ends
  // the process at once.
  const stops = new ForgeStops();
  const runController = new AbortController();
  /** The executor, once made: what a stop tells to stop writing. */
  const running: { executor?: ForgeExecutor } = {};
  // A SIGTERM — Jenkins aborting a build, a `timeout` step — or a SIGHUP stops
  // it the same way: the summary and the journal say what it created.
  let interrupted: StopSignal | undefined;
  const interrupt = (signal: StopSignal): void => {
    interrupted = signal;
    sayInterrupted('the clone stops after the call under way, and says what it created', signal);
    stops.stop(undefined, {
      discovery: () => undefined,
      run: () => {
        runController.abort();
        running.executor?.abort();
      },
    });
  };
  if (!args.dryRun && !args.rehearse && !args.listObjects) {
    stops.beginRun(operationId, runController);
    const releaseStop = onStopSignal(interrupt);
    interrupts.release = () => {
      releaseStop();
      stops.endRun(operationId);
    };
  }
  /**
   * End the clone here when a Ctrl-C came before the executor had the run:
   * nothing written, recorded stopped before it started under the panel's
   * code, `endJournal` letting a journal begun for it go, and exit 130. The
   * executor clears a stop on entry: one that came before is honoured here.
   */
  const stopIfInterrupted = async (endJournal?: () => Promise<void>): Promise<void> => {
    if (!runController.signal.aborted) return;
    recordClone({ outcome: 'stopped', code: ABORTED_BEFORE_START, context: runAudit().context() });
    await endJournal?.();
    say('interrupted: the clone stopped before it wrote anything');
    process.exit(stopExitCode(interrupted ?? 'SIGINT'));
  };

  // What the target runs on the objects the run writes, said before anything
  // is written — on a dry run too, for the requests the read sends alone. Run
  // into a sandbox, a clone fired the target's record-triggered flows on every
  // record it created, and nothing said so before the run.
  const targetAutomation = await targetAutomationReader(conns.get(args.target)!).readForGraph(
    args.target,
    graph,
    new Set(objectsLeftOut),
  );
  say('');
  for (const line of automationLines(targetAutomation, args.target, {
    applyAssignmentRules: args.applyAssignmentRules,
    // Relayed by an environment, which mutes nothing, the flag is not named;
    // nor the rules' flag, which neither it nor the MCP server takes.
    mayMute: relayTakes('--mute-automation'),
    mayApplyAssignmentRules: relayTakes('--apply-assignment-rules'),
  })) {
    say(line);
  }
  // What may refuse taking the run back, said before it writes: a flow before
  // a delete, a trigger on one, a record that locks past Draft.
  const removalRisks = removalRisksOf(targetAutomation, new Set(objectsLeftOut));
  for (const line of removalRiskLines(
    removalRisks,
    args.target,
    targetAutomation.unread,
    // An environment takes its runs back by its destroy, or by a replace.
    envWords('--remove', 'destroy, or a replace'),
  )) {
    say(line);
  }
  // What that automation may reach: the records' own addresses and numbers,
  // unless they go neutralized.
  say(
    args.keepContactPoints
      ? `contact points: written as read (${envWords('--keep-contact-points', 'keepContactPoints')})`
      : 'contact points: neutralized before writing (emails under .invalid, phone numbers in a fictional range)',
  );
  // What the target holds against the rows, read from its metadata before a
  // row is read, on a dry run too: its rules, the fields only it requires,
  // its lookup filters, its budget. It stops nothing.
  const targetGaps = await targetGapReader(conns, describe, described).read(
    args.source,
    args.target,
    graph,
    {
      inputMode: config.inputMode,
      recordId: config.recordId,
      maxRecordsPerObject: args.maxRecordsPerObject,
      fieldExclusions: args.fieldExclusions,
      fieldMappings: args.fieldMappings,
      excludedObjects: objectsLeftOut,
      // Whether the run makes the emails and phone numbers unreachable: a
      // rule that reads one is named with what the run does if it refuses.
      ...(args.keepContactPoints ? { keepContactPoints: true } : {}),
    },
  );
  // A gap a decision of the run answers — a default from --config given to
  // a field only the target requires — is said answered, as Review shows it
  // decided: said BLOCKING, it stood beside the line that applied the default
  // to every row.
  const gapDecisions: GapDecisions = {
    ...args.decisions,
    fieldExclusions: args.fieldExclusions,
    excludedObjects: objectsLeftOut,
  };
  // What fires as it updates the records it inserted is asked with what
  // fires as it inserts them: in a client's sandbox, a flow on orders sent
  // each to an external system as the clone gave it back its status.
  const updated = objectsUpdatedAfterInsert(graph, {
    leftOut: new Set(objectsLeftOut),
    upsert: args.upsert,
  });
  const updatedNames = new Set(updated.map((object) => object.objectApiName));
  /** The writes the run makes, per object: what its mute plans for. */
  const runWrites = (objectApiName: string, write: ForgeAutomationWrite): boolean =>
    write === 'insert' || (write === 'update' && updatedNames.has(objectApiName));
  // A rule the mute would lift refuses no row: its line says so, where it
  // said its rows would go again without a field — on the trap org, the
  // rows went in whole. Planned again once the rows are read, what it no
  // longer lifts is said then, and the summary's changes for the admin hold it.
  let liftedByMute = muteAutomation
    ? planMute(targetAutomation, runWrites).plan.alsoLifts
    : undefined;
  /** The writes the run makes once its rows are read: the graph's until then. */
  let rowWrites: RunWrites = runWrites;
  /**
   * What the mute planned again for the rows no longer does — the sets it no
   * longer assigns, what they no longer lift on the objects the rows write —,
   * given with --json under `mutePlannedAgain`, each by name: the lines count
   * them past a few.
   */
  let mutePlannedAgain: MutePlannedAgain | undefined;
  say('');
  for (const line of gapLines(targetGaps, args.target, {
    decisions: gapDecisions,
    ...(liftedByMute ? { lifted: liftedByMute } : {}),
  })) {
    say(line);
  }
  // What --upsert matches the target's records by, when the run writes it
  // neutralized: an email key went out as `x@y.com.invalid` and matched no
  // copy holding the real address. Said before anything is written, and
  // given to a CI job under `neutralizedUpsertKeys`.
  const upsertKeys =
    args.upsert && !args.keepContactPoints
      ? neutralizedUpsertKeys(
          await Promise.all(
            graph.nodes
              .filter((node) => node.included)
              .map(async ({ objectApiName }) => ({
                objectApiName,
                fields: await describe(args.source, objectApiName)
                  .then((described) => described.fields)
                  .catch(() => []),
              })),
          ),
        )
      : [];
  for (const line of upsertKeyLines(upsertKeys, args.target)) say(line);
  // What fires as the clone inserts its records is no longer only said: the
  // panel puts it to the user before it reads anything, and the command,
  // with no one to ask, writes nothing unless told to go on regardless. A
  // target that would not say what it runs is taken the same way. A dry run
  // writes nothing, and says what a real one would need.
  // Asked to mute, the run plans it from what it read, and its gate asks only
  // for what still runs. Refused on a production org or for a user who cannot
  // assign, a real run writes nothing; a dry run says so, and assigns nothing.
  let mute: RunMute | undefined;
  /** Why a dry run's mute would be refused, said with the rest of its refusals. */
  let muteRefused: RunRefusal | undefined;
  /** What the gate priced the run at, of each org it prices: what the summary's `apiRequests` says beside what was sent. */
  let pricedAtTheGate: { target?: ApiBudgetCheck; source?: ApiBudgetCheck } = {};
  /**
   * The summary's API requests: of each org, what the gate priced the run at
   * against what it had left, once priced, and `sent`, every request the
   * command sent it, counted as it sent them; and, of a clone of the whole
   * org, what its discovery sent each.
   */
  const apiRequestsDocument = () => ({
    apiRequests: cloneApiRequestsJson(
      { target: sentOf(args.target), source: sentOf(args.source) },
      pricedAtTheGate,
      wholeOrg ? discoveryRequests : undefined,
    ),
  });
  /**
   * End a run refused before its first write as Sync ends one: each refusal's
   * line names its code, and with --json the summary on stdout carries them,
   * where a CI job reads `.refused.code`, with the API requests sent so far
   * (`apiRequests`). Refused past --max-total, its storage or a mute, a clone
   * said a sentence on stderr and left stdout empty.
   */
  const endRefused = (
    asRefused: RunRefusal,
    asAlso: readonly RunRefusal[] = [],
    exitCode = 1,
  ): never => {
    // An environment's reader is told the keys of its file, not the draw's flags.
    const refused = { ...asRefused, message: fitKeyWords(asRefused.message) };
    const also = asAlso.map((refusal) => ({ ...refusal, message: fitKeyWords(refusal.message) }));
    for (const refusal of [refused, ...also]) process.stderr.write(`${refusedLine(refusal)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedSummary(
          {
            tool: 'sandforge-clone',
            source: args.source,
            target: args.target,
            dryRun: args.dryRun,
            elapsedMs: elapsedSince(t0),
            ...apiRequestsDocument(),
          },
          refused,
          also,
        ),
      );
    }
    return process.exit(exitCode);
  };
  if (muteAutomation) {
    if (!args.muteAutomation) {
      say('  mute: the run taken up was muted, and so is this part of it');
    }
    try {
      mute = await muteForRun(async () => muteOrgOf(conns.get(args.target)!), targetAutomation, {
        writes: runWrites,
      });
      for (const line of muteLines(mute.muted, args.target)) say(`  ${line}`);
    } catch (err: unknown) {
      if (!isMuteRefusedError(err)) throw err;
      if (!args.dryRun) {
        recordClone({ outcome: 'stopped', code: err.code, context: runAudit().context() });
        endRefused(err.refusal);
      }
      muteRefused = err.refusal;
      say(`  ${wouldBeRefusedLine(err.refusal)}`);
    }
  }
  /** What the run's gate reads: what the mute keeps quiet held quiet. */
  const gated = mute?.automation ?? targetAutomation;
  const automationStop = automationRefusal(gated, args.target, {
    updated,
    // The sets that keep it quiet, which --mute-automation assigns under a
    // lease: never a command assigning them by hand, with the user's name.
    assign: bypassesToAssign(
      gated,
      runBypassesOf(
        gated,
        updated.map((object) => object.objectApiName),
      ),
    ),
    // Relayed by a command that does not mute — an environment's apply —,
    // the mute is not offered.
    mayMute: !muteAutomation && relayTakes('--mute-automation'),
  });
  runAudit().automationRead({ automation: gated }, updated);
  if (automationStop && args.acceptAutomation) runAudit().confirm('automation');
  // Whether the target delivers the emails of what still runs, read once the
  // mute's plan says what does, and only when something may send one, as the
  // user the run writes as. A rehearsal is left out: its emails never leave
  // the call that fails on purpose. No Apex runs in a production org, which a
  // dry run reads: it is typed for it here, the one read a run with nothing
  // to send does not pay for.
  const emails = args.rehearse
    ? undefined
    : await runEmailsOf({
        read: targetAutomation,
        ...(mute?.plan ? { plan: mute.plan } : {}),
        writes: runWrites,
        applyAssignmentRules: args.applyAssignmentRules,
        readDeliverability: async () => {
          const org = conns.get(args.target)!;
          const typed = typedTarget ?? (await typeOrg(org));
          return productionRefusal(args.target, typed, 'clone') !== undefined
            ? NO_APEX_IN_PRODUCTION
            : readEmailDeliverability(org);
        },
        accepted: args.acceptEmails,
        target: args.target,
        run: 'clone',
        keepsAddresses: args.keepContactPoints,
        mayMute: !muteAutomation && relayTakes('--mute-automation'),
      });
  if (emails?.gate.line !== undefined) say(`  ${emails.gate.line}`);
  runAudit().emailsRead(emails?.gate.audit);
  if (emails?.gate.verdict === 'asks' && args.acceptEmails) runAudit().confirm('emails');
  const emailsStop = emails?.gate.stop;
  /**
   * What a dry run says a real run would be refused for, each in its own
   * words and with the code a real run is refused with: given with --json
   * under `wouldBeRefused` and `wouldBeRefusedCodes`, where a pipeline reads
   * them, as the lines say them on stderr.
   */
  const dryRunRefusals: RunRefusal[] = [
    ...(exclusionsRefused !== undefined ? [exclusionsRefused] : []),
    ...(muteRefused !== undefined ? [muteRefused] : []),
  ];
  const notAccepted = automationStop !== undefined && !args.acceptAutomation;
  if ((notAccepted || emailsStop) && !args.dryRun) {
    recordClone({
      outcome: 'stopped',
      code: notAccepted ? 'AUTOMATION_NOT_ACCEPTED' : EMAILS_NOT_ACCEPTED,
      context: runAudit().context(),
    });
    // Both at once: a CI job told of one, then of the other, runs twice.
    if (notAccepted) {
      endRefused(
        { code: 'AUTOMATION_NOT_ACCEPTED', message: automationStop },
        emailsStop ? [emailsStop] : [],
      );
    }
    if (emailsStop) endRefused(emailsStop);
  }
  if (notAccepted) {
    dryRunRefusals.push({ code: 'AUTOMATION_NOT_ACCEPTED', message: automationStop });
    say(
      '  a real run would be refused (AUTOMATION_NOT_ACCEPTED): it writes nothing without ' +
        '--accept-automation: see what fires as it inserts and updates, or could not be read, ' +
        'above',
    );
  }
  if (emailsStop) {
    dryRunRefusals.push(emailsStop);
    say(`  ${wouldBeRefusedLine(emailsStop)}`);
  }
  await stopIfInterrupted();

  say('record-type mapping…');
  const requestsBeforeRecordTypes = requestsSent();
  const namespaceWarnings: string[] = [];
  const recordTypeMappings = await loadRecordTypes(
    conns.get(args.source)!,
    conns.get(args.target)!,
    (line) => namespaceWarnings.push(line),
  );
  const recordTypeCalls = requestsSent() - requestsBeforeRecordTypes;
  say(`record-types: ${recordTypeMappings.length} mappings`);
  for (const line of namespaceWarnings) say(`  warning: ${line}`);
  await stopIfInterrupted();

  /** The statements read through the org's cursor, and the pages the org answered them in. */
  const pagedReads = { statements: 0, pages: 0 };
  /**
   * Whether the target took a write of the run: what keeps the checkpoint it
   * took first, however the run ends. One that wrote nothing deletes it.
   */
  let wroteToTarget = false;
  const noting = <T extends { success: boolean }>(outcomes: T[]): T[] => {
    if (outcomes.some((outcome) => outcome.success)) wroteToTarget = true;
    return outcomes;
  };
  /**
   * Of a clone of the whole org, the Bulk API jobs it closed and could not
   * read back, the org writing them perhaps still: each read again by its id
   * before the mute is given back (`jobsEnded`).
   */
  const lostJobs = wholeOrg
    ? new LostBulkJobs(
        async (orgId, jobId) =>
          (await jsforceBulk(connOf(conns, orgId)).bulk2.job('ingest', { id: jobId }).check())
            .state,
      )
    : undefined;
  const executorDeps: ForgeExecutorDeps = {
    // A clone of the whole org writes a large object as Bulk API jobs; any
    // other run writes by REST alone, as it always did.
    ...(wholeOrg ? wholeOrgWriteDeps(conns, args, lostJobs, () => (wroteToTarget = true)) : {}),
    queryRecords: async (orgId, soql, onTruncated) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      // `query` answers with its first page alone, 2 000 records at most: the
      // command read a bigger scope short where the extension, which follows
      // the cursor, read all of it.
      const { records, truncated } = await queryAllPages<Record<string, unknown>>(
        {
          query: async (q) => c.query<Record<string, unknown>>(q),
          queryMore: async (url) => c.queryMore<Record<string, unknown>>(url),
        },
        soql,
        args.readCeiling,
      );
      if (truncated) onTruncated?.();
      return records;
    },
    // Each page as the org answers it, the next asked once the one before
    // is taken: the paged read, which the diagnostic's pages go through. A
    // read asked to take the archived activities goes through the org's
    // `queryAll`, as the panel's does.
    queryPages: (orgId, soql, options) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      pagedReads.statements++;
      return cursorPages<Record<string, unknown>>(
        {
          query: async (q) => {
            pagedReads.pages++;
            return c.query<Record<string, unknown>>(q);
          },
          queryAll: async (q) => {
            pagedReads.pages++;
            return c.query<Record<string, unknown>>(q, { scanAll: true });
          },
          queryMore: async (url) => {
            pagedReads.pages++;
            return c.queryMore<Record<string, unknown>>(url);
          },
        },
        soql,
        options,
      );
    },
    countRecords: async (orgId, soql, options) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return (await c.query(soql, options?.all ? { scanAll: true } : undefined)).totalSize;
    },
    // The org's currency settings: whether advanced currency management is
    // on, which the user's access to dated rates cannot always tell.
    queryTooling: async (orgId, soql) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return (await c.tooling.query<Record<string, unknown>>(soql)).records;
    },
    insertRecords: async (orgId, name, records) => {
      if (args.dryRun) return records.map(() => ({ id: '', success: true, errors: [] }));
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      // A clone is a deliberate duplicate; see `forgeWriteHeaders`. Without
      // this header every root Account of a real UAT → DEV run was refused
      // with DUPLICATES_DETECTED, and its whole graph skipped behind it. The
      // target's assignment rules stay off unless asked: the run sets owners.
      const r = await c.sobject(name).create(records, {
        headers: forgeWriteHeaders({ applyAssignmentRules: args.applyAssignmentRules }),
      });
      // With the records a blocking duplicate rule matched: the run links a
      // row the target already holds to the one record the refusal names.
      return noting(toSaveOutcomes(r, name));
    },
    updateRecords: async (orgId, name, records) => {
      if (args.dryRun) return [];
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      // The records the run writes again — the lookups the second pass fills
      // in, the statuses given back — look like the target's as much as they
      // did at insert: a rule that blocks an edit refuses them all the same.
      const r = await c.sobject(name).update(records as unknown as { Id: string }[], {
        headers: forgeWriteHeaders({ applyAssignmentRules: args.applyAssignmentRules }),
      });
      const arr = Array.isArray(r) ? r : [r];
      // With each error's code and fields, as the panel reads them.
      return noting(
        arr.map((x, i) => ({
          id: x.id ?? (records[i]['Id'] as string) ?? '',
          success: x.success,
          errors: (x.errors ?? []).map(formatSaveError),
          errorDetails: (x.errors ?? []).map(saveErrorDetail),
        })),
      );
    },
    describeFields: async (orgId, name) => fieldInfosOf(await describe(orgId, name)),
    isObjectCreatable: async (orgId, name) => (await describe(orgId, name)).createable !== false,
    // The key prefix a duplicate's id must carry, and the record types the
    // running user may use, from the describe already cached for the object.
    describeObject: async (orgId, name) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return describeObjectInfo(c, name);
    },
    // The same, asked of the org again once the mute's lease assigned a
    // permission set, which may have opened record types to the user.
    describeObjectAgain: async (orgId, name) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return describeObjectInfo(c, name, true);
    },
    // What a record type allows of the object's picklists, in one UI API
    // request the run keeps for every row of that record type.
    recordTypePicklists: async (orgId, name, recordTypeId) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return readRecordTypePicklists(c, name, recordTypeId);
    },
    // Surface upsert path so re-runs against the same source records
    // don't pile DUPLICATE_VALUE errors on objects with external Id fields.
    upsertRecords: async (orgId, name, externalIdField, records) => {
      if (args.dryRun) return records.map(() => ({ id: '', success: true, errors: [] }));
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      const r = await c.sobject(name).upsert(records, externalIdField, {
        headers: forgeWriteHeaders({ applyAssignmentRules: args.applyAssignmentRules }),
      });
      return noting(toSaveOutcomes(r, name));
    },
    // What --files reads and writes: one file per request each way, and the
    // target's file storage before any of them.
    readFileBody: async (orgId, objectApiName, id) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return readFileBody(c, objectApiName, id);
    },
    insertFile: async (orgId, objectApiName, record) => {
      if (args.dryRun) return { id: '', success: true, errors: [] };
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      const [inserted] = noting([await insertFile(c, objectApiName, record)]);
      return inserted;
    },
    remainingFileStorageMB: async (orgId) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return remainingFileStorageMB(c);
    },
    requestsSent,
    // The owner of an opportunity the run sends without one, whose team the
    // platform writes with it: what a dry run links a team row to, as the
    // rehearsal below and the run do.
    runningUser: async (orgId) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return (await c.identity()).user_id;
    },
    // The currency of an org of one currency, which its Organization does
    // not hold: the API says it of an org that holds no other.
    orgCurrency: async (orgId) => {
      const c = conns.get(orgId);
      if (!c) throw new Error(`No connection for ${orgId}`);
      return orgCurrencyOf(await c.soap.getUserInfo());
    },
  };

  // Of a clone from records, what its executor is handed beside the line:
  // what the source has left of its requests today, read once — the read of
  // what its roots reach is held to a tenth of it —, the plan a run takes,
  // and where a dry run keeps the roots it reads, in place of the last one's.
  const rootsHanded: RootsHanded = {};
  if (args.roots) {
    try {
      rootsHanded.sourceRequestsLeft = (await readApiBudget(conns.get(args.source)!)).remaining;
    } catch {
      // Not told: the read is held to the requests a source that would not
      // say is held to, which a refusal past them names.
    }
    if (rootsPlan) rootsHanded.plan = rootsPlan;
    if (rootsChosen) rootsHanded.chosen = rootsChosen;
    if (args.dryRun && args.roots.plan !== undefined) {
      rmSync(args.roots.plan, { force: true });
      rootsHanded.keepAt = args.roots.plan;
    }
  }

  // A rehearsal instead of the run: every row read and prepared by the run's
  // own executor, with a writer that keeps the rows instead of writing them,
  // then a sample created in the target in calls each rolled back whole.
  if (args.rehearse) {
    const target = conns.get(args.target)!;
    const headers = forgeWriteHeaders({ applyAssignmentRules: args.applyAssignmentRules });
    say(
      '\nrehearsing… (the rows are read and prepared as the run would; nothing stays in the target)',
    );
    let rehearsal: ForgeRehearsal;
    try {
      rehearsal = await rehearse({
        prepare: async (writer) => {
          await new ForgeExecutor(rehearsalExecutorDeps(executorDeps, writer)).execute(
            graph,
            args.source,
            args.target,
            () => {},
            {
              ...executeOptions(
                args,
                graph,
                recordTypeMappings,
                (fields) => discovery.personalFields(fields),
                rootsHanded,
              ),
              dryRun: false,
              files: undefined,
            },
          );
        },
        keyPrefixOf: async (name) => (await describeObjectInfo(target, name)).keyPrefix,
        // The owner of an opportunity the run sends without one, whose team
        // the platform writes with it.
        runningUser: async () => (await target.identity()).user_id,
        composite: (body) =>
          target.request({
            method: 'POST',
            url: '/composite',
            body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', ...headers },
          }),
        apiPath: `/services/data/v${target.version}`,
        writeHeaders: headers,
        recordTypeNames: new Map(
          recordTypeMappings.map((m) => [m.targetId.slice(0, 15), m.developerName]),
        ),
        // What a refusal of a package's record type says of the target's own of its name.
        targetRecordTypes: targetRecordTypesOf(executorDeps, args.target),
        // Why a restricted picklist refused a value, as the target's describe says it.
        targetFields: (name) => executorDeps.describeFields(args.target, name),
        // The rule a validation refusal is of, from the rules the read of the
        // target's metadata listed above: one the mute lifts is said lifted.
        validationRules: async () => validationRulesOf(targetGaps.gaps),
        // Nobody to ask: --rehearse is the request, and --accept-automation
        // the acceptance of what the target runs, as for a real run.
        confirm: async (rehearsalPlan) => {
          say('');
          for (const line of rehearsalPlanLines(rehearsalPlan, args.target)) say(line);
        },
        onProgress: (progress) => {
          if (progress.phase === 'rehearsing') say(`  call ${progress.call} of ${progress.calls}…`);
        },
      });
    } catch (err: unknown) {
      if (err instanceof RehearsalNotRolledBackError) {
        process.stderr.write(`${err.message}\n`);
        process.exit(1);
      }
      throw err;
    }
    const elapsedMs = elapsedSince(t0);
    // What the target refused, on stderr under --json as every other line:
    // the JSON alone left the terminal at the last call's progress line.
    say('');
    for (const line of rehearsalLines(
      rehearsal,
      args.target,
      liftedByMute ? { lifted: liftedByMute } : {},
    )) {
      say(line);
    }
    if (args.json) {
      process.stdout.write(
        JSON.stringify(
          {
            tool: 'sandforge-clone',
            version: 1,
            action: 'rehearse',
            source: args.source,
            target: args.target,
            ...(targetOrgId ? { targetOrgId } : {}),
            record: args.record,
            graph: graphJson(graph, plan),
            targetAutomation,
            rehearsal: rehearsalJson(rehearsal, liftedByMute),
            elapsedMs,
          },
          null,
          2,
        ) + '\n',
      );
    } else {
      console.log(`\ndone in ${elapsedMs}ms`);
    }
    return;
  }

  // Preflight: pre-count rows on the target for every node in the graph so
  // the user sees how much data already exists before pulling the trigger.
  // Skip with --skip-preflight if it's slow on big graphs (10s+ on 100 nodes).
  if (!args.skipPreflight) {
    say('\npreflight (target row counts)…');
    const targetConn = conns.get(args.target)!;
    const sample = graph.nodes.slice(0, 30); // cap to first 30 to keep it snappy
    const preflight: Array<{ name: string; existing: number }> = [];
    for (const n of sample) {
      try {
        const r = await targetConn.query(`SELECT COUNT() FROM ${n.objectApiName}`);
        preflight.push({ name: n.objectApiName, existing: r.totalSize });
      } catch {
        preflight.push({ name: n.objectApiName, existing: -1 });
      }
    }
    const nonZero = preflight.filter((p) => p.existing > 0);
    if (nonZero.length === 0) {
      say('  target is empty for all sampled objects.');
    } else {
      const top = nonZero.sort((a, b) => b.existing - a.existing).slice(0, 10);
      say(`  ${nonZero.length}/${preflight.length} sampled objects have existing rows. Top 10:`);
      for (const p of top) {
        const flag = p.existing > 1000 ? '  ⚠' : '';
        say(`    ${p.name.padEnd(40)} ${String(p.existing).padStart(8)}${flag}`);
      }
      if (graph.nodes.length > sample.length) {
        say(
          `  (sampled first ${sample.length}/${graph.nodes.length} nodes; --skip-preflight to bypass)`,
        );
      }
    }
  }
  await stopIfInterrupted();

  // Every row in hand and none written: the records the run is about to
  // write, per object, and the data storage they take, held to --max-total
  // and to what the target has left. A dry run says what a real run would
  // meet there, and writes nothing.
  const targetConn = conns.get(args.target)!;
  // Its limits as a gate reads them, by its own id: typed for a run, as the
  // CLI shows it for a dry run. What runs from this machine wrote to it and
  // Salesforce has not counted yet is said with what it has left, and taken
  // off it: read straight after a run, it still said the room that run took.
  const targetLimits = limitsOfOrg(targetConn, targetOrgId ?? targetOrg.orgId);
  /**
   * What a dry run's gate counted as the write would have begun: per object
   * the records, the storage they take and the emails they send, and in all
   * the records `--max-total` holds a run to — with why some emails were not
   * counted, when what sends them could not be read, and what was read and is
   * not counted (`leftOut`), the rows the platform writes itself among them.
   * Given with --json under `writePlan`: an environment holds the real run to
   * this count, so a scope that grew since its dry run is refused, not written.
   */
  let dryRunWritePlan:
    | {
        totalRows: number;
        storageBytes: number;
        /** What the target's automation that still runs creates under them, beside `storageBytes`. */
        automationBytes?: number;
        objects: WritePlan['objects'];
        leftOut?: WritePlan['leftOut'];
        emails?: Array<{ limit: string; emails: number }>;
        emailsUncounted?: string;
        emailSendersOfNothingWritten?: EmailSender[];
      }
    | undefined;
  /**
   * The checkpoint the run takes first, as its gate scoped it: what it is
   * asked to hold and what it would hold and cost. A dry run gives it with
   * --json under `checkpoint`.
   */
  let checkpointPlanned: { ask: CommandCheckpointAsk; estimate: RunCheckpointEstimate } | undefined;
  /**
   * What refused a real run at its gate beside the first reason, each under
   * its own code: given under `alsoRefused`, each on its line, as Autopilot
   * gives them. The first code alone, a CI job told of one was refused again
   * for the next.
   */
  let alsoRefusedAtGate: RunRefusal[] = [];
  // The smaller calls the run may send when the target's automation refuses
  // a call for a limit, from the requests the gate read of the target; none
  // read, the run keeps its own 2 000.
  let allowedAtTheGate: Pick<ForgeWriteGateAnswer, 'splitAllowance'> = {};
  /**
   * What the gate of a clone of the whole org said: of a dry run, what it
   * would write and take of both orgs and what it leaves out (`dry`); of
   * both, what its question names (`question`, the panel's own). Given with
   * --json under `wholeOrg`.
   */
  let wholeOrgSaid: { dry?: WholeOrgDryRun; question: WholeOrgConfirmation } | undefined;
  /** Of a sample of the whole org, what its plan drew, as its gate said it. */
  let sampleSaid: WholeOrgSample | undefined;
  /**
   * Of a clone of the whole org, the checkpoint first's scope, read at the
   * gate as for any run before its requests are counted with the run's.
   * Returns why it could not be scoped, in the command's words, if it could not.
   */
  const scopeCheckpointFirst = async (
    boundary: ForgeWriteBoundary,
    plan: WritePlan,
    running: CommandCheckpointAsk['running'],
  ): Promise<string | undefined> => {
    if (!checkpoints || plan.totalRows === 0) return undefined;
    const writing = new Set(plan.objects.map(({ objectApiName }) => objectApiName));
    const ask: CommandCheckpointAsk = {
      written: boundary.objects
        .map(({ objectApiName }) => objectApiName)
        .filter((name) => writing.has(name)),
      running,
    };
    try {
      checkpointPlanned = { ask, estimate: await checkpoints.scope(ask) };
      return undefined;
    } catch (err: unknown) {
      return beforeRunFailedWords(err).replace(/ Nothing was written\.$/, '');
    }
  };
  const unreadOf = (err: unknown): { unread: string } => ({ unread: extractErrorMessage(err) });
  /**
   * Once the gate has the rows, the writes they make (`writesOfTheRows`), the
   * mute planned again for them — said when it assigns fewer sets, and what
   * those no longer lift — and what still runs as they go in: what the gate
   * counts against the storage, scopes the checkpoint from and prices the
   * lease of, and what the lease assigns. Planned from the graph, a clone of
   * an account into a client's sandbox assigned a set for a flow of an object
   * it wrote no record of, and its checkpoint held eleven objects for three
   * records.
   */
  const atTheRows = (
    boundary: ForgeWriteBoundary,
    plan: WritePlan,
  ): { running: CommandCheckpointAsk['running']; lines: string[] } => {
    rowWrites = writesOfTheRows(boundary.objects, plan, runWrites);
    const lines: string[] = [];
    if (mute) {
      const before = mute.plan;
      mute = narrowedRunMute(mute, rowWrites);
      if (muteAutomation) liftedByMute = mute.plan?.alsoLifts;
      mutePlannedAgain = mutePlannedAgainOf(before, mute, rowWrites) ?? mutePlannedAgain;
      lines.push(...narrowedMuteLines(before, mute, rowWrites).map((line) => `  ${line}`));
    }
    return {
      running: { firing: stillRunningOf(mute?.automation ?? gated, undefined, rowWrites).firing },
      lines,
    };
  };
  /**
   * What the command has sent each org by the time its gate prices the run,
   * as counted, the read of the deliverability apart, its own part: what the
   * price counts as sent, discovery's among it, for the price to be of the
   * whole run as its summary's `sent` counts it.
   */
  const sentBeforeTheGate = (): { target: number; source: number } => ({
    target: Math.max(0, sentOf(args.target) - (emails?.ofRun.read?.requests ?? 0)),
    source: sentOf(args.source),
  });
  /**
   * The gate of a clone of the whole org, in the order the panel's runs it:
   * what it reads whole past the bound refuses it before any limit is read;
   * then its records, emails by their text, against the target's data
   * storage; its files against the file storage of the same answer, refused
   * past it and when either org could not say (`FILES_UNREAD`,
   * `FILE_STORAGE_UNREAD`); then the source's daily requests, priced with the
   * target's — its writes as Bulk API jobs — and the target's Bulk API
   * batches in one budget (`forgeWriteBudgetOf`); and the command line's own:
   * --max-total and the emails its flows send. Its dry run reads the same
   * limits (`wholeOrgDryRunOf`) and stops here, nothing of the source read
   * past its counts but what they cannot tell. A run let through is asked,
   * whatever its volume, what the panel's question says
   * (`wholeOrgConfirmationOf`).
   */
  const wholeOrgGate = async (boundary: ForgeWriteBoundary): Promise<void> => {
    const measures = boundary.wholeOrg;
    if (!measures) {
      throw new Error(
        'A clone of the whole org reached its write gate without what it measured of both ' +
          'orgs, which its gate weighs it on. Nothing was written.',
      );
    }
    const overBound = readBoundStopOf(measures.readWholeOver);
    if (overBound && !boundary.dryRun) {
      throw ForgeRunGateError.of({
        ...overBound,
        message: wholeOrgRefusalWords(overBound.message, measures.sample !== undefined),
      });
    }
    const plan = wholeOrgWritePlanOf(boundary.objects, measures);
    const { running, lines: muteNarrowed } = atTheRows(boundary, plan);
    // What the target's automation that still runs creates under each record
    // the run writes, counted with the records against the data storage, as
    // a sample counts it.
    const automation = automationRoomOf(running, (objectApiName, act) =>
      rowWrites(objectApiName, act),
    ).perRecord;
    // Of a sample, what its plan drew: the counts above are the plan's.
    const sampled = measures.sample?.report;
    if (sampled) {
      sampleSaid = sampled;
      runAudit().sampled(sampled);
    }
    const checkpointFailed = await scopeCheckpointFirst(boundary, plan, running);
    const updatedAfterInsert = [...updatedNames];
    let dry: WholeOrgDryRun | undefined;
    let priced: WholeOrgPriced;
    let storageCheck: StorageCheck;
    let files: WholeOrgFilesCheck | undefined;
    let stops: ForgeGateStop[];
    if (boundary.dryRun) {
      // Priced as its run's gate prices it: the read-backs its counts say,
      // the lease of its mute, and the read of the deliverability this dry
      // run made, none when nothing that still runs sends an email.
      dry = await wholeOrgDryRunOf({
        objects: boundary.objects,
        measures,
        graph,
        anonymizePII: args.anonymize,
        updatedAfterInsert,
        ...(checkpointPlanned ? { checkpoint: checkpointPlanned.estimate } : {}),
        ...(boundary.readBack !== undefined ? { readBack: boundary.readBack } : {}),
        mute: muteLeaseRequests(mute?.plan),
        deliverability: emails?.ofRun.read?.requests ?? 0,
        ...observePartOf(true),
        sentBefore: sentBeforeTheGate,
        ...(sampled ? { sample: sampled } : {}),
        ...(sampled && args.sample ? { sampleAsked: sampleAskedOf(args.sample) } : {}),
        automation,
        target: { org: args.target, limits: targetLimits },
        source: { org: args.source, limits: connOf(conns, args.source) },
      });
      priced = pricedOfTheDryRun(dry);
      storageCheck = dry.storage;
      files = dry.files;
      stops = dry.wouldBeRefused;
    } else {
      const limits: DataStorage | { unread: string } =
        await readDataStorage(targetLimits).catch(unreadOf);
      const budget: ApiBudget | { unread: string } | undefined =
        'unread' in limits
          ? await readApiBudget(targetConn).catch(unreadOf)
          : limits.dailyApiRequests;
      storageCheck = storageCheckOf(plan, limits, automationBytesOf(plan, automation));
      const overStorage = storageRefusal(storageCheck, args.target);
      // A sample is held to what the target has left now by the terms it was
      // fitted to: refused, never cut, when the target moved since its plan.
      const sampleStop = sampled
        ? sampleGateStopOf({
            sample: sampled,
            storage: limits,
            target: args.target,
            ...(args.sample ? { asked: sampleAskedOf(args.sample) } : {}),
          })
        : undefined;
      const filesOf = wholeOrgFilesOf(measures.files, limits, args.target);
      files = filesOf.files;
      const sourceBudget = await readApiBudget(connOf(conns, args.source)).catch(unreadOf);
      const sent = sentBeforeTheGate();
      const requests = forgeWriteBudgetOf({
        plan,
        updatedAfterInsert,
        ...(boundary.readBack !== undefined ? { readBack: boundary.readBack } : {}),
        ...(checkpointPlanned ? { checkpoint: checkpointPlanned.estimate } : {}),
        mute: muteLeaseRequests(mute?.plan),
        ...deliverabilityPartOf(emails?.ofRun),
        ...observePartOf(!args.rehearse),
        sentBefore: sent.target,
        budget,
        target: args.target,
        wholeOrg: {
          measures,
          bulkBatches: 'unread' in limits ? limits : limits.dailyBulkApiBatches,
          sourceBudget,
          source: args.source,
          sourceSentBefore: sent.source,
        },
      });
      priced = { api: requests.api, wholeOrg: requests.wholeOrg };
      stops = [
        ...(sampleStop ? [sampleStop] : []),
        ...(sampleStop === undefined &&
        overStorage !== undefined &&
        storageCheck.verdict === 'exceeds'
          ? [
              {
                code: 'STORAGE_EXCEEDED' as const,
                message: `${overStorage} Nothing was written.`,
                storage: {
                  estimateMB: Number(formatMB(storageCheck.estimateMB)),
                  remainingMB: storageCheck.remainingMB,
                  ...storageCountedOf(storageCheck),
                },
              },
            ]
          : []),
        ...(filesOf.stop ? [filesOf.stop] : []),
        ...(requests.stop ? [requests.stop] : []),
        ...(requests.alsoRefused ?? []),
      ];
    }
    // Every record past what the target has left, a dry run's as a run's, in
    // the line's own words: a sample that fits is the way out, as the panel
    // offers it on the same refusal, and no records per object, a cap no
    // clone of the whole org takes.
    const overWholeStorage = sampled
      ? undefined
      : wholeOrgStorageRefusal(storageCheck, args.target);
    if (overWholeStorage !== undefined) {
      stops = stops.map((stop) =>
        stop.code === 'STORAGE_EXCEEDED'
          ? { ...stop, message: `${overWholeStorage} Nothing was written.` }
          : stop,
      );
    }
    const question: WholeOrgConfirmation = {
      ...wholeOrgConfirmationOf({
        run: {
          source: args.source,
          graph,
          anonymizePII: args.anonymize,
          ...carriedOfTheLine(),
        },
        measures,
        plan,
        budget: priced,
        ...(files ? { files } : {}),
        ...(sampled ? { sample: sampled, now: Date.now() } : {}),
      }),
      discovery: discoveryRequests,
    };
    pricedAtTheGate = { target: priced.api, source: priced.wholeOrg.source };
    wholeOrgSaid = { ...(dry ? { dry } : {}), question };
    say('');
    if (sampled) {
      for (const line of sampleLines(sampled, {
        source: args.source,
        target: args.target,
        dryRun: boundary.dryRun === true,
        replayed: args.sample?.options.plan !== undefined,
      })) {
        say(line);
      }
    }
    for (const line of writePlanLines(plan, storageCheck, args.target)) say(line);
    for (const line of muteNarrowed) say(line);
    const asBusiness = personAccountsAsBusinessLine(measures, args.source, args.target);
    if (asBusiness !== undefined) say(asBusiness);
    for (const line of wholeOrgGateLines(
      question,
      wholeOrgLeftOutOf(graph).counts,
      args.target,
      measures.writes,
    )) {
      say(line);
    }
    if (checkpointPlanned) {
      for (const line of checkpointEstimateLines(checkpointPlanned.estimate)) say(line);
    }
    // The emails the target's flows send as the records go in, as for any run.
    const sending = emailsPerInsertOf(gated);
    let overEmails: string | undefined;
    if (sending.length > 0) {
      const limits = await readEmailLimits(targetConn).catch(unreadOf);
      const checks = countedEmailChecksOf(plan, sending, limits);
      for (const line of emailCheckLines(checks, args.target)) say(line);
      overEmails = emailRefusal(checks, args.target);
    }
    const emailsUncounted = emailsUncountedOf(gated, insertsOf(plan));
    if (emailsUncounted !== undefined) {
      say(`  emails: not counted, ${emailsUncounted} could not be read`);
    }
    const unsaid = (message: string): string =>
      fitKeyWords(wholeOrgRefusalWords(message, sampled !== undefined)).replace(
        / Nothing was written\.$/,
        '',
      );
    // In the order the run meets them, each under the code a real run refused
    // for it alone is refused with.
    const refusals: Array<RunRefusal & { stop?: ForgeGateStop }> = [
      ...(plan.totalRows > args.maxTotal
        ? [
            {
              code: 'MAX_TOTAL_EXCEEDED',
              message: wholeOrgMaxTotalRefusal(
                plan.totalRows,
                args.maxTotal,
                sampled !== undefined,
                args.dryRun,
              ),
            },
          ]
        : []),
      ...(checkpointFailed !== undefined
        ? [{ code: CHECKPOINT_REFUSED, message: checkpointFailed }]
        : []),
      ...stops.map((stop) => ({
        code: stop.code,
        message:
          stop.code === CHECKPOINT_REFUSED && stop.refusal !== undefined
            ? checkpointRefusedWords(stop.refusal)
            : unsaid(stop.message),
        stop,
      })),
      ...(overEmails !== undefined ? [{ code: 'EMAILS_EXCEEDED', message: overEmails }] : []),
    ];
    if (dry) {
      for (const { code, message } of refusals) say(`  ${wouldBeRefusedLine({ code, message })}`);
      dryRunRefusals.push(...refusals.map(({ code, message }) => ({ code, message })));
      // What its gate counted, as a dry run of a record or of tables gives
      // it: an environment holds the run to that count, and read nothing of
      // a dry run of the whole org to count.
      dryRunWritePlan = {
        totalRows: plan.totalRows,
        storageBytes: plan.storageBytes,
        objects: plan.objects,
        ...(plan.leftOut ? { leftOut: plan.leftOut } : {}),
      };
      throw new WholeOrgDryRunStop(dry);
    }
    const words = (message: string): string => `${message} Nothing was written.`;
    const [first, ...also] = refusals;
    if (first) {
      alsoRefusedAtGate = also.map(({ code, message }) => ({ code, message: words(message) }));
      // The stop's own detail kept: the storage and which, the allowance and
      // the org, the objects read whole.
      throw first.stop
        ? ForgeRunGateError.of({ ...first.stop, message: words(first.message) })
        : new ForgeRunGateError(first.code as ForgeRunGateErrorCode, words(first.message));
    }
    allowedAtTheGate = splitAllowanceAnswerOf(priced.api);
    await askTheWholeOrg(question, plan, sampled);
  };
  /**
   * What the command line set that narrows a clone of the whole org, as its
   * question says it (`carriedOf`): its filters, the objects it leaves out by
   * name, the rows its decisions hold back, the fields it leaves out.
   */
  const carriedOfTheLine = (): { carried?: WholeOrgCarried } => {
    const carried = carriedOf(runConfig);
    return carried ? { carried } : {};
  };
  /**
   * Ask before a clone of the whole org writes, whatever its volume, naming
   * what it is about to do: answered by --yes, or on the terminal; with none
   * to answer it, refused (`CONFIRMATION_UNAVAILABLE`), and declined
   * (`WRITE_DECLINED`), nothing written either way.
   */
  const askTheWholeOrg = async (
    question: WholeOrgConfirmation,
    plan: WritePlan,
    sample?: WholeOrgSample,
  ): Promise<void> => {
    const what = wholeOrgQuestionWords(question, plan, args.target, sample);
    if (args.yes) {
      say(`  --yes: written without the question: ${what}`);
      runAudit().confirm('volume');
      return;
    }
    if (process.stdin.isTTY !== true) {
      throw new ForgeRunGateError(
        'CONFIRMATION_UNAVAILABLE',
        `A clone of the whole org asks before it writes ${what}, and no terminal is there to ` +
          'answer: give --yes to write it. Nothing was written.',
      );
    }
    const yes = await confirm(wholeOrgQuestion(what), undefined, runController.signal);
    // A Ctrl-C while the question waits stops the run there, as one that came
    // before the executor had it: no answer, nothing written.
    if (runController.signal.aborted) {
      throw new QuestionInterrupted(
        'interrupted at its question: the clone stopped before it wrote anything',
      );
    }
    if (!yes) {
      throw new ForgeRunGateError(
        'WRITE_DECLINED',
        'The clone of the whole org was declined at its question. Nothing was written.',
      );
    }
    runAudit().confirm('volume');
  };
  const beforeWrite = async (boundary: ForgeWriteBoundary): Promise<void> => {
    if (wholeOrg) return wholeOrgGate(boundary);
    const plan = writePlanOf(boundary.objects);
    let storage: DataStorage | { unread: string };
    try {
      storage = await readDataStorage(targetLimits);
    } catch (err: unknown) {
      storage = { unread: extractErrorMessage(err) };
    }
    // What the target's automation that still runs creates under each record
    // the run writes, counted with the records, as a clone of the whole org
    // counts it: on a trap org, 41 accounts and their 1 200 contacts were
    // said to take 2.58 MB of the 5 MB it had left, and a flow no mute
    // reaches opens a task under each contact, about 2.3 MB more.
    const { running, lines: muteNarrowed } = atTheRows(boundary, plan);
    const automation = automationRoomOf(running, (objectApiName, act) =>
      rowWrites(objectApiName, act),
    ).perRecord;
    const check = storageCheckOf(plan, storage, automationBytesOf(plan, automation));
    say('');
    for (const line of writePlanLines(plan, check, args.target)) say(line);
    for (const line of muteNarrowed) say(line);
    // The daily API requests the rows take of the target, read with its
    // storage, or on their own when the storage could not be read: a clone
    // into an org whose integrations had spent the day's requests stopped part
    // way through, its records refused with REQUEST_LIMIT_EXCEEDED.
    const budget: ApiBudget | { unread: string } | undefined =
      'unread' in storage
        ? await readApiBudget(targetConn).catch((err: unknown) => ({
            unread: extractErrorMessage(err),
          }))
        : storage.dailyApiRequests;
    // The checkpoint asked first, scoped from the objects the rows go to and
    // what still runs as they go in — what the mute keeps quiet held quiet —
    // before its requests are counted with the run's: they are among them.
    let checkpointFailed: string | undefined;
    if (checkpoints && plan.totalRows > 0) {
      const writing = new Set(plan.objects.map(({ objectApiName }) => objectApiName));
      const ask: CommandCheckpointAsk = {
        written: boundary.objects
          .map(({ objectApiName }) => objectApiName)
          .filter((name) => writing.has(name)),
        running,
      };
      try {
        checkpointPlanned = { ask, estimate: await checkpoints.scope(ask) };
      } catch (err: unknown) {
        checkpointFailed = beforeRunFailedWords(err).replace(/ Nothing was written\.$/, '');
      }
    }
    // Priced with what the command sent the target before this gate, as
    // counted, as a clone of the whole org and a seed are: the price of the
    // writes alone was under what its summary's `sent` then said.
    const gate = forgeWriteBudgetOf({
      plan,
      updatedAfterInsert: [...updatedNames],
      ...(boundary.readBack !== undefined ? { readBack: boundary.readBack } : {}),
      ...(checkpointPlanned ? { checkpoint: checkpointPlanned.estimate } : {}),
      mute: muteLeaseRequests(mute?.plan),
      ...deliverabilityPartOf(emails?.ofRun),
      // And the read of what the target's automation did, as the run ends.
      ...observePartOf(!args.rehearse && plan.totalRows > 0),
      sentBefore: sentBeforeTheGate().target,
      budget,
      target: args.target,
    });
    allowedAtTheGate = splitAllowanceAnswerOf(gate.api);
    pricedAtTheGate = { target: gate.api };
    say(apiRequestsLine(gate.api, args.target));
    if (checkpointPlanned) {
      for (const line of checkpointEstimateLines(checkpointPlanned.estimate)) say(line);
    }
    // The emails the target's flows send as these records go in, against what
    // it has left today, as the target counts them — a Developer Edition's
    // email alerts against its single emails too: read only when they send
    // some. Past them, the run is refused, as Autopilot's and Seed's are: a
    // clone of 36 contacts into a Developer Edition said its alerts fitted in
    // the workflow emails, and took its single emails from −75 to −117.
    const sending = emailsPerInsertOf(gated);
    let overEmails: string | undefined;
    let emailCounts: Array<{ limit: string; emails: number }> | undefined;
    if (sending.length > 0) {
      const limits = await readEmailLimits(targetConn).catch((err: unknown) => ({
        unread: extractErrorMessage(err),
      }));
      const emails = countedEmailChecksOf(plan, sending, limits);
      for (const line of emailCheckLines(emails, args.target)) say(line);
      overEmails = emailRefusal(emails, args.target);
      emailCounts = emails.map((check) => ({ limit: check.limit, emails: check.emails }));
    }
    // What sends and could not be read counted as sending nothing, and the
    // lines said no word of it, a flow a package installed among them, which
    // no one reads. It is said, as Sync and Autopilot say it, and refuses
    // nothing: --accept-automation, without which a run that fires anything
    // unread writes nothing, already covers it.
    const emailsUncounted = emailsUncountedOf(gated, insertsOf(plan));
    if (emailsUncounted !== undefined) {
      say(`  emails: not counted, ${emailsUncounted} could not be read`);
    }
    // Of a clone from records, its roots are what a refusal of its volume
    // takes fewer of: as many as fit, each with what its clone copies.
    const rootsQuery = args.roots?.query?.roots;
    const fewerForTotal = fewerRootsOf(boundary, rootsQuery, {
      taken: plan.totalRows,
      room: args.maxTotal,
      each: (rows) => `about ${Math.ceil(rows)} records`,
      past: `the ${args.maxTotal} --max-total holds the run to`,
    });
    const overTotal =
      plan.totalRows > args.maxTotal
        ? fewerForTotal
          ? rootsMaxTotalRefusal(plan.totalRows, args.maxTotal, fewerForTotal, args.dryRun)
          : maxTotalRefusal(plan.totalRows, args.maxTotal, args.dryRun)
        : undefined;
    const fewerForStorage =
      check.verdict === 'exceeds'
        ? fewerRootsOf(boundary, rootsQuery, {
            taken: check.estimateMB,
            room: storageRoomMB(check),
            each: (megabytes) => `about ${formatMB(megabytes)} MB`,
            past: `what ${args.target} has left`,
          })
        : undefined;
    const overStorage = fewerForStorage
      ? rootsStorageRefusal(check, args.target, fewerForStorage)
      : storageRefusal(check, args.target);
    // The checkpoint's refusal in the command's words, and the requests past
    // what the target has left, each said whatever else refuses the run.
    const checkpointRefused =
      checkpointFailed ??
      (gate.stop?.refusal !== undefined ? checkpointRefusedWords(gate.stop.refusal) : undefined);
    // The rows the target refuses for a record lock go again, which no
    // estimate made before the write counts: said, as the gate of a clone of
    // the whole org and a sync say it.
    const overBudget = apiBudgetRefusal(gate.api, args.target, LOCK_RESENDS_NOT_COUNTED)?.replace(
      / Nothing was written\.$/,
      '',
    );
    // Each under the code a real run refused for it alone is refused with.
    const refusals = (
      [
        [CHECKPOINT_REFUSED, checkpointRefused],
        ['MAX_TOTAL_EXCEEDED', overTotal],
        ['STORAGE_EXCEEDED', overStorage],
        ['EMAILS_EXCEEDED', overEmails],
        [API_BUDGET_EXCEEDED, overBudget],
      ] as const
    ).flatMap(([code, message]): Array<{ code: ForgeRunGateErrorCode; message: string }> =>
      message !== undefined ? [{ code, message }] : [],
    );
    if (boundary.dryRun) {
      for (const refusal of refusals) say(`  ${wouldBeRefusedLine(refusal)}`);
      dryRunRefusals.push(...refusals);
      // What the refusal for the emails named before a row was read, of an
      // object the run writes nothing of: said here, where the rows are known.
      const idleSenders =
        emailsStop && emails ? sendersOfNothingWritten(emails.ofRun.senders, plan) : [];
      const idleLine = sendersOfNothingWrittenLine(idleSenders);
      if (idleLine !== undefined) say(idleLine);
      const automationBytes = automationBytesOf(plan, automation);
      dryRunWritePlan = {
        totalRows: plan.totalRows,
        storageBytes: plan.storageBytes,
        ...(automationBytes > 0 ? { automationBytes } : {}),
        objects: plan.objects,
        ...(plan.leftOut ? { leftOut: plan.leftOut } : {}),
        ...(emailCounts !== undefined ? { emails: emailCounts } : {}),
        ...(emailsUncounted !== undefined ? { emailsUncounted } : {}),
        ...(idleSenders.length > 0 ? { emailSendersOfNothingWritten: idleSenders } : {}),
      };
      return;
    }
    if (refusals.length > 0) {
      const words = (message: string): string => `${message} Nothing was written.`;
      alsoRefusedAtGate = refusals
        .slice(1)
        .map(({ code, message }) => ({ code, message: words(message) }));
      throw new ForgeRunGateError(refusals[0].code, words(refusals[0].message));
    }
    // Let through: what it is about to write, for a gate of the same target
    // to take off until the run's entry ends it, as the panel notes it. Two
    // runs into one org at once did not see each other. Its end is weighed
    // as this gate weighs each record, a person account at 4 KB.
    if (targetOrgId !== undefined && !args.rehearse) {
      noteRunBegun(
        { action: 'forge_execute', orgId: targetOrgId, operationId },
        { mb: check.estimateMB, rowBytes: rowBytesOf(plan) },
      );
    }
  };

  // The user the run writes as, read from the target's identity as the run
  // begins and kept in its journal's head and its summary's result, as the
  // panel keeps it: the run's removal takes the duplicate record sets the
  // target's rules made of its records only when it knows that user, and its
  // sweep holds what the target's automation made to it. Live, kept nowhere,
  // the removal of a clone's journal left two such sets behind, empty. Bounded:
  // a target that does not say leaves the run to go on without it. A dry run
  // writes nothing to remove.
  const runUserId =
    args.dryRun || args.rehearse
      ? undefined
      : await readRunUser(() => targetConn.identity(), 'sandforge clone');
  say(
    `\nexecuting… (${args.dryRun ? 'DRY-RUN' : 'REAL'}${args.tables ? ', WHOLE TABLES' : ''}${wholeOrg ? ', WHOLE ORG' : ''}${args.upsert ? ', UPSERT' : ''}${args.expandOrphans ? ', EXPAND-ORPHANS' : ''}${args.applyAssignmentRules ? ', ASSIGNMENT-RULES' : ''}${args.files ? ', FILES' : ''}${args.pageSize !== undefined ? `, READ IN PAGES OF ${args.pageSize}` : ''})`,
  );
  // The record types were read for the run, before the executor had it: the
  // extension counts them among its calls. A summary that counts none is left
  // so, as the extension leaves it: theirs alone would read as the run's.
  const withRecordTypeCalls = (counted: ExecutionSummary): ExecutionSummary =>
    counted.apiCalls === undefined
      ? counted
      : { ...counted, apiCalls: counted.apiCalls + recordTypeCalls };
  /**
   * The summary --json prints and --summary writes, of the run as `counted`
   * has it at `at`: the whole run once it ended, what it has created so far
   * while it goes, what it had created when it was stopped.
   *
   * @param ended - How the run ended, once it did: first in `result`, as
   *   Sync and Seed give it. A run that ended with refusals was said only by
   *   its counts, and a CI job reading the summary took it for a success.
   */
  const runDocument = (
    counted: ExecutionSummary,
    at: Date,
    state: { running?: true; interrupted?: true; error?: string } = {},
    ended?: ForgeRunStatus,
  ) => ({
    tool: 'sandforge-clone',
    version: 1,
    source: args.source,
    target: args.target,
    // The org the run wrote to, by its own id: a removal goes to that org and
    // to no other, whatever alias names it by then.
    ...(targetOrgId ? { targetOrgId } : {}),
    // The record it cloned from, or the tables it read, each under its
    // condition, or the whole org.
    ...(args.tables
      ? { objects: args.tables }
      : wholeOrg
        ? { wholeOrg: true as const }
        : args.roots
          ? { roots: rootsAskedJson(args.roots, graph) }
          : { record: args.record }),
    dryRun: args.dryRun,
    // What the run anonymized, and in which mode (`sandforge.anonymization.mode`):
    // said of a clone of the whole org alone, it went unsaid of a record's.
    ...anonymizationJson(args, graph),
    upsert: args.upsert,
    expandOrphans: args.expandOrphans,
    // Whether the run's writes let the target's assignment rules apply.
    applyAssignmentRules: args.applyAssignmentRules,
    files: args.files !== undefined,
    // The file the run's choices came from, and the decisions it held: those
    // the run applied are in result.decisionsApplied, with their rows.
    ...(args.choicesFrom
      ? {
          choices: {
            from: args.choicesFrom.flag,
            file: args.choicesFrom.path,
            ...(args.decisions ? { decisions: args.decisions } : {}),
          },
        }
      : {}),
    graph: graphJson(graph, plan),
    // Of a sample of the whole org, what its plan drew, as its gate said it;
    // what the run wrote of it is in result.sample.
    ...(sampleSaid ? { sample: sampleJson(sampleSaid) } : {}),
    // What the target runs on the objects the run writes, read before the
    // run: flows, triggers, processes and workflow rules per object, what of
    // them sends messages or runs after commit, the assignment and duplicate
    // rules, the custom permissions that keep a flow quiet and whether the
    // user the run writes as holds them, and what could not be read; and
    // whether it delivers the emails of what still runs, read only when
    // something may send one.
    targetAutomation: emails?.ofRun.read
      ? { ...targetAutomation, deliverability: emails.ofRun.read.reading }
      : targetAutomation,
    // What the run muted of it, asked with --mute-automation: the permission
    // sets assigned to its user for the run, what they silenced, what still
    // ran, what they lifted beside, and whether they were taken back. Of a
    // dry run, what a real one would do, and the plan it is made from.
    ...(mutedAutomation ? { mutedAutomation } : args.dryRun ? dryRunMuteOf(mute) : {}),
    // What the mute planned again once the rows were read no longer assigns
    // and lifts, each by name.
    ...(mutePlannedAgain ? { mutePlannedAgain } : {}),
    // Its API requests: what the gate priced, and what each org was sent.
    ...apiRequestsDocument(),
    // What may refuse a removal of the run's records, per object: the flows
    // before a delete, the Apex triggers on one, the records that lock past
    // Draft.
    removalRisks,
    // What the target holds against the rows, read from its metadata before
    // the run: each gap with its kind, severity, object, field and the
    // decisions it allows, and the decision of the run that answers it
    // (`answeredBy`); what could not be read, and what the read cost.
    targetGaps: gapsWithAnswers(targetGaps, gapDecisions),
    // Of a dry run, the changes to the target's metadata that would let the
    // rows go in as they are, for whoever administers it: none for a rule the
    // mute lifts.
    ...dryRunAdminChanges(args.dryRun, targetGaps, counted.gaps, liftedByMute),
    // The external ids --upsert may match by that the run writes neutralized.
    ...(upsertKeys.length > 0 ? { neutralizedUpsertKeys: upsertKeys } : {}),
    result: {
      ...(ended ? { status: ended } : {}),
      ...jsonResult(counted, args.readCeiling),
      // The user it wrote as: what its removal and its sweep hold the
      // target's work for the run to.
      ...(runUserId ? { runUserId } : {}),
    },
    // Of a dry run, what its gate counted, and what a real run would be refused for.
    ...(args.dryRun && dryRunWritePlan !== undefined ? { writePlan: dryRunWritePlan } : {}),
    // The checkpoint it took of what it writes before its first write
    // (--checkpoint-first): kept, or deleted once it wrote nothing; of a dry
    // run, what a real run's would hold and cost.
    ...checkpointDocument(),
    ...(args.dryRun ? wouldBeRefusedJson(dryRunRefusals) : {}),
    elapsedMs: elapsedSince(t0, at.getTime()),
    finishedAt: at.toISOString(),
    // The journal the run wrote as it went, and its part: where the ids are
    // past the bound, and what --resume takes the run up from.
    ...(journalPath && journalStore ? { journal: journalPath } : {}),
    ...(journalPart() !== undefined ? { part: journalPart() } : {}),
    // Of a clone of the whole org, the Bulk API jobs the org was still writing
    // as the mute was given back: their records may have gone in unmuted.
    ...(bulkJobsPastMute.length > 0 ? { bulkJobsPastMute } : {}),
    ...state,
  });

  /**
   * The summary --json prints of the dry run of a clone of the whole org,
   * stopped at its gate: what the target runs and holds against the rows, as
   * any dry run says it, and under `wholeOrg` what the run would write and
   * take — per object the records it would insert and how many go in Bulk
   * API jobs, the API requests of both orgs, the Bulk API batches, the data
   * and file storage, how long it writes, what it leaves of the source and
   * why, the personal fields it copies as they are, the objects of managed
   * packages and the phone numbers it writes empty — and what a real run
   * would be refused for.
   */
  const wholeOrgDryRunDocument = (dry: WholeOrgDryRun) => {
    const question = wholeOrgSaid?.question;
    return {
      tool: 'sandforge-clone',
      version: 1,
      source: args.source,
      target: args.target,
      dryRun: true,
      ...anonymizationJson(args, graph),
      files: args.files !== undefined,
      graph: graphJson(graph, plan),
      // As a dry run of a record or of tables says them: what it would
      // insert, and what its gate counted, the count a run is held to.
      result: {
        wouldInsertCount: dryRunWritePlan?.totalRows ?? dry.totalRows,
        failedCount: 0,
      },
      ...(dryRunWritePlan !== undefined ? { writePlan: dryRunWritePlan } : {}),
      targetAutomation: emails?.ofRun.read
        ? { ...targetAutomation, deliverability: emails.ofRun.read.reading }
        : targetAutomation,
      ...dryRunMuteOf(mute),
      ...(mutePlannedAgain ? { mutePlannedAgain } : {}),
      removalRisks,
      targetGaps: gapsWithAnswers(targetGaps, gapDecisions),
      wholeOrg: {
        // Of a sample, what its plan drew, said before the rest: the counts
        // below are the plan's.
        ...(dry.sample ? { sample: sampleJson(dry.sample) } : {}),
        wouldInsert: dry.wouldInsert,
        totalRows: dry.totalRows,
        requests: { target: dry.targetRequests, source: dry.sourceRequests },
        ...(dry.bulkBatches ? { bulkBatches: dry.bulkBatches } : {}),
        storage: dry.storage,
        ...(dry.files ? { files: dry.files } : {}),
        durationSeconds: dry.durationSeconds,
        leftOut: dry.leftOut,
        personalAsIs: dry.personalAsIs,
        ...(dry.personAccountsAsBusiness !== undefined
          ? { personAccountsAsBusiness: dry.personAccountsAsBusiness }
          : {}),
        // As the panel's question names them (`WholeOrgConfirmation`).
        managedPackages: question?.managedPackages ?? [],
        ...(question?.contactPointsBlanked !== undefined
          ? { contactPointsBlanked: question.contactPointsBlanked }
          : {}),
        ...(question?.carried ? { carried: question.carried } : {}),
        // The question the run asks on a terminal before it writes, in its
        // own words: what someone shown this dry run agrees to when nobody is
        // at a terminal to be asked, and a run given --yes asks nothing.
        // None when a real run would be refused, which asks none.
        ...(question && dryRunWritePlan && dryRunRefusals.length === 0
          ? {
              question: wholeOrgQuestion(
                wholeOrgQuestionWords(question, dryRunWritePlan, args.target, sampleSaid),
              ),
            }
          : {}),
      },
      ...checkpointDocument(),
      // Its API requests: what the gate priced, and what each org was sent.
      ...apiRequestsDocument(),
      ...wouldBeRefusedJson(dryRunRefusals),
      elapsedMs: elapsedSince(t0),
    };
  };

  /** The checkpoint the run took before its first write, once taken. */
  let checkpointTaken: RunCheckpointTaken | undefined;
  /** What became of it once the run ended: kept, or deleted for a run that wrote nothing. */
  let checkpointInfo: RunCheckpointInfo | undefined;
  /** The checkpoint as the summary gives it: the dry run's estimate, the run's checkpoint. */
  const checkpointDocument = (): {
    checkpoint?: RunCheckpointEstimate | RunCheckpointInfo;
  } => {
    const checkpoint = args.dryRun
      ? checkpointPlanned?.estimate
      : (checkpointInfo ?? checkpointTaken);
    return checkpoint !== undefined ? { checkpoint } : {};
  };
  /**
   * Keep the checkpoint the run took first once it wrote a record, whatever
   * became of it after; delete it when it wrote none. Once, as the run ends.
   */
  const settleCheckpoint = async (): Promise<void> => {
    if (!checkpoints || !checkpointTaken || checkpointInfo) return;
    try {
      checkpointInfo = await checkpoints.settle(checkpointTaken, wroteToTarget);
    } catch (err: unknown) {
      // Only its deletion can fail: kept, and said, never the run's failure.
      checkpointInfo = checkpointTaken;
      say(
        `warning: the checkpoint '${checkpointTaken.name}' taken before the run, which wrote ` +
          `nothing, could not be deleted (${extractErrorMessage(err)}): delete it with ` +
          `${commandOf('checkpoint')} delete --org ${args.target} --checkpoint ${checkpointTaken.checkpointId}`,
      );
    }
    for (const line of checkpointSettledLines(checkpointInfo)) say(line);
  };

  // The journal the run writes as it goes: begun with how the run was set up,
  // or the journal of the run it takes up, gone on in as a part of its own.
  let journalStore: ForgeRunStore | undefined;
  let journalId: string | undefined;
  if (journals && targetOrgId !== undefined) {
    if (journalPath && args.resume) {
      await journals.resumingAt(journalPath);
      journalId = (await journals.headAt(journalPath))?.journalId;
    } else {
      journalId = `sandforge-clone-${new Date(t0).toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
      journalPath = journals.pathOf(journalId);
      // Held from before its first line to its part's end: a removal of the
      // run, from this terminal or another, or from VS Code, is refused while
      // it writes. Its name is its own, which no other run holds.
      const held = lockForgeRun(journalPath, {
        journalId,
        ranFrom: 'commandLine',
        target: args.target,
      });
      if ('lock' in held) interrupts.journalLock = held.lock;
      await journals.begin(
        journalId,
        targetOrgId,
        new Date(),
        {
          sourceOrgId: args.source,
          fingerprint,
          targetSalesforceOrgId: targetOrgId,
          ...(args.record ? { recordId: args.record } : {}),
          // Kept for the run to be muted again when it is taken up.
          ...(args.muteAutomation ? { muteAutomation: true as const } : {}),
          // And to copy its files again, --resume given without --files.
          ...(args.files ? { files: args.files } : {}),
          // The command's own choices are in the fingerprint: `cliRunSetup`. A
          // clone of whole tables keeps the config it ran with, its filters and
          // the objects it left out, which the summary of its journal names.
          startedWith: { graph, config: runConfig },
        },
        runUserId,
      );
    }
    journalStore = journals.openAt(journalPath);
    // An environment never takes a run up: stopped, its next apply takes the
    // run back and runs it whole, its state knowing nothing of a --resume.
    say(
      relayedByAnEnvironment()
        ? `journal: ${journalPath}`
        : `journal: ${journalPath} (--resume ${typedWord(journalPath)} takes the run up if it stops)`,
    );
  }
  /** The part of the journal this run writes, once it began it. */
  const journalPart = (): number | undefined =>
    journalStore && journalStore.partCount > 0 ? journalStore.partCount - 1 : undefined;
  /**
   * Of a run of a sample that wrote nothing, its plan let go with its
   * journal: the dry run's it took up put back where it was given, for
   * --fit-plan to write it again — a run refused at its gate, or declined at
   * its question, would otherwise have spent it —, one it drew removed.
   */
  const releaseThePlan = async (): Promise<void> => {
    if (!args.sample || args.dryRun || args.resume || journalId === undefined) return;
    const dir = runPlanDirOf(storagePath, journalId);
    if (replayed && existsSync(dir) && !existsSync(replayed.dir)) {
      try {
        renameSync(dir, replayed.dir);
        return;
      } catch {
        // Not put back: removed below, as one the run drew.
      }
    }
    await removeSamplePlan(dir);
  };
  /**
   * Say in the journal how the part ended, once the run is over: a part that
   * wrote nothing — stopped at its gate — taken up from another leaves that
   * one's end, and a run of its own that wrote nothing leaves no journal.
   */
  const endJournal = async (status: ForgeRunPartEnd, wrote: boolean): Promise<void> => {
    if (!journals || !journalPath || !journalStore) return;
    journalStore.close();
    const path = journalPath;
    try {
      if (!wrote && resumedEnd) await journals.stopAt(path, resumedEnd.status, resumedEnd.forgeId);
      else if (!wrote && !args.resume) {
        rmSync(path, { force: true });
        rmSync(path.replace(/\.ndjson$/, '.end.json'), { force: true });
        await releaseThePlan();
      } else await journals.stopAt(path, status, `${journalId ?? 'run'}#${journalPart() ?? 0}`);
    } catch (err: unknown) {
      process.stderr.write(
        `The journal ${path} could not be ended (${extractErrorMessage(err)}).\n`,
      );
    } finally {
      // Its part ended, the run writes the journal no more: a removal may
      // take it back while the command still says what it did.
      interrupts.journalLock?.release();
    }
  };

  // A sample of the whole org, drawn before the run's gate or taken up: a dry
  // run keeps the plan it draws in forge-samples/ for a day, a run beside its
  // journal, where the dry run's it was given goes first (--fit-plan).
  let sampleStream: ForgeSampleStream | undefined;
  if (args.sample) {
    const sample = args.sample;
    let plan = replayed;
    if (replayed && !args.dryRun && journalId !== undefined) {
      try {
        plan = await adoptSamplePlan(replayed, storagePath, journalId);
      } catch (err: unknown) {
        await endJournal('failure', false);
        process.stderr.write(
          `The plan of --fit-plan ${replayed.dir} could not be moved beside the run's journal ` +
            `(${extractErrorMessage(err)}): keep it in ${joinPath(storagePath, 'forge-samples')}, ` +
            'where its dry run put it. Nothing was written.\n',
        );
        process.exit(1);
      }
    }
    if (plan) {
      say(
        `sample: takes up the plan ${plan.dir}, drawn ${plan.manifest.drawnAt}: no root is ` +
          'drawn again',
      );
    } else if (args.resume) {
      say('sample: the run taken up goes on with the plan its journal names');
    } else {
      say(sampleReadsLine(graph, sample.options, args.source));
      const earlier = args.dryRun
        ? undefined
        : await lastDryRunPlan(storagePath, drawFingerprint, new Date()).catch(() => undefined);
      if (earlier instanceof SamplePlan) {
        say(
          `  a dry run drew a plan of this setup at ${earlier.manifest.drawnAt}: this run draws ` +
            `its own; --fit-plan ${earlier.dir} writes that one's records instead`,
        );
      }
    }
    // What the target's automation that still runs creates under each record
    // the sample keeps, taken off what it may take as it is cut.
    const room = automationRoomOf(
      { firing: stillRunningOf(gated, undefined, runWrites).firing },
      (objectApiName, act) => runWrites(objectApiName, act),
    ).perRecord;
    // What the source has left today: reading the roots' ids past a tenth of
    // it is refused before one is read.
    const sourceBudget =
      plan || args.resume
        ? undefined
        : await readApiBudget(connOf(conns, args.source)).catch(unreadOf);
    sampleStream = {
      options: sampleOptionsOfTheLine(sample),
      budget: async () => {
        const storage = await readDataStorage(targetLimits).catch(unreadOf);
        // The target's daily requests and Bulk API batches hold the records
        // the sample writes as its gate holds them: read with the storage,
        // or the requests on their own when it could not be, as the gate
        // reads them.
        const requests =
          'unread' in storage
            ? await readApiBudget(targetConn).catch(unreadOf)
            : storage.dailyApiRequests;
        const bulkBatches = 'unread' in storage ? undefined : storage.dailyBulkApiBatches;
        return sampleBudgetOf({
          storage,
          sample,
          target: args.target,
          automation: room,
          allowances: {
            ...(requests ? { requests } : {}),
            ...(bulkBatches ? { bulkBatches } : {}),
            sentBefore: sentBeforeTheGate().target,
            updatedAfterInsert: [...updatedNames],
          },
        });
      },
      keepAt:
        args.dryRun || journalId === undefined
          ? dryRunPlanDirOf(storagePath, drawFingerprint)
          : runPlanDirOf(storagePath, journalId),
      fingerprint: drawFingerprint,
      ...(plan ? { plan } : {}),
      ...(sourceBudget && 'remaining' in sourceBudget
        ? { sourceRequestsLeft: sourceBudget.remaining }
        : {}),
      onProgress: samplingProgressPrinter(say),
    };
  }

  let summary: ExecutionSummary;
  const outcomeLine = objectOutcomePrinter(graph);
  const executor = new ForgeExecutor(executorDeps);
  // The summary file follows the run object after object: a process killed
  // part way leaves what the run had created by the last object it ended,
  // which --remove takes back. A file that cannot be written is said once.
  let summaryUnwritable = false;
  const keepSummary = (document: unknown): void => {
    if (!args.summary) return;
    const failure = writeWhole(args.summary, document);
    if (failure && !summaryUnwritable) {
      summaryUnwritable = true;
      process.stderr.write(`The summary could not be written to ${args.summary} (${failure}).\n`);
    }
  };
  let rowsKept = -1;
  const keepSoFar = (): void => {
    const soFar = executor.summarySoFar();
    if (!soFar) return;
    const rows = soFar.successCount + soFar.linkedCount + soFar.updatedCount + soFar.failedCount;
    if (rows === rowsKept) return;
    rowsKept = rows;
    keepSummary(runDocument(withRecordTypeCalls(soFar), new Date(), { running: true }));
  };
  // From here a Ctrl-C stops the run between two calls to the org, as Abort
  // does in the panel, and the summary says what it had created by then.
  // Killed outright, a clone printed nothing, and --remove had nothing to
  // take it back from.
  running.executor = executor;
  await stopIfInterrupted(() => endJournal('cancelled', false));
  // The lease is taken as late as it can be: once the gate has let the rows
  // through, just before the first is written — the executor hands every row
  // to `beforeWrite` before it writes one. Taken before the executor had the
  // run, it held the bypass through every read of the rows. The executor
  // gives it back once its last write is through, before it reads back the
  // record types the target gave; it is given back again as the run ends,
  // written, failed, stopped or thrown alike, before anything is said of it.
  let held: HeldMute | undefined;
  /**
   * Of a clone of the whole org, the Bulk API jobs it lost that the org was
   * still writing when the mute was given back: said, and given with --json
   * under `bulkJobsPastMute`, their rows perhaps written with the automation on.
   */
  let bulkJobsPastMute: ForgeBulkJobPastMute[] = [];
  let lostJobsWaited: Promise<void> | undefined;
  /**
   * Wait, once, for the jobs the run lost to end before the mute is given
   * back: a job the org goes on writing after the bypass is gone writes its
   * rows with every flow and trigger the mute was asked to keep quiet.
   */
  const jobsEnded = (): Promise<void> =>
    (lostJobsWaited ??= lostJobsBeforeTheMute(lostJobs, args.target, say).then((still) => {
      bulkJobsPastMute = still.map(({ objectApiName, jobId }) => ({
        objectApiName,
        ...(jobId ? { jobId } : {}),
      }));
    }));
  const leaseAtTheGate = async (
    boundary: ForgeWriteBoundary,
  ): Promise<ForgeWriteGateAnswer | undefined> => {
    await beforeWrite(boundary);
    if (boundary.dryRun || args.dryRun) return undefined;
    // The checkpoint asked first is taken once the gate let the rows through,
    // the flag the answer a question would have had, and before the lease:
    // the bypass is held for the writes alone, and the lease dates no record
    // the checkpoint holds.
    if (checkpoints && checkpointPlanned && !checkpointTaken) {
      const planned = checkpointPlanned;
      const took = await takeCheckpointFirst(() =>
        checkpoints.take(planned.ask, planned.estimate, { signal: runController.signal }),
      );
      if ('stop' in took) {
        if (took.stop.code !== CHECKPOINT_REFUSED) {
          throw new CheckpointTakeInterrupted(checkpointStopWords(took.stop));
        }
        throw new ForgeRunGateError(CHECKPOINT_REFUSED, checkpointStopWords(took.stop));
      }
      checkpointTaken = took.checkpoint;
      for (const line of checkpointTakenLines(took.checkpoint, args.target, muteAutomation)) {
        say(line);
      }
    }
    if (!mute?.prepared || held) return allowedAtTheGate;
    const lease = await mute.prepared
      .acquire(`sandforge clone ${t0}`)
      .catch(async (err: unknown) => {
        if (!isMuteRefusedError(err)) throw err;
        recordClone({ outcome: 'stopped', code: err.code, context: runAudit().context() });
        // Refused before its first write: the checkpoint taken for it goes.
        await settleCheckpoint();
        return endRefused(err.refusal);
      });
    held = lease;
    mutedAutomation = lease.outcome;
    // A set the lease does not hold leaves running what it was to keep quiet:
    // a sender of it the run was not refused for refuses it now, and the
    // run's end gives the lease back, nothing written. Weighed against the
    // plan the lease was taken from, made again for the rows.
    const relit = emails?.afterLease(
      lease.outcome,
      args.acceptEmails,
      mute.plan ? { plan: mute.plan, writes: rowWrites } : undefined,
    );
    if (relit) throw new ForgeRunGateError(relit.code, relit.message);
    return {
      ...allowedAtTheGate,
      lease: {
        assigned: lease.outcome.assigned.length,
        giveBack: async () => {
          await jobsEnded();
          return lease.release();
        },
      },
    };
  };
  try {
    const executed = await executor
      .execute(
        graph,
        args.source,
        args.target,
        (event) => {
          const line = outcomeLine(event);
          if (line) say(line);
          if (args.summary && OBJECT_ENDS.has(event.status)) keepSoFar();
        },
        withTheJournal(
          {
            // A clone of whole tables goes as the panel's run of a query goes:
            // each table read and written page by page; a clone of the whole
            // org as the panel's run of the whole org.
            ...(wholeOrg
              ? wholeOrgOptions(
                  args,
                  runConfig,
                  graph,
                  recordTypeMappings,
                  (fields) => discovery.personalFields(fields),
                  sampleStream,
                )
              : args.tables
                ? tablesExecuteOptions(args, runConfig, graph, recordTypeMappings, (fields) =>
                    discovery.personalFields(fields),
                  )
                : executeOptions(
                    args,
                    graph,
                    recordTypeMappings,
                    (fields) => discovery.personalFields(fields),
                    rootsHanded,
                  )),
            beforeWrite: leaseAtTheGate,
          },
          journalStore,
        ),
      )
      .finally(async () => {
        if (held) {
          await jobsEnded();
          mutedAutomation = await held.release();
          for (const line of muteLines(mutedAutomation, args.target)) say(line);
        }
      });
    summary = withRecordTypeCalls(executed);
    await settleCheckpoint();
    // The diagnostic says what went through the cursor, as the paged read it shows.
    if (args.pageSize !== undefined) {
      say(
        `read in pages of ${args.pageSize}: ${pagedReads.statements} statement(s) through the ` +
          `org's cursor, ${pagedReads.pages} page(s) answered`,
      );
    }
  } catch (err: unknown) {
    // The dry run of the whole org stops at its gate, nothing of the source
    // read past its counts but what they cannot tell: what it said there is
    // its summary, and a real run it says would be refused ends it as a
    // refusal does, exit 1.
    if (err instanceof WholeOrgDryRunStop) {
      const document = wholeOrgDryRunDocument(err.dryRun);
      if (args.json) process.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
      else console.log(`\ndone in ${document.elapsedMs}ms`);
      if (dryRunRefusals.length > 0) process.exit(1);
      return;
    }
    // Ctrl-C while the checkpoint was taken first, or while the question of
    // a clone of the whole org waited on its answer: nothing of it was kept,
    // and nothing written, recorded stopped before it started.
    if (err instanceof CheckpointTakeInterrupted || err instanceof QuestionInterrupted) {
      recordClone({
        outcome: 'stopped',
        code: ABORTED_BEFORE_START,
        context: runAudit().context(),
      });
      await endJournal('cancelled', false);
      say(err.message);
      process.exit(stopExitCode(interrupted ?? 'SIGINT'));
    }
    // A checkpoint taken first is kept once the run wrote a record, and
    // deleted when it wrote none, before what the run did is said.
    await settleCheckpoint();
    // Recorded as the panel records a run that did not end: stopped at its
    // gate under the gate's code, or for its files under theirs, as the panel
    // records the files it was not to copy; stopped by Ctrl-C, partial once
    // it wrote; failed otherwise, with what it wrote before it threw.
    // A sample refused as it was drawn or taken up, nothing written, is a
    // refusal of the gate under its code: its exit says what to do.
    const gate =
      err instanceof ForgeRunGateError
        ? err
        : args.sample
          ? sampleGateErrorOf(err, args.resume ? 'resume' : 'draw')
          : undefined;
    const filesRefused = err instanceof ForgeFilesRefusedError ? err : undefined;
    const refusedBefore = gate ?? filesRefused;
    const stoppedPartial = refusedBefore ? undefined : partialSummaryOf(err);
    const tallies = stoppedPartial ? auditTalliesOf(stoppedPartial) : undefined;
    const objects = tallies ? forgeAuditObjects(tallies) : [];
    const cancelled = interrupted !== undefined || err instanceof ForgeAbortedError;
    const stoppedOutcome = refusedBefore
      ? 'stopped'
      : cancelled
        ? cancelledRunOutcome(stoppedPartial, objects)
        : 'failure';
    recordClone({
      outcome: stoppedOutcome,
      ...(refusedBefore
        ? { code: refusedBefore.code }
        : stoppedOutcome === 'stopped'
          ? { code: RUN_CANCELLED }
          : {}),
      ...(tallies
        ? {
            objects,
            ...(sourceOrgId ? { source: { origin: 'org' as const, orgId: sourceOrgId } } : {}),
            carried: forgeCarried(tallies),
          }
        : {}),
      ...contactPointsAudit(stoppedPartial?.contactPoints),
      context: runAudit().context(stoppedPartial?.decisionsApplied),
    });
    // Refused before anything was written — the files do not fit in the
    // target, its storage could not be read, or the files could not all be
    // looked up in the source; the records are more than --max-total, or
    // more than the target's data storage has left: said as it is, not as a
    // crash.
    const wrote =
      stoppedPartial !== undefined &&
      stoppedPartial.successCount + stoppedPartial.updatedCount + stoppedPartial.linkedCount > 0;
    await endJournal(cancelled ? 'cancelled' : 'failure', wrote);
    // Refused for its files, it said a sentence with no code and left stdout
    // empty: a CI job could not tell files too big from a crash.
    if (refusedBefore) {
      // With what the stop names of a sample, as the page reads it: what held
      // it, and the MB it needs and may take. A CI job told SAMPLE_CANNOT_FIT
      // alone could not tell a bound it may raise from the storage it cannot.
      const refused: RunRefusal & { sample?: ForgeRunGateError['sample'] } = {
        code: refusedBefore.code,
        message: refusedBefore.message,
        ...(gate?.sample ? { sample: gate.sample } : {}),
      };
      endRefused(refused, gate ? alsoRefusedAtGate : [], sampleRefusalExit(refusedBefore.code));
    }
    const partial = stoppedPartial;
    if (partial && (interrupted !== undefined || err instanceof ForgeAbortedError)) {
      const document = runDocument(withRecordTypeCalls(partial), new Date(), {
        interrupted: true,
      });
      keepSummary(document);
      if (args.json) {
        process.stdout.write(JSON.stringify(document, null, 2) + '\n');
      } else {
        console.log('');
        for (const line of summaryLines(partial, args.dryRun, args.readCeiling)) console.log(line);
      }
      say(interruptedLine(args.summary));
      process.exit(stopExitCode(interrupted ?? 'SIGINT'));
    }
    // A failure past the first objects: what the run had created by then is
    // kept for --remove before the failure is said.
    if (partial) {
      keepSummary(
        runDocument(withRecordTypeCalls(partial), new Date(), { error: extractErrorMessage(err) }),
      );
    }
    throw err;
  } finally {
    interrupts.release?.();
  }

  await endJournal('success', true);

  // The run's entry, as the panel records a run that ended: per object what it
  // created, updated and lost, what it carried from the source, the contact
  // points it neutralized, and how it was set up.
  const tallies = auditTalliesOf(summary);
  // How it ended, as its entry, its summary, its first line and its exit code say it.
  const status = finishedRunStatus(summary);
  // When the run ended, on this machine's clock: a removal dates by it a run
  // whose writes the target did not date, as the wizard dates a history entry.
  const finishedAt = new Date();
  // What the target's automation did because of a run that created or wrote
  // over a record, read once its last write is through, its mute given back
  // and its checkpoint settled: said after its summary, kept in its entry and
  // its summary (`orgReactionCli.ts`).
  const orgReaction =
    targetOrgId !== undefined && !args.rehearse && summary.successCount + summary.updatedCount > 0
      ? await cloneOrgReaction({
          conn: targetConn,
          target: args.target,
          organizationId: targetOrgId,
          document: runDocument(summary, finishedAt, {}, status),
          automation: targetAutomation,
          runUserId,
          sent: () => sentOf(args.target),
          gate: pricedAtTheGate?.target,
        })
      : undefined;
  recordClone({
    outcome: status,
    ...(orgReaction ? { orgReaction: auditOrgReactionOf(orgReaction) } : {}),
    objects: forgeAuditObjects(tallies),
    ...(sourceOrgId ? { source: { origin: 'org' as const, orgId: sourceOrgId } } : {}),
    carried: forgeCarried(tallies),
    ...contactPointsAudit(summary.contactPoints),
    context: runAudit().context(summary.decisionsApplied),
  });

  const elapsed = elapsedSince(t0, finishedAt.getTime());

  // Machine-readable summary for CI/automation. Stable schema. The summary
  // file, when asked for, takes the run's end over what it said as it went:
  // kept before the CSV is written, which could fail once every record was
  // written and left the run with no summary but its journal.
  const document = {
    ...runDocument(summary, finishedAt, {}, status),
    ...orgReactionJson(orgReaction),
  };
  keepSummary(document);

  // BA reconciliation export. Written before the JSON/text summary so a
  // post-execute script can pick it up by tailing the file. Its path was
  // checked before any org was reached (`remapCsvArg`); written only where no
  // file is, a file made there since is not overwritten either.
  let remapRefused: string | undefined;
  if (args.remapCsv) {
    const lines = ['sourceId,targetId'];
    for (const [src, tgt] of Object.entries(summary.remapTable)) {
      // Both IDs are validated SF IDs (15/18 alphanum) — safe to embed
      // without quoting. Defense: in case a future source returns
      // something odd, double-quote both columns to neutralize commas.
      lines.push(`"${src.replace(/"/g, '""')}","${tgt.replace(/"/g, '""')}"`);
    }
    try {
      writeFileSync(args.remapCsv, lines.join('\n') + '\n', { encoding: 'utf8', flag: 'wx' });
      say(
        `remap-csv: wrote ${Object.keys(summary.remapTable).length} mappings to ${args.remapCsv}`,
      );
    } catch (err: unknown) {
      remapRefused =
        (err as NodeJS.ErrnoException | undefined)?.code === 'EEXIST'
          ? `--remap-csv refuses to overwrite existing file: "${args.remapCsv}"`
          : `--remap-csv ${args.remapCsv} could not be written: ${extractErrorMessage(err)}`;
    }
  }

  if (args.json) {
    process.stdout.write(JSON.stringify(document, null, 2) + '\n');
    for (const line of orgReactionSaid(
      orgReaction,
      'clone',
      args.summary ?? journalPath,
      args.target,
    )) {
      say(line);
    }
  } else {
    console.log('');
    console.log(`status:  ${status}`);
    const muteAssigns = (mute?.plan?.assign.length ?? 0) > 0;
    for (const line of summaryLines(summary, args.dryRun, args.readCeiling, muteAssigns)) {
      console.log(line);
    }
    if (summary.roots) {
      console.log('');
      const at = {
        source: args.source,
        target: args.target,
        dryRun: args.dryRun,
        ...(args.roots?.plan !== undefined ? { plan: args.roots.plan } : {}),
        ...(args.resume !== undefined ? { resumed: true } : {}),
      };
      for (const line of rootsLines(summary, at)) console.log(line);
    }
    if (summary.sample) {
      console.log('');
      for (const line of sampleResultLines(summary.sample, args.source)) console.log(line);
    }
    for (const line of orgReactionSaid(
      orgReaction,
      'clone',
      args.summary ?? journalPath,
      args.target,
    )) {
      console.log(line);
    }
    console.log(`\ndone in ${elapsed}ms`);
  }
  if (remapRefused !== undefined) {
    process.stderr.write(`${remapRefused}: the summary names what the run created.\n`);
    process.exit(1);
  }
  // Of the run, as Sync's and Seed's: 1 when it produced only failures, 0 when
  // it did part of its work, unless --fail-on-partial, which makes it 3. A
  // clone of the whole org the target refused part of ends 3 unasked: a copy
  // of an org that left records out is no copy of it.
  const code = runExitCode(status, args.failOnPartial || wholeOrg);
  if (code !== 0) process.exit(code);
}

/**
 * How the command ends on what it threw: a refusal it expects — sf that does
 * not know the alias or wants a sign-in renewed, an alias that is no alias —
 * said as it is, in its words; anything else a fault, with its stack after
 * FATAL. "FATAL:" before "sf does not know SRC" read as a crash of the
 * command, not a line to give otherwise. Exported so it can be tested.
 */
export function endOfAThrow(err: unknown): { line: string; exitCode: number } {
  if (err instanceof SfSessionError) return { line: err.message, exitCode: 1 };
  if (err instanceof Error && err.message.startsWith('Invalid SF org alias:')) {
    return { line: err.message, exitCode: 2 };
  }
  return {
    line: `FATAL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
    exitCode: 1,
  };
}

// Only when run as a script: importing the module must not start a clone.
if (/sandforge-clone\.[cm]?[jt]s$/.test(process.argv[1] ?? '')) {
  holdOutputWhole();
  main().catch((err: unknown) => {
    const end = endOfAThrow(err);
    process.stderr.write(`${end.line}\n`);
    process.exit(end.exitCode);
  });
}
