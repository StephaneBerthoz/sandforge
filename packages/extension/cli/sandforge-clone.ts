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
 *       [--leave-undeletable] [--accept-not-visible] [--json]
 *       [--preview] [--sweep | --sweep-list] [--sweep-late] [--sweep-untied] [--sweep-user <id>]
 *       [--audit <file>]
 *   pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
 *     --verify <summary.json> --target <alias> [--source <alias>] [--values [--out <file>]
 *       [--max-requests <n>]] [--json] [--audit <file>]
 *   pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
 *     --record <recordId> --source <alias> --as-apex <dir>
 *
 * Example:
 *   pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
 *     --record 500XX00000000001AAA \
 *     --source SOURCE-UAT --target TARGET-DEV \
 *     --depth custom --custom-depth 5 --max 50 --dry-run
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { basename, join as joinPath, resolve as resolvePath } from 'node:path';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import { z } from 'zod';
import { loadOrgPair } from './orgPair.js';
import { countRequests, loadOrg, makeConn } from './sfSession.js';
import { journalDirOf } from './journalDir.js';
import { SfSessionError } from './sfFailure.js';
import {
  anonymizationOfPlan,
  anonymizedFieldsLine,
  anonymizedFieldsOf,
  cloneAnonymizationLines,
  cloneAnonymizationOf,
  fieldsNotListedLines,
  fieldsSetAsideLine,
  personalDataWords,
  personalFieldsCopiedJson,
  type CloneAnonymization,
} from './anonymizationWords.js';
import { lostSessionFirst } from './lostSession.js';
import {
  envWords,
  ownOptionWords,
  relayHoldsToItsPlan,
  relayTakes,
  relayedByAnEnvironment,
  startedByTheServer,
} from './relayWords.js';
import { elapsedSince } from './elapsedSince.js';
import { confirm } from './prompt.js';
import { dryRunExit, FAILED_EXIT, runExitCode } from './exitCodes.js';
import { onStopSignal, stopExitCode, type StopSignal } from './stopSignals.js';
import {
  dropJournal,
  interruptedLine,
  journalCutLine,
  journalNotBegun,
  journalStopOf,
  journalStoppedLine,
  leftAtTheStop,
  leftToTakeUp,
  notReachedOf,
  setSinceLines,
  stoppedByJournal,
  stoppedOnAnErrorLines,
  targetLostLine,
  uncertainRetryAt,
} from './cloneTakeUp.js';
import { codeOfAStoppedClone, sayCloneStop, statusOfACutClone } from './cloneStop.js';
import { valuesOfSummary, verifyValuesOfRun } from './cloneValues.js';
import { CloneVerifyRequests } from './readBound.js';
import { auditOutcomeOf } from '../src/modules/dataops/maskingVerification.js';
import { CloneWrittenOver, cloneLeftReads } from '../src/modules/forge/cloneWrittenOver.js';
import { cloneMaskingAuditDetails } from '../src/modules/forge/forgeMaskingVerify.js';
import {
  apiRequestsLine,
  cloneApiRequestsJson,
  moreIfRefused,
  requestsPastTheirPriceLines,
  requestsTheDryRunSpares,
} from './clone/apiRequests.js';
import { asApexMain } from './clone/asApex.js';
import * as chosenMasking from './clone/anonymizationChoices.js';
import { cloneClassificationRefusal } from './clone/classificationRefusal.js';
import { askOfTheMet } from './clone/objectsMet.js';
import * as fieldsTakenUp from './clone/fieldsTakenUp.js';
import { graphOfTheRunTakenUp, sinceJson, sinceLines } from './clone/graphTakenUp.js';
import { planReplayed } from './clone/planReplayed.js';
import { rootsChosenWords, windowWords } from './clone/rootsChosenWords.js';
import {
  configOtherwise,
  optionsBegun,
  optionsDiffer,
  optionsOtherwise,
} from './clone/optionsBegun.js';
import { fileNamed, noRunToTakeUpWords, noSetupWords } from './clone/resumeUnread.js';
import { callsLookedFor, resumeHeld } from './clone/callsBeforeResume.js';

import type {
  EmailSender,
  ForgeAdminChangeGroup,
  ForgeAutomationWrite,
  ForgeBulkJobPastMute,
  ForgeConfig,
  ForgeContactPointsReport,
  ForgeDecisionApplied,
  ForgeDepth,
  ForgeFieldExclusionUnmatched,
  ForgeFilesReport,
  ForgeGap,
  ForgeGraph,
  ForgeLeftOutReason,
  ForgeOrphanParentsCapped,
  ForgePlan,
  ForgeSampleOptions,
  ForgeSamplingProgress,
  ForgeTargetAutomation,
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
  adminChangesOf,
  emailsPerInsertOf,
  forgeGapParts,
  forgeTemplateSelection,
  forgeWriteHeaders,
  formatFileSize,
  isFileBodiedObject,
  leftOutAsEmptyTable,
  mergeGaps,
  keepsOwnersByName,
  readsNamesOfWholeTables,
  removalRisksOf,
  type RunAnonymizationMode,
  filtersInJson,
  filterInWords,
  valuesToType,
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
import {
  graphWithoutUpsertKeys,
  keysAsReadOf,
  keysAsReadSummaryLines,
  personalFactsOf,
  personalUpsertKeysOf,
  upsertKeysAsReadLines,
} from '../src/modules/forge/uniquePersonalFields.js';
import { ForgePlanGenerator, ordersOfTheRun } from '../src/modules/forge/ForgePlanGenerator.js';
import { forgeExecuteOptions } from '../src/modules/forge/ForgeOrchestrator.js';
import { anonymizingTheMet, type ClassifyMet } from '../src/modules/forge/objectsMet.js';
import { CLASSIFICATION_UNREAD } from '../src/core/precheck/unreadClassification.js';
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
import { objectsUnderDuplicateRules } from '../src/modules/seed/seedDuplicateRules.js';
import { ForgeAbortedError, ForgeExecutor } from '../src/modules/forge/ForgeExecutor.js';
import { JournalUnwrittenError } from '../src/modules/forge/forgeAborted.js';
import { RUN_FILE_UNWRITTEN } from '../src/core/engine/callLines.js';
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
  shortTextsLine,
  type PIIFieldInfo,
} from '../src/modules/forge/ForgeAnonymizer.js';
import { shortTextsSummaryLines } from '../src/modules/forge/anonymizedAsWritten.js';
import { heldInKeysLines, withHeldInKeys } from '../src/modules/dataops/keysHolding.js';
import { namesInTextsLines } from '../src/modules/dataops/namesInTexts.js';
import { whySkippedRowsIgnored } from '../src/modules/forge/stages/RunDecisions.js';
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
  SamplePlan,
  adoptSamplePlan,
  dryRunPlanDirOf,
  lastDryRunPlan,
  removeSamplePlan,
  runPlanDirOf,
  sweepSamplePlans,
} from '../src/modules/forge/sample/samplePlanStore.js';
import { planFingerprintsOf } from '../src/modules/forge/sample/planSetup.js';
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
import { PIIDetector, personalFieldsByApiName } from '../src/core/precheck/PIIDetector.js';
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
import { ACCOUNT_CONTACT_RELATION } from '../src/core/common/platformRecords.js';
import { publishArticleVersion } from '../src/core/common/articlePublication.js';
import { insertAlone } from '../src/core/common/insertAlone.js';
import { withZeroKeysTaken } from '../src/core/common/zeroKeys.js';
import { allowanceAnswerOf, objectsARuleMayBlock } from '../src/modules/forge/ruledRows.js';
import { parseRecordTypeInfos } from '../src/core/metadata/recordTypeAvailability.js';
import { readRecordTypePicklists } from '../src/core/metadata/recordTypePicklists.js';
import { readAsNoted } from '../src/core/metadata/readAs.js';
import { describePicklistChange } from '../src/modules/forge/stages/RecordTypePicklists.js';
import { describeCurrencyReplaced, orgCurrencyOf } from '../src/core/common/recordCurrencies.js';
import { ForgeFilesRefusedError } from '../src/modules/forge/stages/FileCopier.js';
import {
  insertFile,
  readFileBody,
  remainingFileStorageMB,
} from '../src/modules/forge/fileTransfer.js';
import {
  readEarlierRemovals,
  removalsPath,
  runKey,
  type EarlierRemovals,
  type RunRemovals,
} from '../src/modules/forge/cloneRunRemovals.js';
import { readRunUser } from '../src/modules/sync/runUser.js';
import { ABORTED_BEFORE_START, noteRunBegun } from '../src/modules/audit/auditTrail.js';
import type { WriteRun } from '../src/modules/audit/auditTrail.js';
import {
  cloneOrgReaction,
  observePartOf,
  orgReactionJson,
  orgReactionSaid,
} from './orgReactionCli.js';
import { auditOrgReactionOf } from '../src/modules/audit/orgReaction.js';
import {
  auditTalliesOf,
  stoppedRunRecord,
  contactPointsAudit,
  forgeAuditObjects,
  forgeCarried,
} from '../src/modules/forge/forgeAudit.js';
import { refusedFormsLines } from '../src/modules/forge/stages/contactPointForms.js';
import { ForgeRunAudit } from '../src/modules/forge/forgeRunAudit.js';
import { finishedRunStatus, type ForgeRunStatus } from '../src/modules/forge/runResult.js';
import { ForgeTargetLostError } from '../src/modules/forge/targetWatch.js';
import {
  answerOf,
  automationLines,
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
  deliverabilityPartOf,
  countedEmailChecksOf,
  emailCheckLines,
  emailRefusal,
  emailsUncountedOf,
  insertsOf,
  objectsUpdatedAfterInsert,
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
  objectsWrittenOf,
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
import { conditionHeaders } from '../src/core/common/updateUnlessChanged.js';
import {
  isExcludedFromCopy,
  isNeverCopied,
  isNeverCopiedWhenPicked,
} from '../src/modules/forge/excludedObjects.js';
import { datesIn } from '../src/modules/forge/movedDates.js';
import { neverClonedRootWords } from '../src/modules/forge/neverClonedRoot.js';
import { entryOf } from '../src/modules/forge/objectNames.js';
import {
  noUserCreates,
  readCreateFacts,
  whyNotCreatableOver,
  type CreateFactsDeps,
  type NotCreatableBy,
} from '../src/modules/forge/targetCreators.js';
import { beforeRunFailedWords } from '../src/modules/checkpoint/beforeRunCheckpoint.js';
import {
  checkpointEstimateLines,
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
  planMute,
  type HeldMute,
  type MutePlannedAgain,
  type RunMute,
} from '../src/modules/forge/AutomationMuteLease.js';
import { surelyWrittenOf, writesOfTheRehearsal } from '../src/modules/forge/firingAtTheRows.js';
import {
  automationPastTheGraph,
  judgedAtTheRows,
  pastTheGraphLines,
} from '../src/modules/forge/firingPastTheGraph.js';
import type { RunWrites } from '../src/modules/forge/writesOfTheRows.js';
import { partialSummaryOf } from '../src/modules/forge/interruptedRun.js';
import { createdUnreadWords, moreThanTheRunWrote } from '../src/modules/forge/partialReasons.js';
import {
  ForgeRunJournal,
  SUMMARY_IDS_BOUND,
  nodeRunJournal,
} from '../src/modules/forge/ForgeRunJournal.js';
import type {
  ForgeRunJournalHead,
  ForgeRunPartEnd,
  ForgeRunResumeHead,
} from '../src/modules/forge/ForgeRunJournal.js';
import type { FieldsQuery } from '../src/modules/forge/fieldsHoldingNothing.js';
import type { ForgeRunStore } from '../src/modules/forge/ForgeRunStore.js';
import { CallsOut } from '../src/modules/sync/callsOut.js';
import {
  forgeRunStopWords,
  forgeRunWritingWords,
  lockForgeRun,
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
import { runsBesideNamed } from '../src/modules/forge/runsBesideWords.js';
import {
  callsBesideOf,
  inFlightLines,
  keptOutWords,
  uncertainRows,
  type InFlightReconciliation,
} from '../src/modules/forge/ForgeInFlight.js';
import { forgeRunFingerprint, sampleFingerprintOf } from '../src/modules/forge/runFingerprint.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import type { ForgeRehearsal } from '@sandforge/shared';
import {
  auditMutedOf,
  gapLiftedBy,
  stillRunningOf,
  type MutedAutomation,
  type MutedAutomationAlsoLifted,
} from '@sandforge/shared';
import { emailsOfTheClone } from './clone/cloneEmails.js';
import type {
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunCheckpointTaken,
} from '@sandforge/shared';
import {
  RUN_WRITING,
  nothingWrittenWords,
  refusalOfSummary,
  refusedLine,
  refusedRemovalSummary,
  refusedSummary,
  refusedSummaryWords,
  wouldBeRefusedJson,
  wouldBeRefusedLine,
  type RunRefusal,
} from './runRefused.js';
import { rehearsalExecutorDeps } from '../src/modules/forge/rehearsal/RehearsalWriter.js';
import { targetRecordTypesOf } from '../src/modules/forge/rehearsal/ForgeRehearser.js';
import { refusalReadsIn } from '../src/modules/forge/stages/refusalReads.js';
import {
  validationRulesOf,
  writesValuesOfItsOwn,
} from '../src/modules/forge/rehearsal/rehearsalGaps.js';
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
  type VerifiedOrg,
} from '../src/modules/forge/RunVerifier.js';
import { holdOutputWhole } from './wholeOutput.js';
import { commandOf, typedWord } from './invocation.js';
import {
  runOfSummary,
  targetAutomationReader,
  runSummaryOfFile,
  removalPlan,
} from './removal/sweepCli.js';
import {
  type CliArgs,
  type CliSample,
  type CliRoots,
  type TableArg,
  tablesQueryOf,
  cloneInputOf,
  parseArgs,
  parseVerifyArgs,
} from './clone/args.js';
import {
  type AuditedOrg,
  recordCliRun,
  type TypedOrg,
  typeOrg,
  leftByEarlierRemovals,
  productionRefusal,
  writeWhole,
  removeMain,
  typeRunOrg,
  sameRecord,
} from './clone/remove.js';
import {
  resumeAnonymizedWords,
  sourceAnonymizationOf,
  typedOnce,
} from './clone/productionSource.js';
import {
  encryptedLeftOutLines,
  REFUSED_IT,
  lookupLeftEmptySchema,
  writtenWithoutFieldsSchema,
} from './clone/fieldsLeftEmpty.js';
import { fieldsNotWrittenLines } from './clone/fieldsNotWritten.js';
import { mayHaveWritten, wroteSome } from '../src/modules/forge/wroteSome.js';
import { AUTOMATION_NOT_ACCEPTED, firingRefusalsOf } from './clone/firingRefusals.js';
import { directRelationsKept, directRelationsText } from './clone/directRelations.js';
import { gapDetail, sentAgainWords } from './clone/gapDetail.js';
import { historyLeftLines } from './historyLeftWords.js';
import { cutShortAdvice, cutShortMark, limitMet } from './graphCutShort.js';
import { secondPassRulesOf } from './clone/secondPassRules.js';
import { objectNamesRead } from './clone/objectNames.js';
import { heldToBytes, sampleJson, sampleResultJson } from './clone/sampleJson.js';
import { objectsWithoutARecord } from './clone/objectsWithoutARecord.js';
import { sayTargetRowCounts } from './clone/preflight.js';
import { linkWords, rehearsalLinks } from './clone/rehearsalLinks.js';
import { ownerLines } from './clone/ownerLines.js';
import { articleLines } from './clone/publishedArticles.js';
import { keepRemapCsv } from './clone/remapCsv.js';
import { SecondClone } from './clone/earlierClones.js';
import { sentAgainForALockLines } from '../src/modules/forge/stages/lockedSends.js';
import { recordNotThereStop } from '../src/modules/forge/stages/RootsRead.js';
import { rowsInWords, startInstead } from '../src/modules/forge/stages/rootsNotCloned.js';
import { refuseOneOrgBothWays } from './clone/sameAlias.js';
import { movedSincePlanned } from './clone/plannedOrgs.js';
import { namedAsKept, otherSourceRefusal, type CloneSource } from './clone/sourceOfRun.js';
import {
  QuestionInterrupted,
  stagedCloneQuestion,
  withStagingRefusal,
} from './clone/stagingAsk.js';
import { refuseOneOrgTwice } from './oneOrgTwice.js';
import { organizationIdOfJournal, otherOrgCloneRefusal } from './removal/otherOrgWords.js';
import { resumeRemovedRefusal } from './removal/resumeRemoved.js';
import { textNamedBy } from './savedText.js';
import {
  keyNamesOf,
  neutralizedUpsertKeys,
  addKeysOf,
  objectsReadFirst,
  upsertKeyLines,
  upsertKeysOf,
  type UpsertKeysRun,
  wouldBeWrittenLine,
} from './clone/upsertKeys.js';
import {
  filesDryRunRefusals,
  notRolledBackJson,
  typeCloneTarget,
  typeDryRunCloneTarget,
} from './clone/dryRunRefusals.js';
import { cloneDryRunVerdict } from './clone/verdict.js';
import { windowToVerify } from './clone/windowToVerify.js';
import { writtenByThePlatform } from './clone/writtenByThePlatform.js';
import { zeroObjectsFold } from './clone/zeroObjects.js';
import { sayDryRunVerdict } from './dryRunVerdict.js';
import { noteDoneBefore, noteRefusal, PRODUCTION_TARGET } from './jsonFailure.js';
import { cloneErrorLines, sayPartialClone } from './clone/errorLines.js';
import { orphanParentsCopiedLines } from './clone/orphanParentsCopiedLines.js';
import { parentsLeftAloneLines } from './clone/parentsLeftAloneLines.js';
import { saidLine, saidLines, saidThrown } from './saidLine.js';

// The reading of the command line, the removal and what every removal says of
// its sweep are modules of their own, given on from here as they were: the
// commands and the tests that import them from this script keep their imports.
export {
  targetAutomationReader,
  runMuteSchema,
  runUserIdOf,
  type RunSummary,
  runSummaryOfFile,
  journalGoneWords,
  parseRunSummary,
  removalPlan,
  platformCopiesWords,
  tookAlongLines,
  sweepOptionWords,
  sweepListingLines,
  sweepUnsaid,
  automationHeldLines,
  sweepLines,
  otherPartIdsOf,
  cliSweepInput,
  SWEEP_CLASS_FLAGS,
  type SweepClassArgs,
  sweepClassArgsOf,
  sweepClassOptions,
  sweepPartsOptions,
  sweepOrgOf,
  type MachineSpan,
  type OwnRun,
  type OtherRunsInput,
  syncRunSpanOf,
  otherRunsOf,
  commandSweepTies,
  summarySweepTies,
  type RunInParts,
} from './removal/sweepCli.js';
export {
  type CliArgs,
  type CliSample,
  type CliRoots,
  queryRootOf,
  type TableArg,
  tablesQueryOf,
  templateWithoutInputWords,
  missingFlagsWords,
  cloneInputOf,
  type ChoicesFile,
  readChoicesFile,
  sampleArgsOf,
  rootsArgsOf,
  parseArgs,
  type RemoveArgs,
  parseRemoveArgs,
  type VerifyArgs,
  parseVerifyArgs,
} from './clone/args.js';
export {
  cloneSubjectOf,
  type AuditedOrg,
  auditDepsOf,
  type TypedOrg,
  typeOrg,
  productionRefusal,
  sweepUserHint,
  removalPlanLines,
  partsLeftLines,
  quoteCopiesLines,
  removalLines,
  otherPartsSweepLines,
  removalsAfter,
  runInPartsOf,
  partsLeft,
  journalPartsOf,
  otherPartsOf,
  runRemovalsAfter,
  earlierOfTheRun,
  writeWhole,
  removeMain,
  type CloneRemovalPreview,
  clonePreviewJson,
  clonePreviewLines,
  datedFromItsJournal,
  wholeOrgSweepLine,
} from './clone/remove.js';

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
    /** The objects examined, when that is the limit it was cut at. */
    examined?: number;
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
        `(${run.objects} object(s), depth ${depthSaid}${run.truncated ? `, cut ${limitMet(run)}` : ''}): ` +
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
  classifyMet?: ClassifyMet,
): ExecuteOptions {
  const options =
    forgeExecuteOptions(
      graph,
      config,
      {
        recordTypeMappings,
        ...(classifyMet ? { classifyMet } : {}),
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
 * The run's first line names what it clones: its record, the records it
 * names or the query that chooses them, each table under its condition, or
 * the whole org. A query and a condition go without the values they compare
 * with (`filterInWords`): the log of a job keeps the line, and whoever typed
 * it has them.
 */
export function cloneInputLine(
  args: Pick<CliArgs, 'record' | 'tables'> & Partial<Pick<CliArgs, 'depth' | 'roots'>>,
): string {
  if (args.depth === 'all') return 'the whole org';
  if (args.roots?.query) return `query=${filterInWords(args.roots.query.soql)}`;
  if (args.roots?.ids) return `records=${args.roots.ids.join(', ')}`;
  if (!args.tables) return `record=${args.record ?? ''}`;
  return `tables=${args.tables
    .map(({ objectApiName, where }) =>
      where ? `${objectApiName} (${filterInWords(where)})` : objectApiName,
    )
    .join(', ')}`;
}

/**
 * The line a clone says of what it anonymizes, before it reads the source:
 * on, and in the mode `everything` as far as SandForge goes; off, the
 * personal data copied as the source holds it.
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
    (args.anonymizationMode === 'everything'
      ? ', every field SandForge recognizes as personal'
      : '') +
    (why !== undefined ? `, ${why}` : '')
  );
}

/**
 * What `--json` says of a clone's anonymization: whether it anonymizes, in
 * which mode, and, given the graph it runs, the fields it anonymizes per
 * object; and the fields `--map` renamed, which the anonymized values were
 * written under. Without them `--verify --values` compared each field under
 * its source name, a field the run never wrote when the target has one.
 * `personalFieldsCopied` names what it leaves (`personalFieldsCopiedOf`), by
 * its mode or by choice, which `leftAsChosen` says since 1.96.0; and
 * `optOuts` what the person chose, which no mode unticks (`optOutsCopiedOf`);
 * `personObjects` those whose `Name` is replaced as a person's.
 */
export function anonymizationJson(
  args: Pick<CliArgs, 'anonymize' | 'anonymizationMode' | 'fieldMappings'>,
  graph?: Pick<ForgeGraph, 'nodes'>,
  anonymization?: CloneAnonymization,
): {
  anonymize: boolean;
  anonymizationMode: RunAnonymizationMode;
  anonymizedFields?: Record<string, string[]>;
  leftAsChosen?: true;
  optOuts?: CloneAnonymization['optOuts'];
  fieldMappings?: Record<string, Record<string, string>>;
} & ReturnType<typeof personalFieldsCopiedJson> {
  return {
    anonymize: args.anonymize,
    anonymizationMode: args.anonymize ? args.anonymizationMode : 'standard',
    ...(args.anonymize && graph ? { anonymizedFields: anonymizedFieldsOf(graph) } : {}),
    ...personalFieldsCopiedJson(anonymization),
    ...(anonymization ? { leftAsChosen: true } : {}),
    ...(anonymization?.optOuts ? { optOuts: anonymization.optOuts } : {}),
    ...fieldsTakenUp.copiedBeforeJson(anonymization),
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
  classifyMet?: ClassifyMet,
): ExecuteOptions {
  const options =
    forgeExecuteOptions(
      graph,
      config,
      {
        recordTypeMappings,
        ...(classifyMet ? { classifyMet } : {}),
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
  if (reconciled.keptOutOfJobs) said.push(keptOutWords(reconciled.keptOutOfJobs));
  if (untold > 0) {
    said.push(
      `${untold} of them went in a Bulk API job that wrote records the journal cannot tell ` +
        'apart, several rows under one fingerprint: none of those records is linked to a row, ' +
        'and each is kept as written by the run, for --remove to delete.',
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
  for (const { objectApiName, count, runs } of callsBesideOf(reconciled).callsBeside ?? []) {
    said.push(
      `Another run of this machine may have written ${count} ${objectApiName} record(s) of the ` +
        `same values: ${runsBesideNamed(runs)}. If it did, the calls wrote none of those.`,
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

// Where the command keeps the journals of the runs that write, given on to
// the scripts that import it from here.
export { journalDirOf };

// What the removals of a run keep beside its summary or its journal, kept in
// a module of their own for what reads them without this script
// (`orgInventory.ts`), and given on from here as they were.
export { readEarlierRemovals, removalsPath, runKey, type EarlierRemovals, type RunRemovals };

/**
 * The journal file `--resume` names: the file it gives, the journal of the
 * run id it gives, or of the run whose summary it gives. A name alone is a
 * run id when a journal of it is kept, else the file of that name where there
 * is one, which is what is said not to read. Exported so it can be tested.
 */
export function resumedJournalPath(value: string, journals: ForgeRunJournal): string {
  const file = fileNamed(value);
  const run = file === undefined ? undefined : runOfSummary(file);
  if (run) return run.journal;
  if (value.endsWith('.ndjson') || /[\\/]/.test(value)) return resolvePath(value);
  const kept = journals.pathOf(value);
  return file === undefined || existsSync(kept) ? kept : file;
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
    ...chosenMasking.anonymizationAsked(args),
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
 * its run was set up, a run that ended, one a removal took records of,
 * another target, another setup.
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
  line: {
    /** The source, and which org it is: see `namedAsKept`. */
    source?: CloneSource;
    target: string;
    targetOrgId: string;
    graph: ForgeGraph;
    setup: unknown;
    sample?: { asked: boolean; setupWith: (planSha256: string) => unknown };
    /** The config the run goes with, which names what differs from the one taken up. */
    config?: ForgeConfig;
    /** The record the line clones, of a clone of one record. */
    record?: string;
    /** The source, and whether the run anonymizes it and why: see `resumeAnonymizedWords`. */
    anonymized?: { source: string; anonymize: boolean; why?: string };
    /** The template whose lists the run sets aside: see `takesUpItsSetup`. */
    setAside?: CliArgs['fieldsSetAside'];
  },
): Promise<{ code: string; message: string } | undefined> {
  const head = await journals.headAt(journalPath);
  if (!head) {
    const message = await noRunToTakeUpWords(journals, journalPath);
    return { code: 'RESUME_UNAVAILABLE', message };
  }
  if (!head.resume) {
    return { code: 'RESUME_UNAVAILABLE', message: noSetupWords(journalPath, head.setupUnread) };
  }
  const end = await journals.lastEndAt(journalPath);
  if (end?.status === 'success') {
    return {
      code: 'RESUME_UNAVAILABLE',
      message: `--resume ${journalPath}: the run ended, and there is nothing of it to take up.`,
    };
  }
  const removed = await resumeRemovedRefusal(journals, journalPath);
  if (removed) return removed;
  const otherSource = otherSourceRefusal(head.resume, line.source, journalPath);
  if (otherSource) return otherSource;
  const run = namedAsKept(line, head.resume, line.source);
  const wroteTo = organizationIdOfJournal(head);
  if (wroteTo.slice(0, 15) !== run.targetOrgId.slice(0, 15)) {
    return {
      code: 'RESUME_TARGET_CHANGED',
      message:
        `${run.target} is not the org the run to take up wrote to (${wroteTo}): it is ` +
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
  if (!fieldsTakenUp.takesUpItsSetup(head.resume, run.graph, setup, run.setAside)) {
    return {
      code: 'RESUME_CHANGED',
      message:
        `The clone is set up otherwise than the run to take up: ${resumeChangedWords({ ...head.resume, setupUnread: head.setupUnread }, { ...run, setup })}.` +
        `${run.anonymized ? resumeAnonymizedWords(head.resume.startedWith?.config, run.anonymized) : ''} ` +
        'Give the same record or tables, orgs, depth, choices and flags it ran with; or delete ' +
        `what it wrote with --remove ${typedWord(journalPath)}, and run the clone again as it is now. ` +
        'Nothing was written.',
    };
  }
  return undefined;
}

/**
 * What differs between the run a journal began and the one the line sets
 * up, as far as the journal keeps it: the record, what the config it began
 * with holds — the source, depth, filters, exclusions, mappings, decisions,
 * sample — and the objects its graph took. The rest is named by the digest the
 * journal keeps of each option, or, of one begun before 1.96.0, among the
 * flags its journal does not keep. "set up otherwise" named nothing, and the user compared
 * every flag by hand. Exported so it can be tested.
 */
export function resumeChangedWords(
  head: Pick<ForgeRunResumeHead, 'recordId' | 'startedWith' | 'options'> &
    Pick<ForgeRunJournalHead, 'setupUnread'>,
  run: { graph: ForgeGraph; config?: ForgeConfig; record?: string; setup?: unknown },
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
  const flags = head.options
    ? optionsOtherwise(head.options, Object(run.setup)).filter(
        (option) => option !== '--record' || said.length === 0,
      )
    : configOtherwise(before?.config, run.config);
  if (flags.length > 0) said.push(optionsDiffer(flags));
  if (before && run.config) {
    const taken = (graph: Pick<ForgeGraph, 'nodes'>): Set<string> =>
      new Set(
        graph.nodes
          .filter((node) => node.included || leftOutAsEmptyTable(node))
          .map((node) => node.objectApiName),
      );
    const thenTaken = taken(before.graph);
    const known = new Set(before.graph.nodes.map((node) => node.objectApiName));
    const nowTaken = [...taken(run.graph)].filter((name) => known.has(name));
    const onlyThen = [...thenTaken].filter((name) => !nowTaken.includes(name));
    const onlyNow = nowTaken.filter((name) => !thenTaken.has(name));
    if (onlyThen.length > 0) said.push(`it took ${namedSome(onlyThen)}, which this one leaves`);
    if (onlyNow.length > 0) said.push(`this one takes ${namedSome(onlyNow)}, which it left`);
    said.push(...fieldsTakenUp.anonymizedOtherwiseWords(head, run));
  }
  return said.length > 0 ? said.join('; ') : fieldsTakenUp.differsUnnamedWords(head);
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
      // What says it personal besides: a key, the part of an address.
      ...personalFactsOf(f),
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
  const platform = writtenByThePlatform(summary.writtenByThePlatform, !dryRun);
  const byThePlatform = platform.rows;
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
    ...platform.parts,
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
      ? [wouldBeWrittenLine(summary.wouldInsertCount, summary.wouldUpsertCount)]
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
    ...keysAsReadSummaryLines(summary.keysAsRead, dryRun),
    ...shortTextsSummaryLines(summary.shortTexts, dryRun),
    ...heldInKeysLines(summary.heldInKeys, dryRun, '--exclude Object.Field'),
    ...namesInTextsLines(summary.namesInTexts, dryRun, '--verify --values'),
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
  lines.push(...orphanParentsCopiedLines(summary, dryRun));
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
  const masked = encryptedLeftOutLines(summary.encryptedFieldsLeftOut);
  if (masked.length > 0) lines.push('', ...masked);
  lines.push(...fieldsNotWrittenLines(summary.fieldsNotWritten, dryRun));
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
      for (const { field, refusedBy = 'validation-rule', reason, rows, replacedWith } of fields) {
        const now =
          replacedWith === undefined
            ? ''
            : ` — written with "${replacedWith}", the first value of its list`;
        lines.push(
          `  ${objectApiName}.${field}  ${rows} record(s) — ${REFUSED_IT[refusedBy]}${now} — ${reason}`,
        );
      }
    }
  }
  lines.push(...sentAgainForALockLines(summary.sentAgainForALock));
  lines.push(...directRelationsText(summary), ...articleLines(summary.articles, dryRun));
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
  lines.push(...cloneErrorLines(summary.errors));
  return lines;
}

/**
 * What a clone from records was asked, as its summary says it: the object
 * of its roots, whether a query chose them — and which, the values it
 * compares with left out (`filterInWords`) — or the line named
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
    ...(roots.query ? { query: filterInWords(roots.query.soql) } : { ids: [...(roots.ids ?? [])] }),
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
      `roots ${roots.from === 'records' ? `not in ${at.source}` : `gone from ${at.source} since they were chosen`}: ` +
        `${roots.gone.length} (${someIds(roots.gone)}), none written`,
    );
  }
  const leftOut = roots.outsideFilter ?? [];
  if (leftOut.length > 0) {
    lines.push(
      `roots outside the filter on ${object}: ${leftOut.length} (${someIds(leftOut)}), none ` +
        'written, nor what is under them',
    );
  }
  for (const why of ['copy', 'series', 'platform'] as const) {
    const ids = (roots.notCloned ?? []).flatMap((root) => (root.why === why ? [root.id] : []));
    if (ids.length === 0) continue;
    lines.push(
      `roots no run writes: ${ids.length} (${someIds(ids)}), ${rowsInWords(why, ids.length)}, not ` +
        `cloned. Start from ${startInstead(why, ids.length)}`,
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
  const earlier = roots.writtenEarlier
    ? `, ${roots.writtenEarlier} of them by an earlier part of the run`
    : '';
  lines.push(
    `${at.dryRun ? 'roots that would be written' : 'roots written'}: ${roots.written} of ` +
      `${roots.read}${earlier}${withTheirAccount}${linked}`,
  );
  const refused = roots.failed.filter((root) => !root.unanswered);
  if (refused.length > 0) {
    lines.push(`roots refused: ${refused.length}`);
    for (const { id, reason } of refused.slice(0, ROOTS_NAMED)) lines.push(`  ${id}: ${reason}`);
    if (refused.length > ROOTS_NAMED) lines.push(`  and ${refused.length - ROOTS_NAMED} more`);
  }
  const notReached = roots.failed.filter((root) => root.unanswered).map((root) => root.id);
  if (notReached.length > 0) {
    lines.push(
      `roots not written, and not refused: ${notReached.length} (${someIds(notReached)}): the run ` +
        'stopped, or set them aside, before',
    );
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
    | 'fieldsSetAside'
    | keyof chosenMasking.AnonymizationArgs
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
    lines.push(`  filter ${object}: ${filterInWords(where)}`);
  }
  const owners = Object.keys(args.ownerMappings).length;
  if (owners > 0) lines.push(`  owners mapped: ${owners}`);
  for (const [object, renames] of Object.entries(args.fieldMappings)) {
    for (const [from, to] of Object.entries(renames)) {
      lines.push(`  renamed: ${object}.${from} → ${to}`);
    }
  }
  lines.push(...chosenMasking.anonymizationChoicesLines(args));
  if (args.fieldsSetAside) lines.push(fieldsSetAsideLine(args.fieldsSetAside));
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
      (d) =>
        `  ${d.object}.${d.field}  set_default` +
        (startedByTheServer() ? ', default given' : ` "${String(d.value)}"`),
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
export function jsonResult(
  summary: ExecutionSummary & { notReached?: string[] },
  readCeiling?: number,
) {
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
    // Of them, those --upsert would match by an external id: inserted, or
    // written over where the target holds the value.
    ...(summary.wouldUpsertCount ? { wouldUpsertCount: summary.wouldUpsertCount } : {}),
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
      // What tells the rows of a report apart, as the audit trail does: reference data unmatched by
      // name, neither written nor failed, and an object skipped whole, its count none for want of a
      // read. Left out, a CI job read either as the rows the run held back.
      ...(e.referenceData === true ? { referenceData: true } : {}),
      ...(e.skipped === true ? { skipped: true } : {}),
      // Written, and counted so: left drafts, short of their source's status.
      ...(e.leftDraft === true ? { leftDraft: true } : {}),
      ...(e.perhapsDraft !== undefined ? { perhapsDraft: e.perhapsDraft } : {}),
      // The lookups the run still owes, by the records that lack them.
      ...(e.lookupsOwed ? { lookupsOwed: e.lookupsOwed } : {}),
      // Lost by an earlier part of a run taken up, and counted by this one in nothing.
      ...(e.refusedEarlier ? { refusedEarlier: e.refusedEarlier } : {}),
      ...(e.lookupsSetSince ? { lookupsSetSince: e.lookupsSetSince } : {}),
      ...(e.valuesSetSince ? { valuesSetSince: e.valuesSetSince } : {}),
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
    // What a Bulk API job of it wrote that no row was matched to, by target id.
    ...(summary.unattributed ? { unattributed: summary.unattributed } : {}),
    ...(summary.withTheirRecordSourceIds
      ? { withTheirRecordSourceIds: summary.withTheirRecordSourceIds }
      : {}),
    ...(summary.writtenBetween ? { writtenBetween: summary.writtenBetween } : {}),
    ...(summary.changedAsItWrote ? { changedAsItWrote: summary.changedAsItWrote } : {}),
    // Per object, the rows the run read to clone: the size of the clone,
    // where discovery counted each whole table.
    readByObject: summary.readByObject,
    ...(summary.notSentByObject ? { notSentByObject: summary.notSentByObject } : {}),
    ...(summary.notReached ? { notReached: summary.notReached } : {}),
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
    // Those it did copy, by object: counted in successCount, or wouldInsertCount.
    ...(summary.orphanParentsCopied ? { orphanParentsCopied: summary.orphanParentsCopied } : {}),
    // The parents brought along, those or read by id for the records that
    // need them, that stand alone: those records were refused after them.
    ...(summary.parentsLeftAlone ? { parentsLeftAlone: summary.parentsLeftAlone } : {}),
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
    // Per object and field, those the target took none of, and why.
    ...(summary.fieldsNotWritten ? { fieldsNotWritten: summary.fieldsNotWritten } : {}),
    // Per object and field, the picklist values replaced or left out, with
    // why; only when there were any.
    ...(summary.picklistValuesChanged
      ? { picklistValuesChanged: summary.picklistValuesChanged }
      : {}),
    // Per object, the rows written in another currency than they were read
    // in, and their amounts converted or not; only when there were any.
    ...(summary.currenciesReplaced ? { currenciesReplaced: summary.currenciesReplaced } : {}),
    // The order products without the list price read: said on their object's line too.
    ...(summary.listPricesLeftOut ? { listPricesLeftOut: summary.listPricesLeftOut } : {}),
    ...(summary.pricesAtStandard ? { pricesAtStandard: summary.pricesAtStandard } : {}),
    // Per object, the records created without a record type, why, the type
    // the target's describe says it gives them, and, of a real run, what the
    // first of them were read back holding; only when there were any.
    ...(summary.recordTypesGiven ? { recordTypesGiven: summary.recordTypesGiven } : {}),
    // Per object, the rows written again without the fields a validation rule
    // or a restricted picklist refused, each field with what refused it
    // (`refusedBy`) and the refusal; only when there were any.
    ...(summary.writtenWithoutFields ? { writtenWithoutFields: summary.writtenWithoutFields } : {}),
    // Per object, the rows sent again for a record lock, and what became of them.
    ...(summary.sentAgainForALock ? { sentAgainForALock: summary.sentAgainForALock } : {}),
    ...directRelationsKept(summary),
    // Per article object, the Knowledge articles published, or that would be, and those left drafts.
    ...(summary.articles ? { articles: summary.articles } : {}),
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
    // In the mode everything, per object the short texts it read: what --values reads too.
    ...(summary.shortTexts ? { shortTexts: summary.shortTexts } : {}),
    ...(summary.heldInKeys ? { heldInKeys: summary.heldInKeys } : {}),
    // And the names of its other records it read every text for, as counts.
    ...(summary.namesInTexts ? { namesInTexts: summary.namesInTexts } : {}),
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
    ...(summary.roots ? { roots: filtersInJson(summary.roots) } : {}),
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
  // So is a wait for a target no call reaches, which a run says it makes.
  if (event.status === 'running' && /^\[(?:dry-run|waiting)\] /.test(event.message)) {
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
    cutShortMark(graph)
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
    process.stderr.write(
      `The whole org could not be discovered: ${saidThrown(extractErrorMessage(err))}\n`,
    );
    process.exit(1);
  }
}

/** An allowance of an org, as the gate of a clone of the whole org says it: see {@link wholeOrgGateLines}. */
function allowanceLine(what: string, allowance: WholeOrgAllowance, org: string, more = ''): string {
  const { estimate, remaining, max } = allowance;
  if (remaining === undefined || max === undefined) {
    return (
      `  ${what} of ${org}: about ${estimate}${more}; what it has left today could not be read` +
      (allowance.unread ? ` (${allowance.unread})` : '')
    );
  }
  return (
    `  ${what} of ${org}: about ${estimate}${more}, of the ${remaining} it has left of its ${max} a day` +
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
  anonymization?: CloneAnonymization,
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
    allowanceLine('API requests', question.targetApi, target, moreIfRefused(target)),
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
      : `  personal data: ${personalDataWords(personal, anonymization)}`,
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
  anonymization?: CloneAnonymization,
): string {
  const { source, bulk } = question;
  const objects = plan.objects.filter(({ rows }) => rows > 0).length;
  const managed = question.managedPackages ?? [];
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
    personalDataWords(
      question.personalAsIs ?? [],
      anonymizationOfPlan(anonymization, plan.objects),
    ),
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
  const thatFits = rootsQueryWithLimit(objectApiName, query, fits);
  const values = valuesToType(thatFits);
  return (
    `${taken}: ${ownOptionWords('--query')} "${filterInWords(thatFits)}"${values && `${values},`} ` +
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
  if (check.takenUp) return storageRefusal(check, target);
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
  // Of an object met as the records were read: accepted by name, as one of the graph.
  CLASSIFICATION_UNREAD,
]);

/**
 * The exit code of a run refused before its first write: 2 for a plan the
 * line gave or its journal names that cannot be written — gone, or another
 * than this run's (`SAMPLE_PLAN_GONE`, `SAMPLE_PLAN_MISMATCH`,
 * `ROOTS_PLAN_GONE`, `ROOTS_PLAN_MISMATCH`) —, for a query that cannot
 * choose the records a clone takes (`ROOTS_QUERY_REFUSED`), and for a draw
 * whose window, filters of the roots or strata the source cannot take
 * (`SAMPLE_DRAW_INVALID`), a line to give otherwise, and for an object met
 * whose classification the source did not give (`CLASSIFICATION_UNREAD`); 1 for one the orgs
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
 * waves and cycles, and whether discovery stopped at a limit before it had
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
    // The limit met, when it is not the cap: `--max-nodes` raises it too.
    ...(graph.examined !== undefined ? { examined: graph.examined } : {}),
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
  classifyMet?: ClassifyMet,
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
    anonymization: anonymizingTheMet(
      graph,
      (of) =>
        runAnonymization(
          args.anonymize,
          of,
          args.anonymizationRules,
          personalFieldsOf,
          args.anonymizationMode,
        ),
      classifyMet,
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
  /** The source's own id, which the plan a dry run keeps says, and the one a run takes is held to. */
  sourceOrganizationId?: string;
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
    ...(handed.sourceOrganizationId !== undefined
      ? { sourceOrganizationId: handed.sourceOrganizationId }
      : {}),
    ...(handed.chosen && roots.query ? { chosen: handed.chosen } : {}),
  };
}

/**
 * The records a clone from a query chooses, read before anything else of the
 * run, by the statement its executor reads them by (`rootsStatement`): the
 * query's WHERE and the filter `--filter` gives its object, in the query's
 * order or by Id, to its LIMIT or to one past the most the run takes. One
 * request of the source, two past a page, of the target its Organization record alone: a query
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
      rootsStatement(
        objectApiName,
        rootsQuery,
        entryOf(args.objectSoqlFilters, objectApiName),
        cap,
      ),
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
 * discovery's choice. In the mode `everything`, a field found personal since
 * the template was saved is anonymized (`forgeTemplateSelection`). Exported so
 * it can be tested.
 */
export function withTemplateFields(
  graph: ForgeGraph,
  fields: CliArgs['anonymizeFields'],
  mode?: CliArgs['anonymizationMode'],
): ForgeGraph {
  if (!fields) return graph;
  const chosen = new Map(fields.map((entry) => [entry.objectApiName, entry]));
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const choice = chosen.get(node.objectApiName);
      if (!choice) return node;
      return { ...node, anonymizeFields: forgeTemplateSelection(node.piiFields, choice, mode) };
    }),
  };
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

/** Why a row got no verdict, as a rehearsal's lines say it. */
const NOT_JUDGED_WORDS: Readonly<Record<ForgeRehearsal['notJudgedWhy'][number]['reason'], string>> =
  {
    parent_refused: 'a record it names, or goes with, was refused',
    beyond_a_call: 'the records it needs are more, or deeper, than one call holds',
    call_budget: 'the calls ran out before its turn',
    platform_record: 'a record it names is one the platform writes, whose id no call knows',
    record_linked:
      'the record it goes with is linked to one that exists: a run links it to the row it finds ' +
      'there, or sends it',
  };

/** The same of rows of an object: a run holds back a contact's relation where the target holds it with no account. */
const notJudgedWords = ({
  objectApiName,
  reason,
}: ForgeRehearsal['notJudgedWhy'][number]): string =>
  NOT_JUDGED_WORDS[reason] +
  (reason === 'record_linked' && objectApiName === ACCOUNT_CONTACT_RELATION
    ? '; of a contact the target holds without an account it writes none, counts it as failed ' +
      'and says why: give that contact an account first'
    : '');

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
  const links = rehearsalLinks(rehearsal);
  const lines = [
    `rehearsed in ${target}: ${rehearsal.judged} judged, ${rehearsal.passed} would save, ` +
      `${links.words}${links.refused} refused, ` +
      `${rehearsal.notJudged} not judged${updates} ` +
      `(${rehearsal.calls} call(s), every write rolled back)`,
  ];
  const { parts } = writtenByThePlatform(rehearsal.writtenByThePlatform, false);
  if (parts.length > 0) lines.push(`  linked, not sent: ${parts.join('; ')}`);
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
        sentAgainWords(gap) +
        linkWords(gap),
    );
  }
  for (const why of rehearsal.notJudgedWhy) {
    lines.push(`  not judged  ${why.objectApiName}: ${why.rows} row(s), ${notJudgedWords(why)}`);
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
 * The rows a run wrote again without the fields the target refused, as its
 * summary names them: read apart from what a removal reads, and nothing from
 * a summary that names none or names them otherwise.
 */
const writtenWithoutSchema = z.object({
  result: z.object({ writtenWithoutFields: writtenWithoutFieldsSchema }),
});

/**
 * The lookups a run left empty on a lookup filter's refusal, by record, as
 * its summary names them: read apart from what a removal reads, and nothing
 * from a summary that names none or names them otherwise.
 */
const leftEmptySchema = z.object({
  result: z.object({ lookupsLeftEmptyByFilter: z.array(lookupLeftEmptySchema) }),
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
    if ((o.moreInTheWindow ?? 0) > 0) lines.push(`      ${moreThanTheRunWrote(o, target)}`);
    if (o.createdUnread !== undefined) lines.push(`      ${createdUnreadWords(o.createdUnread)}`);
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
  if (verification.createdUnread !== undefined) {
    lines.push(`records: ${createdUnreadWords(verification.createdUnread)}`);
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
  const say = (line: string): void => (args.json ? console.error : console.log)(saidLine(line));

  const text = textNamedBy('--verify', args.summaryPath);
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
      `--verify ${args.summaryPath} ${saidLine(refusedSummaryWords(refused, 'verify'))}\n`,
    );
    process.exit(2);
  }
  const read = await runSummaryOfFile(args.summaryPath, text, args.target);
  if ('refusal' in read) {
    process.stderr.write(`--verify ${args.summaryPath} ${saidLine(read.refusal)}\n`);
    process.exit(2);
  }
  // What the run anonymized, for --values, read before any org is contacted.
  const anonymized = args.values ? valuesOfSummary(raw, args.summaryPath) : undefined;
  if (anonymized && 'refusal' in anonymized) {
    process.stderr.write(`--values: ${args.summaryPath} ${saidLine(anonymized.refusal)}\n`);
    process.exit(2);
  }
  const { summary } = read;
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
  // What earlier removals of the run took, and left on its records, kept
  // beside the summary and beside the run's journal: no change since the run.
  const { records, removalStamps, unread } = await leftByEarlierRemovals(
    summary,
    args.summaryPath,
    created,
  );
  for (const line of unread) say(line);
  if (records.length === 0) {
    say(
      'An earlier --remove of the run deleted every record it created: there is nothing of it to verify.',
    );
    return;
  }
  const written = writtenWithoutSchema.safeParse(raw);
  const leftEmpty = leftEmptySchema.safeParse(raw);

  /** End refused, under its code: a sentence with no code left stdout empty with --json. */
  const refuse = (refused: RunRefusal | undefined): void => {
    if (refused === undefined) return;
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      const { summaryPath: summary, target } = args;
      const [tool, action, elapsedMs] = ['sandforge-clone', 'verify', elapsedSince(t0)] as const;
      const of = { tool, action, summary, target, elapsedMs };
      process.stdout.write(refusedRemovalSummary(of, refused));
    }
    process.exit(1);
  };
  const requests = new CloneVerifyRequests(args.maxRequests);
  refuse(requests.tooLow());
  say(`sandforge clone --verify  ${args.summaryPath}  in ${args.target}`);
  const session = await loadOrg(args.target);
  const conn = requests.counted('target', makeConn(session));
  const org = await typeRunOrg(conn, args.target, 'read');
  if (summary.targetOrgId !== undefined && !sameRecord(summary.targetOrgId, org.id)) {
    refuse(await otherOrgCloneRefusal(args.target, summary, 'verify'));
  }
  // Of a clone from records, its roots by their source ids, as its journal
  // names them: how many of those it wrote or linked to the target holds.
  const roots =
    summary.roots !== undefined && summary.journal !== undefined && existsSync(summary.journal)
      ? (await nodeRunJournal(journalDirOf()).readAt(summary.journal, 'all'))?.roots
      : undefined;
  const sourceAlias = args.source ?? summary.source;
  let source: VerifiedOrg | { unavailable: string };
  try {
    const sourceConn = requests.counted('source', makeConn(await loadOrg(sourceAlias)));
    source = verifiedOrg(sourceConn, 'sandforge clone --verify source');
  } catch (err: unknown) {
    source = {
      unavailable: `the org the run read from, ${sourceAlias}, could not be reached: ${extractErrorMessage(err)}`,
    };
  }
  refuse(requests.tooLow(records));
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
      ...(await windowToVerify(conn, summary)),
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
    for (const line of verificationLines(verification, args.target)) console.log(saidLine(line));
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
        requests,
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
          ...(args.values ? { requests: requests.sent() } : {}),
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

/** An object a clone starts from, and how its command line named it. */
export interface CloneRoot {
  objectApiName: string;
  /** `--object Report`, or `--record <id>`. */
  named: string;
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
  if (argv.slice(2).includes('--as-apex')) return asApexMain(argv);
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
      'The plans of samples drawn a day ago or more could not all be deleted from ' +
        `${joinPath(storagePath, 'forge-samples')} (${saidLine(extractErrorMessage(err))}).\n`,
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
  const dryRun = `${commandOf('clone')} … --dry-run --roots-plan ${typedWord(file)}`;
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
  refuseOneOrgBothWays(args);
  /** A clone of the whole org (`--depth all`): no record, no table, every object the target can take. */
  const wholeOrg = args.depth === 'all';
  // In --json mode stdout carries the summary alone, for a parser to read: a
  // CI job that saved it to a file read the progress lines in front of the
  // JSON, and failed on them. What the run says on the way goes to stderr.
  const say = (line: string): void => (args.json ? console.error : console.log)(saidLine(line));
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

  const [sourceOrg, targetOrg] = await loadOrgPair(args.source, args.target);
  refuseOneOrgTwice(sourceOrg, targetOrg, 'a clone copies the records of one org into another');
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
  // A dry run types it as the real run does, and names the refusal of a production org.
  const asked = { ...args, elapsedMs: () => elapsedSince(t0) };
  const dryTarget =
    args.dryRun && !args.listObjects
      ? await typeDryRunCloneTarget(conns.get(args.target)!, args.target, say, asked)
      : undefined;
  /** The target as its Organization record says it is, once typed. */
  let typedTarget: TypedOrg | undefined = dryTarget?.org;
  /** The source typed once, for the run's audit and for whether it anonymizes. */
  const typeSource = typedOnce(() => typeOrg(conns.get(args.source)!));
  /** Why a run that writes to `target` is refused, its line planned between two other orgs. */
  const movedFor = async (target: TypedOrg): Promise<RunRefusal | undefined> =>
    args.plannedOrgs &&
    movedSincePlanned(args.plannedOrgs, {
      source: { alias: args.source, id: (await typeSource()).id },
      target: { alias: args.target, id: target.id },
    });
  const movedOfDryRun = dryTarget && (await movedFor(dryTarget.org));
  if (movedOfDryRun) say(`  ${wouldBeRefusedLine(movedOfDryRun)}`);
  if (!args.dryRun && !args.listObjects) {
    const target = await typeCloneTarget(conns.get(args.target)!, args.target, asked);
    typedTarget = target;
    targetOrgId = target.id;
    audited.set(target.id, { alias: args.target, username: targetOrg.username });
    if (!args.rehearse) {
      sourceOrgId = (await typeSource().catch(() => undefined))?.id;
      if (sourceOrgId)
        audited.set(sourceOrgId, { alias: args.source, username: sourceOrg.username });
    }
    const refusal = productionRefusal(args.target, target, 'clone');
    if (refusal) {
      recordClone({ outcome: 'stopped', code: 'PRODUCTION_TARGET', context: runAudit().context() });
      // Under --json, the answer of its exit says PRODUCTION_TARGET, as Seed's and Sync's.
      noteRefusal(PRODUCTION_TARGET, refusal);
      process.stderr.write(`${saidLine(refusal)}\n`);
      process.exit(1);
    }
    const moved = await movedFor(target);
    if (moved) {
      recordClone({ outcome: 'stopped', code: moved.code, context: runAudit().context() });
      process.stderr.write(`${refusedLine(moved)}\n`);
      process.exit(1);
    }
  }
  /** The source's own id, of a clone of the whole org: what a sample's plan is drawn of. */
  let sourceSalesforceId: string | undefined;
  // The records a query chooses, read before the rest of the run: a query
  // that chooses none or more than the run takes is refused here, one
  // statement of the source sent, of the target its Organization record alone.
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
  // A production source's personal data is copied anonymized unless told
  // otherwise, whatever the clone takes of it: the source typed from its
  // Organization record, as the target is, once the records a query chooses
  // are read. Every clone says what it anonymizes, and why.
  const anonymizes = await sourceAnonymizationOf(args, wholeOrg, typeSource);
  if (anonymizes.rule.filesRefusal) {
    process.stderr.write(`${saidLine(anonymizes.rule.filesRefusal)}\n`);
    process.exit(2);
  }
  args = { ...args, anonymize: anonymizes.rule.anonymize };
  if (wholeOrg) sourceSalesforceId = anonymizes.typed?.id;
  say(anonymizeLine(args, anonymizes.rule.why));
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
  const found = wholeOrg
    ? await discoverTheWholeOrg(discovery, config, say)
    : await discovery.discover(
        config,
        args.maxNodes === undefined ? undefined : { maxNodes: args.maxNodes },
      );
  // A run taken up goes on with the objects it began with, whatever moved in its source since.
  const kept = nodeRunJournal(journalDirOf(), { readOnly: true });
  const journalNamed = args.resume && resumedJournalPath(args.resume, kept);
  const takenUp = await graphOfTheRunTakenUp(found, kept, journalNamed, args);
  const discovered = takenUp.graph;
  // From here on the line's objects go by the graph's names, whatever the case typed.
  const names = await objectNamesRead(
    args,
    [...discovered.nodes, ...(takenUp.begun?.leftOut ?? [])].map((o) => o.objectApiName),
    () => discoveryDeps.describeGlobal(args.source),
  );
  const asTyped = names.args;
  const named = fieldsTakenUp.asDiscoveredThen(takenUp.begun) ?? discovered;
  args = chosenMasking.withListsOfNoneSetAside(asTyped, named);
  if (args !== asTyped && args.fieldsSetAside) say(fieldsSetAsideLine(args.fieldsSetAside));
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
      `${saidLines(
        tablesNotReachedWords(notReached, {
          root: root ?? args.tables?.[0]?.objectApiName ?? '',
          objects: discovered.nodes.length,
          depth: args.depth,
          customDepth: args.customDepth,
          truncated: discovered.truncated === true,
          ...(discovered.examined !== undefined ? { examined: discovered.examined } : {}),
          // An environment names its tables, depth and maxNodes in its file.
          env: relayedByAnEnvironment(),
        }),
      )}\n`,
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
        args.anonymizationMode,
      );
  // The fields the source org classifies as personal in Setup, taken as the
  // detector's are, as Review does: read for the objects the run writes.
  const classification = args.anonymize
    ? await discovery.readClassification(
        config.sourceOrgId,
        shaped.nodes.filter((node) => node.included).map((node) => node.objectApiName),
        args.anonymizationMode,
      )
    : undefined;
  const graph = fieldsTakenUp.withFieldsBegun(
    chosenMasking.classifiedAsAsked(shaped, classification, args),
    takenUp.begun,
  );
  if (classification) {
    for (const line of forgeClassificationLines(classification, args.fieldExclusions)) say(line);
  }
  const fieldsAnonymized = anonymizedFieldsOf(graph);
  if (args.anonymize) say(anonymizedFieldsLine(fieldsAnonymized));
  for (const line of fieldsNotListedLines(args.fieldsSetAside, fieldsAnonymized)) say(line);
  // What it copies as it is though it may be personal: its lines, its JSON and its question say it.
  const sourceFieldsOf = async (object: string) =>
    adaptDescribe(await describe(args.source, object)).fields;
  const anonymization = args.anonymize
    ? await cloneAnonymizationOf(graph, sourceFieldsOf, args)
    : undefined;
  for (const line of anonymization ? cloneAnonymizationLines(graph, anonymization, args) : []) {
    say(line);
  }
  // Under --upsert, a personal External ID goes as read on the rows it keys alone.
  if (args.upsert && args.anonymize) {
    const fieldsOf = async (object: string) => (await describe(args.source, object)).fields;
    const keys = await personalUpsertKeysOf(graph, fieldsOf, args.fieldMappings);
    for (const line of upsertKeysAsReadLines(keys, args.target)) say(line);
  }
  const runShape = {
    fromRecords: !wholeOrg && args.tables === undefined,
    wholeOrg,
    files: args.files !== undefined,
    objects: graph.nodes.flatMap((n) => (n.included ? [n.objectApiName] : [])),
  };
  if (args.anonymize && args.anonymizationMode === 'everything')
    say(
      shortTextsLine(
        readsNamesOfWholeTables(runShape, runConfig),
        keepsOwnersByName(runShape, args.owners),
      ),
    );
  // A clone read page by page writes the accounts before the contacts of their relations.
  const plan = new ForgePlanGenerator().generate(graph, ordersOfTheRun(graph, runShape));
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
    for (const row of rows) say(row);
    if (graph.truncated) say(`\n${cutShortAdvice(graph)}`);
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
  // Every name of the line that is none of the source's, an object's first;
  // before them, the record it clones, which a dry run is refused for too.
  // Beside them, the objects whose personal fields it cannot tell from the others.
  const classificationRefused = cloneClassificationRefusal(classification, args);
  // A run taken up began with its line's names: one deleted from its source since
  // leaves nothing to leave out, and a name it did not begin with makes another setup.
  const namesRefused = [
    ...(takenUp.begun ? [] : [names.refused, exclusionsRefused]),
    classificationRefused,
  ].filter((r) => r !== undefined);
  const notThere =
    args.record !== undefined && args.roots === undefined && args.resume === undefined
      ? recordNotThereStop(discovered.nodes[0], args.objectSoqlFilters)
      : undefined;
  // All at once: told of one, then of the other, a CI job runs twice.
  const refusedHere: RunRefusal[] = lostSessionFirst(
    notThere
      ? [{ code: notThere.code, message: notThere.message }]
      : args.dryRun
        ? []
        : namesRefused.map(({ code, message }) => ({
            code,
            message: `${message} Nothing was read or written.`,
          })),
  );
  if (refusedHere.length > 0) {
    const [refused, ...alsoRefused] = refusedHere;
    recordClone({ outcome: 'stopped', code: refused.code, context: runAudit().context() });
    for (const refusal of refusedHere) process.stderr.write(`${refusedLine(refusal)}\n`);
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
          alsoRefused,
        ),
      );
    }
    process.exit(notThere ? 1 : 2);
  }
  // Its summary names them again, with the rest of what the run found.
  for (const refusal of namesRefused) say(`  ${wouldBeRefusedLine(refusal)}`);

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
  // Said once, never a refusal: without View All Data, the source gives what its user sees.
  const readAs = await readAsNoted(conns.get(args.source)!, args.source, say);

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
  /** What became of the source since the run taken up began, or its plan was drawn. */
  let sourceSince = takenUp.since;
  /** What a plan of this setup is kept under (`planFingerprintsOf`), its own first. */
  let drawFingerprints: readonly [string, string] = ['', ''];
  /** The plan of a dry run the line replays (`--fit-plan`), opened and held to its setup. */
  let replayed: SamplePlan | undefined;
  if (args.sample) {
    const sampleTarget = typedTarget?.id ?? (await typeOrg(conns.get(args.target)!)).id;
    const sampleSetup = { ...(sourceSalesforceId ? { sourceOrgId: sourceSalesforceId } : {}) };
    const setupOf = (source: string): Record<string, unknown> =>
      cliRunSetup({ ...args, source }, sampleTarget, sampleSetup);
    drawFingerprints = planFingerprintsOf(graph, setupOf(args.source));
    const planDir = args.sample.options.plan;
    if (planDir !== undefined) {
      const run = { source: args.source, sourceOrganizationId: sourceSalesforceId, graph, setupOf };
      const given = await planReplayed(planDir, run);
      if ('refused' in given) return refuseBeforeRead(given.refused);
      replayed = given.plan;
      sourceSince = given.since;
      for (const line of sinceLines(sourceSince, args.source, 'the plan was drawn')) say(line);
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
      source: { alias: args.source, organizationId: sourceOrgId },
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
      anonymized: { source: args.source, ...anonymizes.rule },
      setAside: args.fieldsSetAside,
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
    for (const line of sinceLines(takenUp.since, args.source)) say(line);
    // The insert calls the run had under way when it stopped, their answer
    // never kept: looked for in the target before anything is read or
    // written, and what it holds of them kept as the run's. Taken up from the
    // journal alone, a run killed during a call wrote that call's rows twice.
    const lost = {
      journals,
      journal: journalPath,
      conn: conns.get(args.target)!,
      organizationId: resumedOrg,
      heard: runOfSummary(args.resume)?.heard,
    };
    const reconciled = await callsLookedFor(lost, args, {
      say,
      onStop: () =>
        recordClone({
          outcome: 'stopped',
          code: ABORTED_BEFORE_START,
          context: runAudit().context(),
        }),
    }).catch((err: unknown) => {
      if (!(err instanceof JournalUnwrittenError)) throw err;
      return refuseBeforeRead(journalNotBegun(args.resume!, err));
    });
    for (const line of inFlightLines(reconciled, args.target)) say(line);
    const heldFor = resumeHeld(reconciled, args, {
      words: uncertainRefusal,
      retryAt: uncertainRetryAt,
    });
    if (heldFor) refuseBeforeRead(heldFor);
    const query: FieldsQuery = async (soql) => conns.get(args.source)!.query(soql);
    const taken = { journals, journal: journalPath, graph, config: runConfig, run: args, query };
    for (const line of await fieldsTakenUp.copiedBeforeSaid(taken, anonymization)) say(line);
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
  /** The stop that came by the time its last write was through, once it is: a later one cuts nothing. */
  let cutBy: { signal?: StopSignal } | undefined;
  const interrupt = (signal: StopSignal): void => {
    interrupted = signal;
    sayCloneStop(signal, cutBy !== undefined);
    if (cutBy) return;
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
  const automationReader = targetAutomationReader(conns.get(args.target)!);
  let targetAutomation = await automationReader.readForGraph(
    args.target,
    graph,
    new Set(objectsLeftOut),
  );
  const automationWords = {
    applyAssignmentRules: args.applyAssignmentRules,
    // Relayed by an environment, which mutes nothing, the flag is not named;
    // nor the rules' flag, which neither it nor the MCP server takes.
    mayMute: relayTakes('--mute-automation'),
    mayApplyAssignmentRules: relayTakes('--apply-assignment-rules'),
    rowsUnread: true,
  };
  say('');
  for (const line of automationLines(targetAutomation, args.target, automationWords)) say(line);
  // What may refuse taking the run back, said before it writes: a flow before
  // a delete, a trigger on one, a record that locks past Draft.
  let removalRisks = removalRisksOf(targetAutomation, new Set(objectsLeftOut));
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
  const gapReader = targetGapReader(conns, describe, described);
  const targetGaps = await gapReader.read(args.source, args.target, graph, {
    inputMode: config.inputMode,
    recordId: config.recordId,
    maxRecordsPerObject: args.maxRecordsPerObject,
    fieldExclusions: args.fieldExclusions,
    fieldMappings: args.fieldMappings,
    excludedObjects: objectsLeftOut,
    // Whether the run makes the emails and phone numbers unreachable: a
    // rule that reads one is named with what the run does if it refuses.
    ...(args.keepContactPoints ? { keepContactPoints: true } : {}),
  });
  const mayBlock = objectsARuleMayBlock(targetGaps.gaps);
  // A gap a decision of the run answers — a default from --config given to
  // a field only the target requires — is said answered, as Review shows it
  // decided: said BLOCKING, it stood beside the line that applied the default
  // to every row.
  const gapDecisions: GapDecisions = {
    ...args.decisions,
    fieldExclusions: args.fieldExclusions,
    excludedObjects: objectsLeftOut,
    defaultsUnsaid: startedByTheServer(),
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
  // What --upsert matches the target's records by, each key named and those
  // the writer sets aside said apart, before anything is written; those the
  // run writes neutralized given to a CI job under `neutralizedUpsertKeys`: an
  // email key went out as `x@y.com.invalid` and matched no real address.
  const upsertRun: UpsertKeysRun = {
    sourceFields: async (objectApiName) => (await describe(args.source, objectApiName)).fields,
    targetFields: async (objectApiName) => (await describe(args.target, objectApiName)).fields,
    excluded: args.fieldExclusions,
    renamed: args.fieldMappings,
  };
  const inTheGraph = graph.nodes.filter((node) => node.included).map((node) => node.objectApiName);
  const keysOfUpsert = args.upsert ? await upsertKeysOf(inTheGraph, upsertRun) : undefined;
  say('');
  for (const line of gapLines(targetGaps, args.target, {
    decisions: gapDecisions,
    upsertKeys: keyNamesOf(keysOfUpsert),
    ...(liftedByMute ? { lifted: liftedByMute } : {}),
  })) {
    say(line);
  }
  const neutralizedKeys = () =>
    keysOfUpsert && !args.keepContactPoints ? neutralizedUpsertKeys(keysOfUpsert) : [];
  for (const line of upsertKeyLines(keysOfUpsert, args.target, args.keepContactPoints)) say(line);
  // What fires as the clone inserts its records is no longer only said: the
  // panel puts it to the user, and the command, with no one to ask, writes
  // nothing unless told to go on regardless. A target that would not say what
  // it runs is taken the same way. A dry run writes nothing, and says what a
  // real one would need.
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
  const apiRequestsDocument = (sentAgain?: ExecutionSummary['callsSentAgain']) => ({
    apiRequests: cloneApiRequestsJson(
      { target: sentOf(args.target), source: sentOf(args.source) },
      pricedAtTheGate,
      wholeOrg ? discoveryRequests : undefined,
      sentAgain,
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
    const [refused, ...also] = lostSessionFirst([asRefused, ...asAlso]).map((refusal) => ({
      ...refusal,
      message: fitKeyWords(refusal.message),
    }));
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
  /** The run's mute, planned from `read` for `writes`; refused, it ends a real run, and a dry run says so. */
  const plannedMute = async (
    read: ForgeTargetAutomation,
    writes: RunWrites,
  ): Promise<RunMute | undefined> => {
    try {
      const target = async () => muteOrgOf(conns.get(args.target)!);
      return await muteForRun(target, read, { writes });
    } catch (err: unknown) {
      if (!isMuteRefusedError(err)) throw err;
      if (!args.dryRun) {
        recordClone({ outcome: 'stopped', code: err.code, context: runAudit().context() });
        endRefused(err.refusal);
      }
      muteRefused = err.refusal;
      say(`  ${wouldBeRefusedLine(err.refusal)}`);
      return undefined;
    }
  };
  if (muteAutomation) {
    if (!args.muteAutomation) {
      say('  mute: the run taken up was muted, and so is this part of it');
    }
    mute = await plannedMute(targetAutomation, runWrites);
    for (const line of mute ? muteLines(mute.muted, args.target) : []) say(`  ${line}`);
  }
  /** What the run's gate reads: what the mute keeps quiet held quiet. */
  let gated = mute?.automation ?? targetAutomation;
  // Whether the target delivers the emails of what still runs, once the mute's plan says what does.
  const judgedEmails = emailsOfTheClone(args, {
    org: conns.get(args.target)!,
    ...(typedTarget ? { typed: typedTarget } : {}),
    muted: muteAutomation,
  });
  let emails = await judgedEmails(targetAutomation, mute?.plan, runWrites);
  if (emails?.gate.line !== undefined) say(`  ${emails.gate.line}`);
  runAudit().emailsRead(emails?.gate.audit);
  /**
   * What the clone is refused for of what the target runs, and of the emails
   * it sends: before a row is read for what is sure to run, at its gate, on
   * the objects its rows are of, for the rest.
   */
  const firing = firingRefusalsOf({
    target: args.target,
    automation: gated,
    updated,
    writes: runWrites,
    surely: surelyWrittenOf(graph, runConfig, { goesOn: args.resume !== undefined }),
    copiesParents: args.expandOrphans,
    ...(emails ? { emails } : {}),
    acceptAutomation: args.acceptAutomation,
    // Relayed by a command that does not mute — an environment's apply —,
    // the mute is not offered.
    mayMute: !muteAutomation && relayTakes('--mute-automation'),
    audit: runAudit(),
  });
  /** The graph's objects, what was read to run on them, and the read of others the rows write past it. */
  const readOfTheGraph = () => ({
    graph,
    leftOut: new Set(objectsLeftOut),
    upsert: args.upsert,
    known: targetAutomation,
    read: (names: string[]) => automationReader.read(args.target, names),
  });
  /** Of a dry run, what its verdict names: the org it would write to, and the words of its line. */
  const verdictAt = { target: args.target, words: argv.slice(2) };
  /**
   * What a dry run says a real run would be refused for, each in its own
   * words and with the code a real run is refused with: given with --json
   * under `wouldBeRefused` and `wouldBeRefusedCodes`, where a pipeline reads
   * them, as the lines say them on stderr.
   */
  const dryRunRefusals: RunRefusal[] = [
    ...(dryTarget?.production !== undefined ? [dryTarget.production] : []),
    ...(movedOfDryRun ? [movedOfDryRun] : []),
    ...namesRefused,
    ...(muteRefused !== undefined ? [muteRefused] : []),
  ];
  const [refusedFirst, ...refusedAlso] = firing.before;
  if (refusedFirst && !args.dryRun) {
    recordClone({
      outcome: 'stopped',
      code: refusedFirst.code,
      context: runAudit().context(),
    });
    // Both at once: a CI job told of one, then of the other, runs twice.
    endRefused(refusedFirst, refusedAlso);
  }
  dryRunRefusals.push(...firing.before);
  for (const refusal of firing.before) {
    say(
      refusal.code === AUTOMATION_NOT_ACCEPTED
        ? '  a real run would be refused (AUTOMATION_NOT_ACCEPTED): it writes nothing without ' +
            '--accept-automation: see what fires as it inserts and updates, or could not be ' +
            'read, above'
        : `  ${wouldBeRefusedLine(refusal)}`,
    );
  }
  if (firing.waits !== undefined) say(`  ${firing.waits}`);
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
  /** What the made-up values of an upsert go over in the target: see `CloneWrittenOver`. */
  const writtenOver = CloneWrittenOver.of(connOf(conns, args.target), args, say);
  const executorDeps: ForgeExecutorDeps = {
    sourcesSeen: (object, rows) => anonymization?.seen?.see(object, rows),
    secondPassRules: secondPassRulesOf(gapReader, () => liftedByMute),
    // A clone of the whole org writes a large object as Bulk API jobs; any
    // other run writes by REST alone, as it always did.
    ...(wholeOrg ? wholeOrgWriteDeps(conns, args, lostJobs, () => (wroteToTarget = true)) : {}),
    queryRecords: async (orgId, soql, onTruncated) => {
      const c = connOf(conns, orgId);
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
      const c = connOf(conns, orgId);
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
      const c = connOf(conns, orgId);
      return (await c.query(soql, options?.all ? { scanAll: true } : undefined)).totalSize;
    },
    // The org's currency settings: whether advanced currency management is
    // on, which the user's access to dated rates cannot always tell.
    queryTooling: async (orgId, soql) => {
      const c = connOf(conns, orgId);
      return (await c.tooling.query<Record<string, unknown>>(soql)).records;
    },
    insertRecords: async (orgId, name, records) => {
      if (args.dryRun) return records.map(() => ({ id: '', success: true, errors: [] }));
      const c = connOf(conns, orgId);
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
    insertAlone: async (orgId, name, record) => {
      if (args.dryRun) return { id: '', success: true, errors: [] };
      return noting([await insertAlone(connOf(conns, orgId), name, record, args)])[0];
    },
    updateRecords: async (orgId, name, records, condition) => {
      if (args.dryRun) return [];
      const c = connOf(conns, orgId);
      // The records the run writes again — the lookups the second pass fills
      // in, the statuses given back — look like the target's as much as they
      // did at insert: a rule that blocks an edit refuses them all the same.
      const r = await c.sobject(name).update(records as unknown as { Id: string }[], {
        headers: {
          ...forgeWriteHeaders({ applyAssignmentRules: args.applyAssignmentRules }),
          ...conditionHeaders(condition),
        },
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
    publishArticle: (orgId, _name, version) =>
      publishArticleVersion(connOf(conns, orgId), version.Id),
    describeFields: async (orgId, name) => fieldInfosOf(await describe(orgId, name)),
    isObjectCreatable: async (orgId, name) => (await describe(orgId, name)).createable !== false,
    childrenOf: async (orgId, name) =>
      adaptDescribe(await describe(orgId, name)).childRelationships,
    // The key prefix a duplicate's id must carry, and the record types the
    // running user may use, from the describe already cached for the object.
    describeObject: async (orgId, name) => {
      const c = connOf(conns, orgId);
      return describeObjectInfo(c, name);
    },
    // The same, asked of the org again once the mute's lease assigned a
    // permission set, which may have opened record types to the user.
    describeObjectAgain: async (orgId, name) => {
      const c = connOf(conns, orgId);
      return describeObjectInfo(c, name, true);
    },
    // What a record type allows of the object's picklists, in one UI API
    // request the run keeps for every row of that record type.
    recordTypePicklists: async (orgId, name, recordTypeId) => {
      const c = connOf(conns, orgId);
      return readRecordTypePicklists(c, name, recordTypeId);
    },
    // Surface upsert path so re-runs against the same source records
    // don't pile DUPLICATE_VALUE errors on objects with external Id fields.
    upsertRecords: async (orgId, name, externalIdField, records) => {
      if (args.dryRun) return records.map(() => ({ id: '', success: true, errors: [] }));
      if (writtenOver) return noting(await writtenOver.upsert(name, externalIdField, records));
      const c = connOf(conns, orgId);
      const rows = withZeroKeysTaken(records, externalIdField);
      const r = await c.sobject(name).upsert(rows, externalIdField, {
        headers: forgeWriteHeaders({ applyAssignmentRules: args.applyAssignmentRules }),
      });
      return noting(toSaveOutcomes(r, name));
    },
    // What --files reads and writes: one file per request each way, and the
    // target's file storage before any of them.
    readFileBody: async (orgId, objectApiName, id) => {
      const c = connOf(conns, orgId);
      return readFileBody(c, objectApiName, id);
    },
    insertFile: async (orgId, objectApiName, record) => {
      if (args.dryRun) return { id: '', success: true, errors: [] };
      const c = connOf(conns, orgId);
      const [inserted] = noting([await insertFile(c, objectApiName, record)]);
      return inserted;
    },
    remainingFileStorageMB: async (orgId) => {
      const c = connOf(conns, orgId);
      return remainingFileStorageMB(c);
    },
    requestsSent,
    // The owner of an opportunity the run sends without one, whose team the
    // platform writes with it: what a dry run links a team row to, as the
    // rehearsal below and the run do.
    runningUser: async (orgId) => {
      const c = connOf(conns, orgId);
      return (await c.identity()).user_id;
    },
    // The target's clock, kept beside this machine's as the run writes.
    orgTime: async (orgId) => (await connOf(conns, orgId).soap.getServerTimestamp()).timestamp,
    // The currency of an org of one currency, which its Organization does
    // not hold: the API says it of an org that holds no other.
    orgCurrency: async (orgId) => {
      const c = connOf(conns, orgId);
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
    if (args.roots.plan !== undefined) {
      rootsHanded.sourceOrganizationId = (await typeSource().catch(() => undefined))?.id;
    }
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
    /** What the summary of a rehearsal names before its verdicts, or the records it left. */
    const rehearsalHead = () => ({
      tool: 'sandforge-clone',
      version: 1,
      action: 'rehearse',
      source: args.source,
      target: args.target,
      ...(targetOrgId ? { targetOrgId } : {}),
      record: args.record,
      graph: graphJson(graph, plan),
      readAs,
      targetAutomation,
    });
    let rehearsal: ForgeRehearsal;
    try {
      rehearsal = await rehearse({
        prepare: (writer) =>
          new ForgeExecutor(rehearsalExecutorDeps(executorDeps, writer)).execute(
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
          ),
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
        recordTypePicklists: refusalReadsIn(executorDeps, args.target).recordTypePicklists,
        // The price the target holds of a product, which its refusal of another does not name.
        queryTarget: (soql) => executorDeps.queryRecords(args.target, soql),
        // The rule a validation refusal is of, from the rules the read of the
        // target's metadata listed above: one the mute lifts is said lifted.
        validationRules: async () => validationRulesOf(targetGaps.gaps),
        // A duplicate rule's refusal links a row only if matched as read.
        writesItsOwn: writesValuesOfItsOwn({
          ...args.decisions,
          anonymizePII: args.anonymize,
          keepContactPoints: args.keepContactPoints,
        }),
        keepsContactPoints: args.keepContactPoints,
        // Nobody to ask: --rehearse is the request, and --accept-automation
        // the acceptance of what the target runs, as for a real run.
        confirm: async (rehearsalPlan) => {
          say('');
          for (const line of rehearsalPlanLines(rehearsalPlan, args.target)) say(line);
          const writes = writesOfTheRehearsal(rehearsalPlan, runWrites);
          const past = await automationPastTheGraph({
            ...readOfTheGraph(),
            objects: rehearsalPlan.objects.map((object) => object.objectApiName),
            writes,
          });
          for (const line of past ? pastTheGraphLines(past, args.target, automationWords) : []) {
            say(line);
          }
          const [refused] = firing.atTheRows({
            writes,
            automation: past?.automation ?? gated,
            ...(past ? { past: {} } : {}),
          });
          if (refused) endRefused(refused);
        },
        onProgress: (progress) => {
          if (progress.phase === 'rehearsing') say(`  call ${progress.call} of ${progress.calls}…`);
        },
      });
    } catch (err: unknown) {
      if (err instanceof RehearsalNotRolledBackError) {
        process.stderr.write(`${saidThrown(err)}\n`);
        if (args.json)
          process.stdout.write(notRolledBackJson(rehearsalHead(), err, elapsedSince(t0)));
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
          { ...rehearsalHead(), rehearsal: rehearsalJson(rehearsal, liftedByMute), elapsedMs },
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
    const names = graph.nodes.map((node) => node.objectApiName);
    await sayTargetRowCounts(conns.get(args.target)!, names, say);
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
  let allowedAtTheGate: Omit<ForgeWriteGateAnswer, 'lease'> = {};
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
    const written = objectsWrittenOf(boundary.objects, plan);
    const ask: CommandCheckpointAsk = { written, running };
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
  const atTheRows = async (boundary: ForgeWriteBoundary, plan: WritePlan) => {
    const judged = await judgedAtTheRows(
      {
        ...readOfTheGraph(),
        writes: runWrites,
        updated,
        updatedNames,
        ...(mute ? { mute } : {}),
        plan: plannedMute,
        emails: judgedEmails,
      },
      boundary,
      plan,
    );
    rowWrites = judged.writes;
    const muteNarrowed: string[] = [];
    const { past } = judged;
    if (past) {
      targetAutomation = past.automation;
      gated = judged.mute?.automation ?? targetAutomation;
      removalRisks = removalRisksOf(targetAutomation, new Set(objectsLeftOut));
      emails = past.emails;
      runAudit().emailsRead(emails?.gate.audit);
      muteNarrowed.push(...pastTheGraphLines(past, args.target, automationWords));
      const risks = removalRisks.filter((risk) => past.objects.includes(risk.objectApiName));
      if (risks.length > 0) {
        const removal = envWords('--remove', 'destroy, or a replace');
        muteNarrowed.push(...removalRiskLines(risks, args.target, [], removal));
      }
      if (judged.mute) {
        muteNarrowed.push(...muteLines(judged.mute.muted, args.target).map((line) => `  ${line}`));
      } else if (mute && muteRefused) dryRunRefusals.push(muteRefused);
      if (emails?.gate.line !== undefined) muteNarrowed.push(`  ${emails.gate.line}`);
    }
    const before = mute?.plan;
    mute = judged.mute;
    if (mute) {
      if (muteAutomation) liftedByMute = mute.plan?.alsoLifts;
      mutePlannedAgain = mutePlannedAgainOf(before, mute, rowWrites) ?? mutePlannedAgain;
      muteNarrowed.push(...narrowedMuteLines(before, mute, rowWrites).map((line) => `  ${line}`));
    }
    const runs = mute?.automation ?? gated;
    return {
      running: stillRunningOf(runs, undefined, rowWrites),
      muteNarrowed,
      firingRefused: firing.atTheRows({
        writes: rowWrites,
        automation: runs,
        ...(mute?.plan ? { plan: mute.plan } : {}),
        ...(past ? { past } : {}),
      }),
    };
  };
  /**
   * What the command has sent each org by the time its gate prices the run,
   * as counted, the read of the deliverability apart, its own part: what the
   * price counts as sent, discovery's among it, for the price to be of the
   * whole run as its summary's `sent` counts it; of a dry run, what its run
   * would have sent by then too.
   */
  const sentBeforeTheGate = (): { target: number; source: number } => ({
    target:
      Math.max(0, sentOf(args.target) - (emails?.ofRun.read?.requests ?? 0)) +
      requestsTheDryRunSpares(args.dryRun, targetConn),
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
    const { running, muteNarrowed, firingRefused } = await atTheRows(boundary, plan);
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
        mayBlock,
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
        mayBlock,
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
    for (const line of objectsWithoutARecord(targetAutomation, plan)) say(line);
    for (const line of muteNarrowed) say(line);
    const asBusiness = personAccountsAsBusinessLine(measures, args.source, args.target);
    if (asBusiness !== undefined) say(asBusiness);
    for (const line of wholeOrgGateLines(
      question,
      wholeOrgLeftOutOf(graph).counts,
      args.target,
      measures.writes,
      anonymizationOfPlan(anonymization, plan.objects),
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
    const found: Array<RunRefusal & { stop?: ForgeGateStop }> = [
      ...firingRefused,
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
    const staged = { args, organizationId: typedTarget?.id, rows: plan.totalRows, again };
    const refusals = await withStagingRefusal(found, staged, runController.signal, true);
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
    const [first, ...also] = refusals;
    if (first) {
      alsoRefusedAtGate = also.map(({ code, message }) => ({
        code,
        message: nothingWrittenWords(message),
      }));
      // The stop's own detail kept: the storage and which, the allowance and
      // the org, the objects read whole.
      throw first.stop
        ? ForgeRunGateError.of({ ...first.stop, message: nothingWrittenWords(first.message) })
        : new ForgeRunGateError(
            first.code as ForgeRunGateErrorCode,
            nothingWrittenWords(first.message),
          );
    }
    allowedAtTheGate = allowanceAnswerOf(priced.api);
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
    const what = wholeOrgQuestionWords(question, plan, args.target, sample, anonymization);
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
    const asked = await stagedCloneQuestion(
      { args, organizationId: typedTarget?.id, rows: plan.totalRows },
      wholeOrgQuestion(what),
    );
    const yes = await confirm(asked, undefined, runController.signal);
    // A Ctrl-C while the question waits stops the run there, as one that came
    // before the executor had it: no answer, nothing written.
    if (runController.signal.aborted) {
      throw new QuestionInterrupted();
    }
    if (!yes) {
      throw new ForgeRunGateError(
        'WRITE_DECLINED',
        'The clone of the whole org was declined at its question. Nothing was written.',
      );
    }
    runAudit().confirm('volume');
  };
  /** What the last clone between the two orgs left of the records this one inserts. */
  const again = new SecondClone({
    ...{ args, journalDir: storagePath, wholeOrg, graph, config: runConfig, target: targetConn },
    sourceId: sourceOrgId ?? sourceOrg.orgId,
    targetId: typedTarget?.id,
    upsertKeys: keysOfUpsert,
  });
  const beforeWrite = async (boundary: ForgeWriteBoundary): Promise<void> => {
    for (const line of [...zeros.flush(), ...(await again.look(boundary))]) say(line);
    if (wholeOrg) return wholeOrgGate(boundary);
    for (const line of await addKeysOf(keysOfUpsert, boundary.objects, upsertRun, args)) say(line);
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
    const { running, muteNarrowed, firingRefused } = await atTheRows(boundary, plan);
    const automation = automationRoomOf(running, (objectApiName, act) =>
      rowWrites(objectApiName, act),
    ).perRecord;
    const check = storageCheckOf(plan, storage, automationBytesOf(plan, automation));
    say('');
    for (const line of writePlanLines(plan, check, args.target)) say(line);
    for (const line of objectsWithoutARecord(targetAutomation, plan)) say(line);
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
      const written = objectsWrittenOf(boundary.objects, plan);
      const ask: CommandCheckpointAsk = { written, running };
      try {
        checkpointPlanned = { ask, estimate: await checkpoints.scope(ask) };
      } catch (err: unknown) {
        checkpointFailed = beforeRunFailedWords(err).replace(/ Nothing was written\.$/, '');
      }
    }
    // Priced with what the command sent the target before this gate, as a clone of the whole org and
    // a seed are: the price of the writes alone was under what its summary's `sent` then said.
    const gate = forgeWriteBudgetOf({
      plan,
      updatedAfterInsert: [...updatedNames],
      ...(boundary.readBack !== undefined ? { readBack: boundary.readBack } : {}),
      writeReads: (boundary.writeReads ?? 0) + cloneLeftReads(args, plan.objects),
      ...(boundary.fileRequests !== undefined ? { fileRequests: boundary.fileRequests } : {}),
      ...(checkpointPlanned ? { checkpoint: checkpointPlanned.estimate } : {}),
      mute: muteLeaseRequests(mute?.plan, boundary.typesReadAgain),
      ...deliverabilityPartOf(emails?.ofRun),
      // And the read of what the target's automation did, as the run ends.
      ...observePartOf(!args.rehearse && plan.totalRows > 0),
      sentBefore: sentBeforeTheGate().target,
      mayBlock,
      readFirst: await objectsReadFirst(keysOfUpsert, (name) => describe(args.target, name)),
      writesOver: new Set(keyNamesOf(keysOfUpsert).keys()),
      budget,
      target: args.target,
    });
    allowedAtTheGate = allowanceAnswerOf(gate.api);
    pricedAtTheGate = { target: gate.api };
    say(apiRequestsLine(gate.api, args.target, moreIfRefused(args.target)));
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
      check.verdict === 'exceeds' && !check.takenUp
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
    const found = [
      ...firingRefused,
      ...(
        [
          [CHECKPOINT_REFUSED, checkpointRefused],
          ['MAX_TOTAL_EXCEEDED', overTotal],
          ['STORAGE_EXCEEDED', overStorage],
          ['EMAILS_EXCEEDED', overEmails],
          [API_BUDGET_EXCEEDED, overBudget],
        ] as const
      ).flatMap(([code, message]): Array<{ code: ForgeRunGateErrorCode; message: string }> =>
        message !== undefined ? [{ code, message }] : [],
      ),
    ];
    const staged = { args, organizationId: typedTarget?.id, rows: plan.totalRows, again };
    const refusals = await withStagingRefusal(found, staged, runController.signal);
    if (boundary.dryRun) {
      for (const refusal of refusals) say(`  ${wouldBeRefusedLine(refusal)}`);
      dryRunRefusals.push(...refusals);
      // What the refusal for the emails named before a row was read, of an
      // object the run writes nothing of: said here, where the rows are known.
      const idleSenders =
        firing.emailsBefore && emails ? sendersOfNothingWritten(emails.ofRun.senders, plan) : [];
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
      alsoRefusedAtGate = refusals
        .slice(1)
        .map(({ code, message }) => ({ code, message: nothingWrittenWords(message) }));
      throw new ForgeRunGateError(refusals[0].code, nothingWrittenWords(refusals[0].message));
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
  /** What a run that ended, or stopped, says it left of the values its upserts wrote over. */
  const whatItLeft = async (done: ExecutionSummary): Promise<ExecutionSummary> =>
    writtenOver ? writtenOver.said(done, args.fieldMappings) : done;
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
    counted: Parameters<typeof jsonResult>[0],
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
      ? { objects: filtersInJson(args.tables) }
      : wholeOrg
        ? { wholeOrg: true as const }
        : args.roots
          ? { roots: rootsAskedJson(args.roots, graph) }
          : { record: args.record }),
    dryRun: args.dryRun,
    // What the run anonymized, and in which mode (`sandforge.anonymization.mode`):
    // said of a clone of the whole org alone, it went unsaid of a record's.
    // The personal keys --upsert wrote as read are out of it, named apart.
    ...anonymizationJson(args, graphWithoutUpsertKeys(graph, counted.keysAsRead), anonymization),
    ...keysAsReadOf(withHeldInKeys(counted.keysAsRead, counted.heldInKeys)),
    ...(counted.historyLeft ? { historyLeft: counted.historyLeft } : {}),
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
            ...chosenMasking.anonymizationChoicesJson(args),
          },
        }
      : {}),
    graph: graphJson(graph, plan),
    // Whether the user the source is read as holds View All Data (`readAs.ts`).
    readAs,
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
    // Its API requests: what the gate priced, what each org was sent, and what
    // the target was sent past the price, of a run that wrote.
    ...apiRequestsDocument(args.dryRun ? undefined : (counted.callsSentAgain ?? [])),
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
    ...(neutralizedKeys().length > 0 ? { neutralizedUpsertKeys: neutralizedKeys() } : {}),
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
    ...again.json(),
    ...(args.dryRun ? wouldBeRefusedJson(dryRunRefusals) : {}),
    elapsedMs: elapsedSince(t0, at.getTime()),
    finishedAt: at.toISOString(),
    // The journal the run wrote as it went, and its part: where the ids are
    // past the bound, and what --resume takes the run up from.
    ...(keptJournal() !== undefined ? { journal: keptJournal() } : {}),
    ...(journalPart() !== undefined ? { part: journalPart() } : {}),
    ...sinceJson(sourceSince),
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
      // Which orgs the aliases named: what --planned-orgs holds its run to.
      ...(sourceSalesforceId ? { sourceOrgId: sourceSalesforceId } : {}),
      ...(typedTarget ? { targetOrgId: typedTarget.id } : {}),
      dryRun: true,
      ...anonymizationJson(args, graph, anonymization),
      files: args.files !== undefined,
      graph: graphJson(graph, plan),
      readAs,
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
                wholeOrgQuestionWords(
                  question,
                  dryRunWritePlan,
                  args.target,
                  sampleSaid,
                  anonymization,
                ),
              ),
            }
          : {}),
      },
      ...checkpointDocument(),
      // Its API requests: what the gate priced, and what each org was sent.
      ...apiRequestsDocument(),
      ...again.json(),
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
   * became of it after, or may have, a call's answer lost (`ran`); delete it
   * when it wrote none. Once, as the run ends.
   */
  const settleCheckpoint = async (ran?: ExecutionSummary): Promise<void> => {
    if (!checkpoints || !checkpointTaken || checkpointInfo) return;
    try {
      checkpointInfo = await checkpoints.settle(
        checkpointTaken,
        wroteToTarget || (ran !== undefined && mayHaveWritten(ran)),
      );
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
  // Deleted once a run of its own ended having written nothing: named no more.
  let journalLetGo = false;
  const keptJournal = (): string | undefined =>
    journalPath && journalStore && !journalLetGo ? journalPath : undefined;
  // Its first line refused by the disk, the run is refused, and leaves none of it.
  const notBegun = (err: unknown): never => {
    if (journalPath && !args.resume) dropJournal(journalPath);
    interrupts.journalLock?.release();
    recordClone({ outcome: 'stopped', code: RUN_FILE_UNWRITTEN, context: runAudit().context() });
    return endRefused(journalNotBegun(journalPath ?? storagePath, err));
  };
  if (journals && targetOrgId !== undefined) {
    if (journalPath && args.resume) {
      await journals.resumingAt(journalPath).catch(notBegun);
      journalId = (await journals.headAt(journalPath))?.journalId;
    } else {
      journalId = `sandforge-clone-${new Date(t0).toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
      journalPath = journals.pathOf(journalId);
      // Held from before its first line to its part's end: a removal of the
      // run, from this terminal or another, or from VS Code, is refused while
      // it writes. Its name is its own, which no other run holds.
      const its = { journalId, ranFrom: 'commandLine' as const, target: args.target };
      const lock = async (path: string) => lockForgeRun(path, its);
      const held = await lock(journalPath).catch(notBegun);
      if ('lock' in held) interrupts.journalLock = held.lock;
      const begun = journals.begin(
        journalId,
        targetOrgId,
        new Date(),
        {
          sourceOrgId: args.source,
          ...(sourceOrgId ? { sourceSalesforceOrgId: sourceOrgId } : {}),
          fingerprint,
          options: optionsBegun(setupOfTheRun(targetOrgId, replayed?.sha256)),
          targetSalesforceOrgId: targetOrgId,
          ...(args.record ? { recordId: args.record } : {}),
          // Kept for the run to be muted again when it is taken up.
          ...(args.muteAutomation ? { muteAutomation: true as const } : {}),
          // And to copy its files again, --resume given without --files.
          ...(args.files ? { files: args.files } : {}),
          // The command's own choices are in the fingerprint: `cliRunSetup`. A
          // clone of whole tables keeps the config it ran with, its filters and
          // the objects it left out, which the summary of its journal names.
          startedWith: { graph: { ...graph, leftAsChosen: true }, config: runConfig },
        },
        runUserId,
      );
      await begun.catch(notBegun);
    }
    journalStore = journals.openAt(journalPath);
    const org = { orgId: targetOrgId ?? args.target, runId: operationId };
    journalStore.noteCalls(new CallsOut({ ...org, by: 'clone' }));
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
        journalLetGo = true;
        rmSync(path, { force: true });
        rmSync(path.replace(/\.ndjson$/, '.end.json'), { force: true });
        await releaseThePlan();
      } else await journals.stopAt(path, status, `${journalId ?? 'run'}#${journalPart() ?? 0}`);
    } catch (err: unknown) {
      process.stderr.write(
        `The journal ${path} could not be ended (${saidLine(extractErrorMessage(err))}).\n`,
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
            `(${saidLine(extractErrorMessage(err))}): keep it in ${joinPath(storagePath, 'forge-samples')}, ` +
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
        : await lastDryRunPlan(storagePath, drawFingerprints, new Date()).catch(() => undefined);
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
          ? dryRunPlanDirOf(storagePath, drawFingerprints[0])
          : runPlanDirOf(storagePath, journalId),
      fingerprint: drawFingerprints[0],
      sourceOrganizationId: sourceSalesforceId,
      ...(plan ? { plan } : {}),
      ...(sourceBudget && 'remaining' in sourceBudget
        ? { sourceRequestsLeft: sourceBudget.remaining }
        : {}),
      onProgress: samplingProgressPrinter(say),
    };
  }

  let summary: ExecutionSummary;
  const outcomeLine = objectOutcomePrinter(graph);
  /** The objects the run began, or settled without: a stop came before the others. */
  const reached = new Set<string>();
  const zeros = zeroObjectsFold(args.dryRun);
  const executor = new ForgeExecutor({
    ...executorDeps,
    datesOf: () => datesIn(targetOrgId ?? args.target),
  });
  // The summary file follows the run object after object: a process killed
  // part way leaves what the run had created by the last object it ended,
  // which --remove takes back. A file that cannot be written is said once.
  let summaryUnwritable = false;
  const keepSummary = (document: unknown): void => {
    if (!args.summary) return;
    const failure = writeWhole(args.summary, document);
    if (failure && !summaryUnwritable) {
      summaryUnwritable = true;
      process.stderr.write(
        `The summary could not be written to ${args.summary} (${saidLine(failure)}).\n`,
      );
    }
  };
  /** What the disk had no room for of what the run wrote, once its journal is let go. */
  const unkeptSaid = () => ({
    unkept: journalStore?.unkept() ?? [],
    ...(args.summary && !summaryUnwritable ? { summary: args.summary } : {}),
    json: args.json,
  });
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
  const personalFieldsOf = (fields: PIIFieldInfo[]): string[] => discovery.personalFields(fields);
  // The objects it meets only as it reads its records, before one of them is anonymized.
  const classifyMet = askOfTheMet(
    args,
    (objects) => discovery.readClassification(config.sourceOrgId, objects, args.anonymizationMode),
    say,
    (refusal) => void dryRunRefusals.push(refusal),
  );
  try {
    const executed = await executor
      .execute(
        graph,
        args.source,
        args.target,
        (event) => {
          const line = outcomeLine(event);
          if (line && !zeros.holds(line)) say(line);
          reached.add(event.objectName);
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
                  personalFieldsOf,
                  sampleStream,
                  classifyMet,
                )
              : args.tables
                ? tablesExecuteOptions(
                    args,
                    runConfig,
                    graph,
                    recordTypeMappings,
                    personalFieldsOf,
                    classifyMet,
                  )
                : executeOptions(
                    args,
                    graph,
                    recordTypeMappings,
                    personalFieldsOf,
                    rootsHanded,
                    classifyMet,
                  )),
            // A bypass the mute may lend is not known on a dry run: a rule that
            // tests it refuses no lookup there.
            mutes: muteAutomation,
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
    cutBy = { signal: interrupted };
    summary = withRecordTypeCalls(await whatItLeft(executed));
    for (const line of zeros.flush()) say(line);
    if (args.dryRun) dryRunRefusals.push(...filesDryRunRefusals(summary, say));
    await settleCheckpoint(summary);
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
      const samplePlan = err.dryRun.sample?.plan;
      const verdictOf = { plan: dryRunWritePlan, refusals: dryRunRefusals, samplePlan };
      sayDryRunVerdict(cloneDryRunVerdict({ ...verdictOf, ...verdictAt }), say);
      const ended = dryRunExit(dryRunRefusals);
      if (ended !== 0) process.exit(ended);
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
    await settleCheckpoint(partialSummaryOf(err));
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
    // Its journal took no more lines: it stopped by itself, unless Ctrl-C came too.
    const unkept = interrupted === undefined ? journalStopOf(err, stoppedPartial) : undefined;
    const cancelled = !unkept && (interrupted !== undefined || err instanceof ForgeAbortedError);
    recordClone({
      ...stoppedRunRecord({ refused: refusedBefore, unkept, cancelled }, stoppedPartial, objects),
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
    // A call whose answer was lost may have written its rows: the journal is
    // what finds them again, by --resume.
    const wrote =
      stoppedPartial !== undefined && (wroteSome(stoppedPartial) || stoppedPartial.linkedCount > 0);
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
    if (unkept?.sentNothing) endRefused(journalNotBegun(journalPath ?? storagePath, err));
    const partial = stoppedPartial && {
      ...(await whatItLeft(stoppedPartial)),
      ...notReachedOf(graph, reached),
    };
    const byTheUser = cancelled;
    // Its target gone part way, its journal full, or failed once it had
    // written, the run says what it wrote as a cancelled one does, and how it
    // is taken up: a stack trace said neither. One that failed having written
    // nothing leaves nothing to delete, and is said as the fault it is.
    const aFault = !byTheUser && !unkept && !(err instanceof ForgeTargetLostError);
    if (partial && (!aFault || (wrote && !args.dryRun))) {
      const said = byTheUser
        ? { interrupted: true as const }
        : unkept
          ? {}
          : { error: extractErrorMessage(err) };
      const status = unkept?.status ?? statusOfACutClone(partial, byTheUser);
      const document = stoppedByJournal(
        runDocument(withRecordTypeCalls(partial), new Date(), said, status),
        unkept,
      );
      keepSummary(document);
      // The answer of a fault gives why under `refused`, then this summary: it is
      // written as the clone exits, and read before then on stderr.
      if (aFault) noteDoneBefore(document);
      else if (args.json) process.stdout.write(JSON.stringify(document, null, 2) + '\n');
      if (aFault || !args.json) {
        say(`\nstatus:  ${status}`);
        for (const line of summaryLines(partial, args.dryRun, args.readCeiling)) say(line);
        for (const line of historyLeftLines(partial.historyLeft, args.target)) say(line);
      }
      if (unkept) process.stderr.write(`${refusedLine(unkept)}\n`);
      for (const line of leftAtTheStop(partial, args.target)) say(line);
      const last = byTheUser
        ? [interruptedLine(args.summary, keptJournal())]
        : unkept
          ? [journalStoppedLine(args.target, keptJournal(), unkeptSaid())]
          : err instanceof ForgeTargetLostError
            ? [targetLostLine(err, args.target, keptJournal())]
            : stoppedOnAnErrorLines(err, args.summary, keptJournal());
      for (const line of last) say(line);
      if (unkept) process.exit(runExitCode(unkept.status, args.failOnPartial || wholeOrg));
      process.exit(byTheUser ? stopExitCode(interrupted ?? 'SIGINT') : FAILED_EXIT);
    }
    // Its summary keeps why, though it holds nothing to delete.
    if (partial) {
      const said = { error: extractErrorMessage(err) };
      const document = runDocument(withRecordTypeCalls(partial), new Date(), said, 'failure');
      keepSummary(document);
    }
    throw err;
  }

  // Rows never sent, and drafts, are left to a run that takes this one up:
  // ended as done, its journal would have refused it.
  const left = leftToTakeUp(summary, args.target, journalPath);
  await endJournal(left.length > 0 ? 'failure' : 'success', true);
  if (journalPath && journalStore?.unwritten !== undefined)
    console.error(
      saidLine(journalCutLine(args.target, journalPath, journalStore.unwritten, unkeptSaid())),
    );
  if (journalPath) for (const line of left) say(line);
  for (const line of setSinceLines(summary.errors)) say(line);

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
  // checked before any org was reached (`remapCsvArg`).
  const remapRefused =
    args.remapCsv !== undefined
      ? keepRemapCsv(args.remapCsv, summary.remapTable, args.dryRun, say)
      : undefined;

  const pastItsPrice = args.dryRun
    ? []
    : requestsPastTheirPriceLines(
        sentOf(args.target),
        pricedAtTheGate.target,
        summary.callsSentAgain,
        args.target,
      );
  const leftAlone = parentsLeftAloneLines(summary, {
    dryRun: args.dryRun,
    target: args.target,
    file: args.summary ?? journalPath,
  });
  if (args.json) {
    process.stdout.write(JSON.stringify(document, null, 2) + '\n');
    const parents = [...orphanParentsCopiedLines(summary, args.dryRun), ...leftAlone];
    for (const line of [...parents, ...pastItsPrice]) say(line);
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
      console.log(saidLine(line));
    }
    for (const line of historyLeftLines(summary.historyLeft, args.target))
      console.log(saidLine(line));
    for (const line of [...leftAlone, ...pastItsPrice]) console.log(saidLine(line));
    if (summary.roots) {
      console.log('');
      const at = {
        source: args.source,
        target: args.target,
        dryRun: args.dryRun,
        ...(args.roots?.plan !== undefined ? { plan: args.roots.plan } : {}),
        ...(args.resume !== undefined ? { resumed: true } : {}),
      };
      for (const line of rootsLines(summary, at)) console.log(saidLine(line));
    }
    if (summary.sample) {
      console.log('');
      for (const line of sampleResultLines(summary.sample, args.source))
        console.log(saidLine(line));
    }
    for (const line of orgReactionSaid(
      orgReaction,
      'clone',
      args.summary ?? journalPath,
      args.target,
    )) {
      console.log(saidLine(line));
    }
    console.log(`\ndone in ${elapsed}ms`);
  }
  if (args.dryRun) {
    const verdictOf = {
      plan: dryRunWritePlan,
      failed: summary.failedCount,
      refusals: dryRunRefusals,
    };
    sayDryRunVerdict(cloneDryRunVerdict({ ...verdictOf, ...verdictAt }), say);
  }
  if (remapRefused !== undefined) {
    process.stderr.write(`${saidLine(remapRefused)}: the summary names what the run created.\n`);
    process.exit(1);
  }
  // Of the run, as Sync's and Seed's: 1 when it produced only failures, 0 when
  // it did part of its work, unless --fail-on-partial, which makes it 3. A
  // clone of the whole org the target refused part of ends 3 unasked: a copy
  // of an org that left records out is no copy of it.
  const ran = codeOfAStoppedClone(
    {
      signal: interrupted,
      afterwards: cutBy.signal === undefined,
      leftSome: left.length > 0,
      summaryPath: args.summary,
      journal: keptJournal(),
    },
    runExitCode(status, args.failOnPartial || wholeOrg),
    say,
  );
  if (!args.dryRun && interrupted === undefined) sayPartialClone(summary.errors, status, ran);
  const code = args.dryRun ? dryRunExit(dryRunRefusals, ran) : ran;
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
  if (err instanceof SfSessionError) return { line: saidThrown(err), exitCode: 1 };
  if (err instanceof Error && err.message.startsWith('Invalid SF org alias:')) {
    return { line: saidLine(err.message), exitCode: 2 };
  }
  return {
    line: `FATAL: ${saidThrown(err, { stack: true })}`,
    exitCode: 1,
  };
}

// Only when run as a script: importing the module must not start a clone.
if (/sandforge-clone\.[cm]?[jt]s$/.test(process.argv[1] ?? '')) {
  holdOutputWhole();
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err: unknown) => {
      const end = endOfAThrow(err);
      process.stderr.write(`${saidLines(end.line)}\n`);
      process.exit(end.exitCode);
    });
}
