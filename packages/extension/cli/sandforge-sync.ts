#!/usr/bin/env tsx
/**
 * sandforge-sync — headless Sync runner.
 *
 * Why this exists: until it did, Sync had never been run against a real pair
 * of orgs. Every other check it passes — 4 000-odd unit tests, the end-to-end
 * suite, mutation testing, six workflows on three operating systems — Forge
 * passed too, and the first real run of Forge found eleven defects none of
 * them had seen. The only tool that ever found those was a script like this
 * one, so Sync gets its own.
 *
 * It drives the same `SyncOrchestrator` the panel drives, through the same
 * `BulkDataWriter`, with the same query path. What it leaves out is what the
 * panel adds around the run: progress posted to a webview, history, the
 * offline queue, grappe partitioning. A failure here is a failure of the sync
 * itself and not of the plumbing around it.
 *
 * A run can be taken back: `--remove` deletes from its target what the run
 * created — the records it inserted, or upserted where the target held none —
 * with the removal the panel runs, from the summary it printed with `--json`
 * or from its file, which every run that writes keeps as it goes, as the
 * panel keeps its runs'. A run killed, stopped by a Ctrl-C or ended by an
 * error printed no summary: it kept what it created in memory alone, and the
 * Bulk API job it had under way ran on in the target with nothing left to
 * name its records.
 *
 * A configuration saved as the panel saves one runs with `--config-file`,
 * kept between runs in the directory `--store` names with its watermarks and
 * the files it copied, as the panel keeps them beside it: its second run in
 * delta mode reads only what the source changed since the first.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-sync.ts \
 *     --source SRC --target TGT --object Account --object Contact [--accept-emails]
 *     [--accept-staging]
 *   pnpm exec tsx packages/extension/cli/sandforge-sync.ts \
 *     --config-file <config.json> --store <dir> --source SRC --target TGT
 *   pnpm exec tsx packages/extension/cli/sandforge-sync.ts \
 *     --sfdmu <export.json> --source SRC --target TGT [--dry-run] [--json]
 *   pnpm exec tsx packages/extension/cli/sandforge-sync.ts \
 *     --remove <summary.json | run file | run id> --target TGT [--include-changed]
 *     [--accept-automation] [--store <dir>]
 *     [--sweep | --sweep-list] [--sweep-late] [--sweep-untied] [--json]
 *   pnpm exec tsx packages/extension/cli/sandforge-sync.ts \
 *     --verify <summary.json | run file | run id> --target TGT [--store <dir>] [--json]
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import jsforce from 'jsforce';
import type { Connection } from 'jsforce';
import { z } from 'zod';
import type {
  CurrencyReplaced,
  PriceCurrencySettled,
  ForgeContactPointsReport,
  ForgeRemovalSteps,
  ForgeSweepListing,
  ForgeSweepResult,
  ForgeTargetAutomation,
  ForgeUndoObjectResult,
  ForgeUndoStatus,
  RecordTypeGiven,
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunCheckpointRequest,
  RunCheckpointTaken,
  SyncConfig,
  SyncDeltaOutcome,
  SyncLookupsLeftOut,
  SyncObjectConfig,
  SyncObjectResult,
  SyncSimulationResult,
  SyncWriteCheck,
} from '@sandforge/shared';
import {
  ANONYMIZATION_ENV,
  ANONYMIZE_EVERYTHING_FLAG,
  type RunAnonymizationMode,
  FILE_COPY_CEILING_MB,
  SYNC_FILES_MAX_RUN_MB,
  encryptedViewWords,
  fieldlessTransformRefusal,
  fieldlessTransformRules,
  guardTierOf,
  orgTypeOf,
  recordWriteHeaders,
  removalStepsBypassesOf,
  syncConfigKeyIssues,
} from '@sandforge/shared';
import type { SyncRestoreObjectResult, SyncUndeleteObjectResult } from '@sandforge/shared';
import {
  fileStorageShortfallRefusal,
  orgFileCopyDeps,
  targetAllowsDeletes,
  type FileCopyOrg,
  type SyncCopiedFile,
  type SyncFileDeps,
  type SyncFileStore,
} from '../src/modules/sync/SyncFiles.js';
import { toSaveOutcomes } from '../src/core/common/existingRecordMatch.js';
import { keyPrefixesOnce } from '../src/core/common/keyPrefixes.js';
import { readColumnsApart } from '../src/core/common/wideRead.js';
import { ruledRowsWords } from '../src/core/common/rowsSentAlone.js';
import { ProductionGuard } from '../src/core/precheck/ProductionGuard.js';
import { SyncConfigStore } from '../src/modules/sync/SyncConfigStore.js';
import {
  contactPointRuleWords,
  refusedFormsLines,
} from '../src/modules/forge/stages/contactPointForms.js';
import { refusalReadsOf } from '../src/modules/forge/stages/refusalReads.js';
import { nodeSyncIdMap, savedConfigIdMap } from '../src/modules/sync/SyncIdMap.js';
import { idsBesideNames } from '../src/modules/sync/runOrganization.js';
import { earlierCopiesLines } from '../src/modules/sync/earlierRunCopies.js';
import { owedLookupsLines, owesLookups } from '../src/modules/sync/owedLookups.js';
import { elapsedSince } from './elapsedSince.js';
import { valueShown } from './filterFlags.js';
import { cliEarlierRuns } from './syncEarlierRuns.js';
import { orgsOfLine, storeKnowsOrgs, type LeftAside } from './syncStoreOrgs.js';
import { asCountRefusal, countRefusal } from './syncUncounted.js';
import {
  runGoingOnLine,
  runGoingOnRefusal,
  syncRunLockIn,
} from '../src/modules/sync/syncRunLock.js';
import { ownJobsOpen, unreadJobsAmong } from '../src/modules/sync/unansweredCalls.js';
import {
  alreadyLinkedLines,
  alreadyLinkedNotCounted,
  linkedToExistingLines,
} from './syncLinkedLines.js';
import { typeDryRunTarget } from './dryRunTarget.js';
import { statusLeavingRunOpen } from '../src/modules/sync/removalLeftOpen.js';
import { bringBackCounts, bringBackLines } from './removal/bringBackLines.js';
import { otherOrgRefusal } from './removal/otherOrgWords.js';
import { previewRemoval } from './removal/previewRemoval.js';
import { sweepListLeaves, sweepListStaysLine } from './removal/previewStays.js';
import { removalStoppedLine } from './removal/removalStopped.js';
import { earlierRunsBeside, notToldApartLines, writtenAgainLines } from './removal/runsBeside.js';
import {
  subjectOfRunFile,
  subjectOfSummary,
  type RemovalSubject,
  type SummaryOfRun,
} from './removal/runSubject.js';
// Read by Seed's removal and verification too, from here.
export { removalsPathOf, runUserOfRunFile } from './removal/runSubject.js';
import { backupsOfRun } from './removal/backupsOfRun.js';
import { fileConfigStore } from './fileConfigStore.js';
import type { InsertFn, OperationOutcome, UpdateOptions } from '../src/modules/sync/DataSync.js';
import { removalOrg, setBackToDraftOf } from '../src/modules/forge/ForgeRunRemoval.js';
import { datedWrites } from '../src/modules/forge/cloneDates.js';
import { datesIn } from '../src/modules/forge/movedDates.js';
import {
  removalAuditObjects,
  removalStatusWithSweep,
} from '../src/modules/forge/removalOutcome.js';
import { keepDataChange } from '../src/modules/dataops/dataChangesKept.js';
import { heldBeforeTheRun, removeSyncRun } from '../src/modules/sync/SyncRunRemoval.js';
import { withRestoreAudit } from '../src/modules/sync/SyncRunRestore.js';
import {
  duplicateSetsOfRemoval,
  objectsRemovedWithSets,
  seedSweepInput,
  setsRefusedLines,
  statusWithSetsTaken,
} from '../src/modules/seed/seedRunSweep.js';
import { listSweep, sweepParts, type SweepInput } from '../src/modules/forge/ForgeRunSweep.js';
import { withSweepFinds } from '../src/bridge/handlers/removalSweep.js';
import { keepOrgClock } from '../src/modules/sync/clockReadings.js';
import { keepRunUser } from '../src/modules/sync/runUser.js';
import { keepingRelations } from '../src/modules/sync/relationsTaken.js';
import { lookOver } from '../src/core/removal/unlessChanged.js';
import { bringBackSteps, createCallOver } from '../src/modules/sync/relationsMadeAgain.js';
import { countRequests, IDENTITY_REQUESTS } from '../src/core/precheck/orgKindLive.js';
import { readAsLine, readAsOnce } from '../src/core/metadata/readAs.js';
import {
  nodeSyncRunCreations,
  backupIdSchema,
  asMadeAgain,
  LINE_RUN,
  SYNC_FILE_OBJECTS,
  syncMatchFieldsOf,
  syncRemovalPlan,
  syncRestorePlan,
  syncUndeletePlan,
  type SyncCreationRecorder,
  type SyncRunKept,
  type SyncRunRemovalState,
} from '../src/modules/sync/SyncRunCreations.js';
import {
  madeForTheRunBy,
  storeOverwriteBackup,
  syncOverwriteKeeper,
} from '../src/modules/sync/syncOverwrites.js';
import { BackupRecordStore, nodeBackupFiles } from '../src/modules/dataops/BackupRecordStore.js';
import { defaultBackupStoreOf, openBackupStore } from './backupStore.js';
import { maskingsAheadLines } from '../src/modules/dataops/maskingsAhead.js';
import {
  maskingsAheadOfRemoval,
  type RemovalToCome,
} from '../src/modules/sync/removalMaskingsAhead.js';
import { maskingsOfStore } from './maskingsOfStore.js';
import { maskingsSaid } from '../src/modules/dataops/maskingsTold.js';
import { jobsJson } from './jobLines.js';
import { acceptedJobsIn, readJobs, withSettledJobs } from './unreadJobs.js';
import {
  ACCEPT_FLAGS,
  ACCEPT_UNREAD_CALL_HELP,
  acceptCalls,
  acceptedArgsOf,
  refuseUnnamed,
  settlesAtAWordAlone,
  wordAloneEnd,
} from './unreadCalls.js';
import type { AcceptedArgs } from './unreadCalls.js';
import {
  callAfterSweep,
  runWrites,
  sweepInputOfRun,
  inFlightCallJson,
  inFlightCallLine,
  nothingToRemoveLines,
  orgClock,
  restCallUnderWay,
  type InFlightCall,
  type OrgClock,
} from './inFlightCall.js';
import { callSpansOf } from '../src/modules/sync/openWrites.js';
import { writtenElsewhere } from '../src/modules/sync/runWriter.js';
import {
  maskedEncryptedFields,
  viewsEncryptedDataOnce,
} from '../src/modules/sync/encryptedFields.js';
import { loadOrgPair } from './orgPair.js';
import { loadOrg, makeConn } from './sfSession.js';
import { refuseOneOrgTwice } from './oneOrgTwice.js';
import { bothRecorders, memoryCreations, syncWrites, watchingCalls } from './syncRecorders.js';
import { runFileStopOf, type RunFileStop } from './runFileStop.js';
import {
  isProductionTarget,
  readOrgRecord,
  refuseProductionTarget,
  typeTarget,
  type TypedTarget,
} from './targetKind.js';
import { refuseTwoValues, refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { lineRunMode } from './anonymizationSetting.js';
import { CHANGED_RULE_HELP, changedRuleLines } from './removal/keptWords.js';
import {
  configurationToldLines,
  removalRefusal,
  removalSummaryLines,
  restoredLines,
  type ConfigurationTold,
} from './syncRemovalLines.js';
import { settleOwnJobs, unreadJobsLines } from './removal/ownJobsUnread.js';
import { valuesFromJson, valuesFromLines } from './removal/valuesFrom.js';
import {
  configurationUntoldLine,
  copiesBeside,
  maskingsUntoldLines,
  notInStoreLine,
} from './removal/pageRunLines.js';
import { undeletedLines } from './removal/undeletedLines.js';
import { automationNames } from '../src/modules/forge/changedWhileWriting.js';
import { ownOptionWords, relayTakes } from './relayWords.js';
import {
  onStopSignal,
  sayInterrupted,
  stopExitCode,
  type StopSignal,
  heardUntilOver,
  stopCutNothingLine,
  workOverWords,
} from './stopSignals.js';
import { dryRunExit, endWith, FAILED_EXIT, runExitCode } from './exitCodes.js';
import { lostSessionFirst } from './lostSession.js';
import { syncEndLines } from './syncEndLines.js';
import { syncForGoodLines } from './syncForGoodLines.js';
import {
  leftOutOfTheSync,
  objectCountsLine,
  objectErrorLines,
  refusedLinesOf,
} from './syncObjectLines.js';
import {
  RUN_WRITING,
  refusalOfSummary,
  refusedLine,
  refusedRemovalSummary,
  refusedSummaryWords,
  wouldBeRefusedJson,
  wouldBeRefusedLine,
  type RunRefusal,
} from './runRefused.js';
import { realRunWords, sayDryRunVerdict, type DryRunVerdict } from './dryRunVerdict.js';
import { sayPartialRun } from './partialRun.js';
import { askedHelp, missingWords, shortHelp } from './shortHelp.js';
import { undeletableAnswer } from './undeletableAnswer.js';
import {
  FILE_STORAGE_EXCEEDED,
  SyncOrchestrator,
  type SourceRead,
} from '../src/modules/sync/SyncOrchestrator.js';
import { articleReads } from '../src/core/common/articleReads.js';
import { articleSource } from '../src/modules/sync/articleSource.js';
import { sourceRowsOver } from '../src/modules/sync/sourceLookups.js';
import { orgDeltaReads, sourceReadWhere } from '../src/modules/sync/SyncDelta.js';
import { sourceFieldsToRead } from '../src/modules/sync/sourceFieldsToRead.js';
import { DataSync } from '../src/modules/sync/DataSync.js';
import {
  targetWriteFieldsOf,
  type TargetWriteFields,
} from '../src/modules/sync/targetWriteFields.js';
import { ConflictResolver } from '../src/modules/sync/ConflictResolver.js';
import {
  directRelationsCheckLines,
  linkedToThePlatformLines,
} from '../src/modules/sync/directRelations.js';
import { movedWhy } from '../src/modules/sync/syncEmailTasks.js';
import { emailsCheckLines } from '../src/modules/sync/syncLateTies.js';
import { FieldMappingService } from '../src/modules/sync/FieldMapping.js';
import { TransformPipeline } from '../src/modules/sync/TransformPipeline.js';
import { targetLookup } from '../src/modules/sync/SyncSimulation.js';
import { comparedFieldsOf, targetByKey } from '../src/modules/sync/targetByKey.js';
import { readSyncRecordTypes } from '../src/modules/sync/syncRecordTypes.js';
import {
  describeCurrencyReplaced,
  readRunCurrencies,
} from '../src/core/common/recordCurrencies.js';
import {
  readStandardPricebooks,
  STANDARD_PRICEBOOK_MATCHED_NOTE,
} from '../src/modules/sync/syncPrices.js';
import { describeSettledPrices } from '../src/modules/forge/stages/PriceCurrencies.js';
import {
  cannotCopyMessage,
  syncCannotCopy,
  syncExecutePayloadSchema,
} from '../src/bridge/validatePayload.js';
import { BulkDataWriter, syncWriterCalls } from '../src/modules/sync/BulkDataWriter.js';
import { syncLeftReads, syncWrittenOver } from '../src/modules/sync/syncWrittenOver.js';
import { historyLeftLines } from './historyLeftWords.js';
import { BulkApiExecutor } from '../src/core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../src/core/engine/BulkApiManager.js';
import { LOCK_RESENDS_NOT_COUNTED_LINE, lockAgainLines } from '../src/core/engine/lockedRows.js';
import { queryAllPages } from '../src/modules/forge/queryAllPages.js';
import {
  SYNC_READ_CAP_DEFAULT,
  SYNC_READ_CAP_MAX,
  SYNC_READ_CAP_MIN,
  higherBoundReadsMore,
  readCutRemedy,
} from '../src/modules/sync/syncReadCap.js';
import { commandOf, typedWord } from './invocation.js';
import { conflictsSettledLines, simulatedConflictLines } from './syncConflictLines.js';
import { rowsReadFrom } from './orgRows.js';
import { sourceFieldsOf } from './sourceFields.js';
import { matchedLines } from './syncMatchedLines.js';
import { relatedLines } from './syncRelatedLines.js';
import { deltaLine } from './syncDeltaLine.js';
import { MATCH_FLAG, matchKeyLine, matchKeysOfLine } from './syncMatchKeys.js';
import { createOnlyKeptLines } from '../src/modules/sync/createOnlyKept.js';
import { listPricesLeftOutLines } from '../src/core/common/orderLineListPrices.js';
import { pricesAtStandardLines } from '../src/core/common/standardPriceAmounts.js';
import { WHAT_REFUSED_IT } from '../src/core/common/refusedFields.js';
import { pricesLinkedCheckLines } from '../src/modules/sync/pricesHeld.js';
import {
  SFDMU_FLAG,
  SFDMU_HELP,
  readSfdmuExport,
  sfdmuJson,
  sfdmuNoteLines,
  sfdmuOfLine,
  type SfdmuLine,
  type SfdmuRun,
} from './sfdmuExport.js';
import { AUTOPILOT_RUN } from '../src/modules/autopilot/autopilotRuns.js';
import { rulesMetOver } from '../src/modules/autopilot/autopilotValidationRules.js';
import { automationLines } from '../src/modules/forge/TargetAutomationReader.js';
import {
  API_BUDGET_EXCEEDED,
  CHECKPOINT_REFUSED,
  DEFAULT_CONFIRM_ABOVE_RECORDS,
  EMAILS_NOT_ACCEPTED,
  bypassesToAssign,
  deliverabilityLineOf,
  emailsOfLimit,
  formatMB,
  limitsOfOrg,
  readApiBudget,
  readDataStorage,
  readEmailLimits,
  removalStepsAutomationLines,
  removalStepsAutomationRefusal,
  rowBytesOf,
  storageCountedWords,
} from '../src/modules/forge/ForgeRunGate.js';
import { emptyCounts, noteRunBegun, noteRunWritten } from '../src/modules/audit/auditTrail.js';
import { auditRemovalRun, auditSyncRun } from './auditTrail.js';
import {
  observePartOf,
  orgReactionJson,
  orgReactionSaid,
  syncOrgReaction,
} from './orgReactionCli.js';
import { auditOrgReactionOf, orgReactionHelp } from '../src/modules/audit/orgReaction.js';
import { RUN_CANCELLED } from '../src/modules/forge/forgeAudit.js';
import {
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
} from '../src/modules/forge/targetDeliverability.js';
import {
  DELETIONS_NOT_COUNTED_LINE,
  gateSyncWrite,
  measureSyncWrite,
  mutingSyncWriteGate,
  syncGateStops,
  syncRunWrites,
  takeSyncCheckpoint,
  unwritableRefusal,
  type SyncGateAnswer,
  type SyncGateStop,
  type SyncWriteGate,
  type SyncWriteMeasures,
} from '../src/modules/sync/SyncRunGate.js';
import {
  dryRunMuteOf,
  isMuteRefusedError,
  muteForRun,
  muteLines,
  muteOrgOf,
  type HeldMute,
  type RunMute,
} from '../src/modules/forge/AutomationMuteLease.js';
import { removalStepsWithSweep, removalStepsWrites, type MutedAutomation } from '@sandforge/shared';
import { SyncRunRefused } from '../src/modules/sync/SyncRunFailure.js';
import {
  SWEEP_CLASS_FLAGS,
  automationHeldLines,
  commandSweepTies,
  journalDirOf,
  otherRunsOf,
  recordTypeGivenLines,
  sweepClassArgsOf,
  sweepClassOptions,
  sweepLines,
  sweepListingLines,
  sweepOrgOf,
  sweepOptionWords,
  sweepPartsOptions,
  sweepUnsaid,
  syncRunSpanOf,
  targetAutomationReader,
  type SweepClassArgs,
} from './sandforge-clone.js';
import {
  CHECKPOINT_FIRST_FLAGS,
  checkpointEstimateLines,
  checkpointFirstArgs,
  checkpointFirstHelp,
  checkpointOrgOf,
  checkpointRefusedWords,
  checkpointStopWords,
  checkpointTakenLines,
  commandCheckpoints,
  settleCommandCheckpoint,
  type CommandCheckpointAsk,
} from './beforeRunCheckpoint.js';
import { runFileOf } from './runFileOf.js';
import { saidLine, saidLines, saidThrown } from './saidLine.js';
import {
  ACCEPT_STAGING,
  REMOVAL_STAGING_HELP,
  removalStop,
  runStagingHelp,
  runStagingStop,
  stagingArgsOf,
  type StagingArgs,
} from './stagingGate.js';
import { ACCEPT_UNREAD_CLASSIFICATION } from '../src/core/precheck/unreadClassification.js';
import {
  ACCEPT_UNREAD_CLASSIFICATION_HELP,
  acceptUnreadClassificationOf,
  acceptingUnread,
  type AcceptUnreadClassificationArgs,
} from './acceptUnreadClassification.js';
import { guardedOperationOf } from '../src/modules/sync/guardedOperation.js';
import { holdOutputWhole } from './wholeOutput.js';
import {
  FILES_AS_IS_FLAG,
  SALT_FILE_FLAG,
  readSyncSalt,
  copiedAsHeldBetween,
  copiedAsHeldLine,
  syncAnonymizationJson,
  syncAnonymizeLine,
  syncCopiedAsHeldLines,
} from './syncAnonymize.js';
import { FROZEN_SALT_ENV_VAR } from '../src/modules/frozendataset/DeterministicPseudonymizer.js';
import { commandLineSaltKeeper } from '../src/modules/frozendataset/FrozenSalt.js';
import { toolingReadOf } from '../src/core/precheck/readOrgClassification.js';
import { keysAsReadLines, keysToLeaveLines } from '../src/modules/sync/keysAsRead.js';
import { syncNamesOf } from '../src/modules/sync/syncNames.js';
import { textsOwedSaid } from '../src/modules/sync/textsOwed.js';
import {
  syncAnonymizationLines,
  syncAnonymizationOf,
  syncAnonymizes,
} from '../src/modules/sync/syncAnonymization.js';
import { withUpsertsLookedFor } from '../src/modules/sync/upsertsMadeAnew.js';

/** What else a sync asks before in a sandbox marked Staging, in its help. */
const DELETIONS_STAGED =
  '                         or a delta configuration that carries the deletions of\n' +
  '                         the source, whatever it finds of them,';

const HELP = `sandforge sync — run a Sync between two orgs, without the editor.

Examples (SRC and DEV stand for the sf aliases of your orgs):
  pnpm exec tsx packages/extension/cli/sandforge-sync.ts --source SRC --target DEV --object Account --object Contact --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-sync.ts --source SRC --target DEV --object Account --object Contact --json > sync-run.json
  pnpm exec tsx packages/extension/cli/sandforge-sync.ts --remove sync-run.json --target DEV

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-sync.ts \\
    --source <alias> --target <alias> --object <ApiName> [options]

Required:
  --source <alias>       sf CLI alias of the source org
  --target <alias>       sf CLI alias of the target org
  --object <ApiName>     object to sync; repeat for more. The run writes the
                         parents their lookups name first, and keeps the
                         order given otherwise.
                         Append ":<Field>" to match on an external Id, which
                         turns that object's operation into an upsert.

Options:
  --match <Object>=<Field>[,<Field>...]
                         find the target's records of an object given with
                         --object by one to five of its fields, when the
                         orgs share no ids and the target has no External ID
                         (repeatable, one per object): the target is read by
                         them before the write, a record found is updated,
                         one found by none is created, unless --operation
                         update, which creates none; a key two target
                         records or two rows hold is refused, and the fields
                         are written as read. A person account is matched on
                         PersonEmail, or on LastName,FirstName, never on
                         Name, which Salesforce computes: give those a line
                         of their own, with --where
                         "Account=IsPersonAccount = true". The run and the
                         dry run print "matched on ..." per object, and
                         --json gives matchKey under each object. Not with
                         --object <Object>:<Field>
  --operation <op>       insert | upsert | update       (default: insert)
                         Per-object ":<Field>" wins over this.
  --where <obj=clause>   SOQL WHERE for one object (repeatable)
                         e.g. --where "Account=BillingCountry = 'France'"
  --batch-size <n>       records per write call            (default: 200)
  --dry-run              simulate: read both orgs and say what the run
                         would insert, update, skip or refuse, writing
                         nothing                           (default: off)
  --max-records-per-object <n>
                         the most records of one object the run reads, from
                         1 to 50000; an object with more is read up to it, and
                         the run says so on stderr and under readCut with
                         --json, and ends partial      (default: 50000)
  --files                copy the files of the records each object writes:
                         Salesforce Files and legacy attachments, 10 MB each
                         and 100 MB a run at most unless --max-file-mb and
                         --max-run-mb say otherwise, as a configuration that
                         copies files does. The command keeps no record of
                         the files it copied: run again, it copies them
                         again                             (default: off)
  --max-file-mb <n>      with --files, the largest file copied, from 1 to 35;
                         a larger one is left out and counted (default: 10)
  --max-run-mb <n>       with --files, the most a run copies, from 1 to 2000;
                         the files past it are left out and counted
                                                           (default: 100)
  --files-as-is          with --files, accept that the files are copied as
                         the source holds them, content and name: a file
                         cannot be anonymized, and a run that anonymizes its
                         records is refused without it, exit 1
                         (FILES_NOT_ACCEPTED), nothing read or written, its
                         dry run too                       (default: off)
  --keep-contact-points  write emails and phone numbers as read. Without
                         it, as in the panel, every address is written
                         under .invalid and every phone number as a
                         fictional one                     (default: off)
  --anonymize-everything anonymize what SandForge recognizes as personal in
                         the rows before they are written: names, emails,
                         phone numbers, addresses, birthdates, websites, the
                         fields the source classifies, and, in the texts,
                         emails, phone numbers and the full names the run's
                         records hold; a field it does not recognize, the
                         field the write matches on, and one the target holds
                         unique that its name alone tells, such as a social
                         security number or a whole name, stay as read. The
                         last two are named before the run writes and after,
                         or once, on stderr, with --json. The same value gets
                         the same pseudonym on every object and every run with
                         the same salt.
                         ${ANONYMIZATION_ENV}=everything does the
                         same, and a configuration's anonymize (true or
                         false) wins over both; a value of the variable other
                         than everything and standard is refused, exit 2; --json
                         says anonymizationMode, anonymized and anonymizedFields
                         or, of a run that does not anonymize, the personal
                         fields it copies, under personalFieldsCopied
  ${SALT_FILE_FLAG} <file>     the file holding the salt the pseudonyms are keyed
                         by, the one Frozen reads, when ${FROZEN_SALT_ENV_VAR}
                         is not set. Neither given, a run that anonymizes
                         draws one for itself, and says so: the next run
                         gives the same values other pseudonyms
  --json                 emit the run summary as JSON      (default: off)
                         Saved to a file, it is what --remove reads to
                         undo the run: it names what the run created.
                         The run's file does too, whatever becomes of the
                         run (see SANDFORGE_JOURNAL_DIR). A dry run's names
                         under wouldBeRefused what a real run would be
                         refused for, the code of each under
                         wouldBeRefusedCodes, as its line names it. A real
                         run refused before its first write prints
                         "refused": {"code", "message"} instead, the code its
                         line names: refused (CODE): ..., each other reason
                         of its gate under "alsoRefused", on a line of its own.
                         What refuses a real run before its gate — its
                         files refused or past the file storage left, what
                         earlier runs copied unread — a dry run names there
                         too. It exits 1 as soon as a real run would be
                         refused, and when an error a read met stopped it.
  --fail-on-partial      exit 3, not 0, when the run wrote some records and
                         the target refused others, or read an object up to
                         --max-records-per-object, a dry run's read
                         included                         (default: off)
  --mute-automation      mute the target's automation for the run through
                         its own bypass: assign the user the run writes as,
                         for the run alone, the permission sets holding the
                         custom permissions its flows, processes and
                         workflow rules test to stay quiet, and take them
                         back as it ends; what no bypass keeps quiet still
                         runs, and is named. Refused on a production org and
                         for a user who cannot assign permission sets, exit
                         1; with --dry-run, says what would be muted and
                         assigns nothing                   (default: off)
  --accept-emails        write although the target delivers the emails its
                         flows, processes and workflow rules send as the run
                         writes (Setup > Deliverability: All email), or would
                         not say whether it does. Read only when something
                         that still runs sends one, with one line of
                         anonymous Apex that sends nothing; without the flag
                         the run is refused, exit 1 (EMAILS_NOT_ACCEPTED),
                         nothing written. On System email only or No access
                         it is not needed. --mute-automation keeps quiet what
                         tests the org's bypass; what an Apex trigger sends is
                         read nowhere                      (default: off)
${ACCEPT_UNREAD_CLASSIFICATION_HELP}${runStagingHelp(DELETIONS_STAGED)}${checkpointFirstHelp({ run: 'the run', simulation: '--dry-run' })}
  --help                 this text

Run a saved configuration:
  pnpm exec tsx packages/extension/cli/sandforge-sync.ts \\
    --config-file <config.json> --store <dir> --source <alias> --target <alias> \\
    [--dry-run] [--json]

  --config-file <file>   a Sync configuration as the panel saves one, checked
                         as the panel checks it: its objects, filters,
                         mappings, add-ons, mode, and whether it copies files.
                         It runs between the two orgs given, whatever orgs it
                         names. In delta mode, each object reads only what the
                         source changed since its last good run. A transform
                         rule that names no field is refused before any org is
                         reached, exit 1: it would change every field of every
                         record. A file that cannot be read, or that these
                         checks refuse, is refused before any org is reached,
                         exit 2.
  --store <dir>          where the configuration is kept between runs, with
                         its watermarks, the files it copied and which record
                         of the target each source record it wrote became, as
                         the panel keeps them beside it: give every run of it
                         the same directory, and --remove too. A later run
                         points a lookup at the copy an earlier run wrote.
  --object, --where, --operation, --batch-size, --files, --max-file-mb,
  --max-run-mb, --files-as-is and --keep-contact-points come from the file
  (files, files.acceptedAsIs, keepContactPoints), and are refused with it. A legacy attachment the source changed since it was copied is
  replaced, its earlier copy deleted, on a sandbox or a Developer Edition org,
  as in the panel; a production org keeps the copy.

${SFDMU_HELP}
Delete what a run created:
  pnpm exec tsx packages/extension/cli/sandforge-sync.ts \\
    --remove <summary.json | run file | run id> --target <alias> [--preview]
    [--include-changed] [--accept-automation] [--accept-staging] [--store <dir>]
    [--sweep | --sweep-list] [--sweep-late] [--sweep-untied] [--json]

  --remove <file | id>   the summary a run printed with --json, saved to a
                         file; or the run's file, which it names as it
                         begins, or its run id. Deletes from the target what
                         the run created: the records it inserted, or
                         upserted where the target held none, the last object
                         written first, into the target's recycle bin. Before
                         that, gives the records it wrote over — an update,
                         an upsert that found the record — the values they
                         held before the run, of the fields it wrote, which
                         the run kept first in the backups folder beside the
                         one its file is in — VS Code's own, for a run of
                         the Sync page —, or in <dir>/backups (below); one
                         changed since the run stays as it is unless
                         --include-changed. First of all, what a delta run
                         deleted as the source had is brought back from the
                         target's recycle bin, while it is there, but for
                         what went before a record it hangs from or names,
                         deleted too, which Salesforce brings back no more:
                         counted apart. A relation of a contact to another
                         account is then made again, under a new Id. A run
                         another process still writes is refused, exit 1.
                         From its file, a run killed,
                         stopped or ended by an error is undone too: a Bulk
                         API job it had under way, which ran on in the
                         target, is read back by its id first, and its
                         records deleted with the rest. A REST call it had under
                         way is said, its records not in the file, and with
                         --json named under inFlightCall, until --sweep-list
                         or --sweep finds nothing of it left in its window. An
                         upsert of records the target held, each in the file,
                         is named only once one of them is gone ("gone"): the
                         org may have made it anew. A job not read back is
                         named under jobsUnanswered, one the org cannot be
                         asked about under unreadJobs too, by its id, until
                         --accept-unread-job settles it.
  --target <alias>       the org the run wrote to, and no other. It must be a
                         sandbox or a Developer Edition org; elsewhere,
                         --accept-unread-call and --accept-unread-job alone
                         settle at your word, nothing of the run undone.
  --preview              say what the removal would do, and do nothing: what it
                         brings back from the recycle bin, at most — which of
                         those left the bin is not read —, what the run
                         deleted that Salesforce brings back no more, what it
                         wrote over that it gives back, and what it leaves as
                         someone changed it, how many of them come back in
                         clear behind a masking left stopped on the target,
                         per object the records it would delete, keep as
                         changed since and who changed them, keep for records
                         that stay and hang from them, find gone, or leave
                         for the user may not delete them, what the
                         target runs as it writes, and what a removal would
                         be refused for (refusalCodes with --json). It writes
                         nothing and asks nothing; exit 1 as soon as the
                         removal would be refused, 3 when it would leave
                         records, or would not give or bring some back, its
                         last line saying how many and why, while the org may
                         still delete or write records for the run ("underway"
                         and "retryAt" with --json), or while a call of the run
                         would stay named after it ("inFlightCall", with --sweep
                         judged by what its sweep would leave), 0 when nothing
                         would stay
  --include-changed      delete also the records changed since the run, or by
                         someone else while it was still writing or while
                         the removal goes, which are kept otherwise, and give
                         back their values from before the run to the records
                         it wrote over that were changed so
${CHANGED_RULE_HELP}
  --accept-automation    undo the run although the target runs flows, Apex
                         triggers, processes or workflow rules as the removal
                         brings records back from the recycle bin, gives them
                         their values back, sets them back to Draft or
                         deletes them, those --sweep deletes included, or
                         could not say what it runs. Each is named before
                         anything is written; without the flag the removal
                         then writes nothing, exit 1            (default: off)
  --mute-automation      mute the target's automation for the removal through
                         its own bypass, as for a run; what no bypass keeps
                         quiet still needs --accept-automation (default: off)
  --store <dir>          for a run of a saved configuration: its store, which
                         the removal tells what it deleted, so that the next
                         delta run reads those objects whole and copies the
                         files it deleted again
  --sweep                before the run's records, delete too what the
                         target's automation made for the run, that the run did
                         not write: what the run's user created under the
                         records it created or wrote over, what they point
                         at, or what hangs from those, three links at most, at
                         most a minute after the record it is tied to — in the
                         objects whose records it created and their children,
                         tasks, events, feed, email messages, notes, case
                         comments, and the objects the target's flows create.
                         What a record of the run points at by a lookup the
                         org refuses the delete for is deleted once that record
                         is. The window runs from a second before the run's
                         first write — its first call, an update before
                         anything was created included, which the summary dates
                         by this machine's clock, read on the org's — to a
                         minute after its last write: the last record it
                         created, read back from the org, or a later call, an
                         update included, as the summary dates it. Listed and
                         kept: what is tied to the run but came later, up to 15
                         minutes, or as the org's Automated Process user; and
                         what the run's user created in the window tied to
                         nothing of the run. What anyone changed more than 2 s
                         after the run's last write, and after its own
                         creation, stays — the run's user and its automation
                         too — unless --include-changed, and the sweep then
                         ends partial, exit 3; a change made before the run's
                         last write reads as unchanged     (default: off)
  --sweep-late           with --sweep, delete too what it lists as made late;
                         with --sweep-list, say what it would delete; refused
                         when a run whose records nothing names (Autopilot,
                         Frozen, a restore, a rewind, a replay, any run of
                         the extension) wrote by then
  --sweep-untied         with --sweep, delete too what it lists as tied to
                         nothing of the run; with --sweep-list, say what it
                         would delete; refused when another run of this
                         machine wrote to the target in the window, or when
                         that user created records in the window on objects
                         people fill by hand (hand work, likely)
  --sweep-list           list what --sweep would delete, per object with a few
                         names and how many it ties to the run, and delete
                         nothing, the run's records included; exit 3, as a
                         refused --sweep, when it says the sweep is refused.
                         It, or --sweep, settles a call the run stopped during
                         once nothing of it is left, never within ten minutes
                         of the call, which the org may still be running
                         ("inFlightCall": {"retryAt"}, the time to ask again).
                         What a sweep leaves: what another user created; what
                         is tied to nothing, unless --sweep-untied; what came
                         more than 15 minutes after its record, or after the
                         removal began; what anyone changed after the run's
                         last write, the run's own user included, unless
                         --include-changed; what the automation changed
                         rather than created; what left the org; and what the
                         panel or another machine wrote
  --leave-undeletable    delete the rest when the user the removal runs as may
                         not delete the records of some objects of the run,
                         leaving those with what they hang from; without it the
                         removal stops before its first delete and names
                         them                             (default: off)
  --accept-unread-job <id>  settle a job of the run the org can no longer be
                         asked about, at the removal once --sweep-list showed
                         nothing of it, never with --sweep-list; refused
                         (UNREAD_JOB_NOT_ENDED, exit 1) before the time it is
                         priced to end. Of a job that deleted records of the
                         target, or wrote them over, which "unreadJobs" of
                         --json names: brings back or gives back, that time,
                         what waited for it. Repeated for each job.
${ACCEPT_UNREAD_CALL_HELP}${REMOVAL_STAGING_HELP}  --json                 print the removal as JSON; refused before its first
                         write, "refused": {"code", "message"}, the code its
                         line names: refused (CODE): ... — a production org
                         (PRODUCTION_TARGET), what fires as it writes
                         (AUTOMATION_NOT_ACCEPTED), its mute (MUTE_PRODUCTION,
                         MUTE_NO_RIGHT, MUTE_FAILED), objects its user may not
                         delete (UNDELETABLE_NOT_LEFT), an org that is not the
                         one the run wrote to (OTHER_ORG), a run still writing
                         (RUN_WRITING)

  What the removal left on the run's records is kept beside the summary, in
  <summary>.removals.json, or beside the run's file, in <run id>.removal.json,
  and the next --remove of the same summary or file reads it.

Verify what a run wrote:
  pnpm exec tsx packages/extension/cli/sandforge-sync.ts \\
    --verify <summary.json | run file | run id> --target <alias>
    [--source <alias>] [--store <dir>] [--sfdmu <export.json>]
    [--keep-contact-points] [--json]

  --verify <file | id>   the summary a run printed with --json, or its file, or
                         its run id, as --remove takes them. Reads back from the
                         target, once it has settled, what the run created and
                         what it wrote over, less what a removal deleted or
                         gave back: each record there, in the recycle bin, or out of
                         sight; on a sample of each object, its lookups against
                         the source records the run's file names, and its
                         fields against them put through the run's mappings,
                         transformations and add-ons, which names, with how
                         many records, each field the target holds otherwise —
                         rewritten by its automation as the run wrote it; the
                         records changed since the run; what the run's user
                         created besides in its window; and, in every record,
                         the email addresses and phone numbers someone can be
                         reached at. Writes nothing. Exit 0 verified, 3
                         partial — a record not there, a lookup that does not
                         hold, a part that could not be checked, more records
                         created by the run's user during the run than the run
                         wrote, a contact point someone can be reached at —, 4
                         unstable: no two readings agreed
  --target <alias>       the org the run wrote to, and no other
  --source <alias>       the org it read from, when not the one it names
  --store <dir>          for a run of a saved configuration: its store, which
                         keeps its mappings and its pairs
  --sfdmu <export.json>  for a run of an SFDMU export: the export, which holds
                         its mappings and the fields it writes
  --keep-contact-points  the run kept the emails and phone numbers as read:
                         those someone can be reached at are expected. A
                         summary that says so, or a saved configuration, needs
                         no flag
  --json                 print the verification as JSON

Environment:
  SANDFORGE_JOURNAL_DIR=<dir>
                         where every run that writes keeps its file, in
                         <dir>/sync-runs/<run id>.ndjson (default: ~/.sandforge),
                         said as it begins: what it created, its calls as
                         they went and answered, a Bulk API job's id once the
                         org opened it, and how it ended. Ids and dates only.
                         Each call that creates goes once its line is
                         written: a line the disk refuses stops the run
                         before that call (RUN_FILE_UNWRITTEN), partial —
                         a failure when nothing was written for certain —,
                         said under result.stopped with --json; refused
                         when no call had gone.
                         What a run writes over — an update, an upsert that
                         finds the record — is read from the target first and
                         kept in <dir>/backups, readable by you alone, as
                         sandforge backup keeps a snapshot: the values the
                         records held, of the fields the run writes, which
                         --remove gives back. A call whose values cannot be
                         kept is not sent, its rows refused with why.

Before its first write, a run counts the records it writes under each filter,
and is refused, with nothing written, when they would take more data storage
than the target has left, or make the target's automation send more emails
than it has left today; --dry-run says what it would meet. A run of a saved
configuration leaves as they are the records an earlier run of it copied that
are still in the target, and inserts the others; one that inserts what an
earlier run of it left part way is refused (SYNC_EARLIER_RUN_OPEN), and one
started while another run of it goes on, sharing its --store, is too
(SYNC_ALREADY_RUNNING). So is an upsert on a field an earlier run into the
org anonymized or left out, or an email or phone it made unreachable, whose
copies it would write again (SYNC_KEY_ANONYMIZED).

${orgReactionHelp()}

Exit codes: 0 the run finished, some of its records refused included (read
the summary for per-object failures), or the removal deleted every record it set
out to, or --verify found what the run wrote as it wrote it; 1 the run or
the removal could not be started, either was refused
before it wrote anything — a production target among the reasons; for the
run, more data storage than the target has left, more emails or API requests
than it has left today, emails it delivers without --accept-emails
(EMAILS_NOT_ACCEPTED), a sandbox marked Staging without --accept-staging
(STAGING_UNCONFIRMED), a run that anonymizes objects whose classification the
source org did not give (CLASSIFICATION_UNREAD), a checkpoint asked first
refused or not taken (CHECKPOINT_REFUSED), files it may not copy (FILES_NOT_ACCEPTED,
FILE_STORAGE_EXCEEDED, ...), a count of its records that failed
(SYNC_COUNT_UNREAD) — a dry run that says the run would be refused,
or that an error a read met stopped, and a preview that says the removal
would be, too; a run's file the disk would not take before any call went
(RUN_FILE_UNWRITTEN), which a dry run, writing no file, never meets; for
the removal, what the target runs as it writes, or its Staging mark, not
accepted — or the run produced only failures, or its
file stopped it before it wrote anything for certain (RUN_FILE_UNWRITTEN), or it
stopped on an error (its file keeps what it created), or --verify could not
read an org; 2 a bad command line, a --config-file that cannot be read or
holds no configuration a run takes (its refusal names where: a match key beside
an External ID, say), or a summary or a file --remove or --verify cannot read a
run from; 3 the removal left records of the run in the target, or a call it
stopped during unsettled or a Bulk API job of it unanswered, or its sweep was
refused or did not delete all it was asked to (a --sweep-untied refused
included), or its preview, or --sweep-list, says it would end so, the org
maybe still running a call of the run, or the run was partial — records refused, or an object read up to
--max-records-per-object, a dry run's read among them — and --fail-on-partial
was given, or --verify found the run partial; 4 --verify found no two readings
that agreed; 130 a Ctrl-C stopped the run, 143 a SIGTERM (a CI job cancelled or
timed out), 129 a SIGHUP: its file keeps what it created. A stop that comes once its
last record is in cuts nothing: it ends with the code of its work. A removal one stops
exits 3, and says last what is left and the line that deletes it.
`;

/** One object to sync, as the command line describes it. */
interface ObjectSpec {
  objectApiName: string;
  externalIdField?: string;
  /** The fields it is matched on in the target (`--match`). */
  matchKey?: string[];
}

/** Everything the command line settled. */
interface CliArgs extends StagingArgs, AcceptUnreadClassificationArgs {
  source: string;
  target: string;
  /**
   * The mode `--anonymize-everything` or `SANDFORGE_ANONYMIZATION` asks for:
   * in `everything`, the run anonymizes every personal field, unless its
   * configuration says `anonymize: false`.
   */
  anonymizationMode: RunAnonymizationMode;
  /** The file holding the salt of the pseudonyms (`--salt-file`). */
  saltFile?: string;
  objects: ObjectSpec[];
  operation: 'insert' | 'upsert' | 'update';
  where: Record<string, string>;
  batchSize: number;
  dryRun: boolean;
  /** Copy the files of the records each object writes. */
  files: boolean;
  /** With `files`: the largest file copied, in MB (`--max-file-mb`). undefined = the panel's 10. */
  maxFileMB?: number;
  /** With `files`: the most a run copies, in MB (`--max-run-mb`). undefined = the panel's 100. */
  maxRunMB?: number;
  /**
   * With `files`: the files accepted as they are (`--files-as-is`), which a
   * run that anonymizes its records is refused without: a file cannot be.
   */
  filesAsIs?: true;
  /**
   * The most records of one object the run reads (`--max-records-per-object`),
   * from 1 to {@link SYNC_READ_CAP_MAX}: past it the object is read in part,
   * said on stderr and under `readCut`, and the run ends partial.
   */
  maxRecordsPerObject: number;
  /** Write emails and phone numbers as read rather than neutralized. */
  keepContactPoints: boolean;
  json: boolean;
  /** Exit 3, not 0, when the run wrote some records and the target refused others. */
  failOnPartial: boolean;
  /** Mute the target's automation for the run, through its own bypass (`--mute-automation`). */
  muteAutomation: boolean;
  /**
   * Write although the target delivers the emails of what still runs, or
   * would not say whether it does (`--accept-emails`).
   */
  acceptEmails: boolean;
  /**
   * Take a checkpoint of what the run writes before its first write
   * (`--checkpoint-first`): the days it is kept and the objects left out of
   * it. undefined = none.
   */
  checkpointFirst?: RunCheckpointRequest;
  /** A saved configuration to run instead of the objects of the line. */
  configFile?: string;
  /** Where that configuration is kept between runs. */
  store?: string;
  /** An SFDMU export to run instead of the objects of the line (`--sfdmu`). */
  sfdmu?: SfdmuLine;
}

/** The flags whose settings a saved configuration carries itself. */
const CONFIG_FILE_SETTINGS: readonly string[] = [
  '--object',
  SFDMU_FLAG,
  MATCH_FLAG,
  '--where',
  '--operation',
  '--batch-size',
  '--files',
  '--max-file-mb',
  '--max-run-mb',
  '--keep-contact-points',
  FILES_AS_IS_FLAG,
];

/** SObject API name — letter-prefixed, alphanumeric and underscore. */
const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/**
 * The refusals of a run's gate a dry run's `wouldBeRefused` says in words of
 * its own: an object the target takes none of, the checkpoint asked first,
 * the emails the target delivers.
 */
const SAID_APART: ReadonlySet<string> = new Set([
  'SYNC_TARGET_UNWRITABLE',
  CHECKPOINT_REFUSED,
  EMAILS_NOT_ACCEPTED,
]);

/** What the line of a run reads; a removal's reads its own (`REMOVE_FLAGS`). */
const RUN_FLAGS: CommandFlags = {
  switches: [
    '--dry-run',
    '--files',
    FILES_AS_IS_FLAG,
    '--keep-contact-points',
    '--json',
    '--fail-on-partial',
    '--mute-automation',
    '--accept-emails',
    ACCEPT_STAGING,
    ANONYMIZE_EVERYTHING_FLAG,
    ...CHECKPOINT_FIRST_FLAGS.switches,
  ],
  values: [
    '--source',
    '--target',
    '--object',
    MATCH_FLAG,
    '--operation',
    '--where',
    '--batch-size',
    '--max-records-per-object',
    '--max-file-mb',
    '--max-run-mb',
    '--config-file',
    '--store',
    SFDMU_FLAG,
    SALT_FILE_FLAG,
    ACCEPT_UNREAD_CLASSIFICATION,
    ...CHECKPOINT_FIRST_FLAGS.values,
  ],
};

/**
 * A whole number the line gives a flag, within its bounds, or the line is
 * refused, exit 2, before any org is reached; `fallback` when not given.
 */
function boundedFlag(
  given: string | undefined,
  flag: string,
  bounds: { min: number; max: number },
  fallback: number,
): number;
function boundedFlag(
  given: string | undefined,
  flag: string,
  bounds: { min: number; max: number },
): number | undefined;
function boundedFlag(
  given: string | undefined,
  flag: string,
  bounds: { min: number; max: number },
  fallback?: number,
): number | undefined {
  if (given === undefined) return fallback;
  const value = Number(given);
  if (!/^\d+$/.test(given) || value < bounds.min || value > bounds.max) {
    process.stderr.write(
      `${flag} takes a whole number from ${bounds.min} to ${bounds.max}, not "${given}".\n`,
    );
    process.exit(2);
  }
  return value;
}

/**
 * Read the command line, or explain why it cannot be read.
 *
 * @param env - The environment, for {@link ANONYMIZATION_ENV}.
 */
export function parseArgs(
  argv: string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): CliArgs {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(askedHelp(args, HELP, 'sync'));
    process.exit(0);
  }
  // `--dry-run=true` or `--dryrun` dropped without a word ran for real.
  refuseUnreadArguments(args, RUN_FLAGS);
  const get = (flag: string, fallback?: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 && at + 1 < args.length ? args[at + 1] : fallback;
  };
  const collect = (flag: string): string[] => {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === flag && i + 1 < args.length) out.push(args[i + 1]);
    }
    return out;
  };
  const has = (flag: string): boolean => args.includes(flag);
  // A checkpoint of what the run writes, taken before its first write; with
  // --dry-run, said and not taken.
  const checkpointFirst = checkpointFirstArgs(args);
  const asked = checkpointFirst !== undefined ? { checkpointFirst } : {};
  // The bound of every read of the run, from the line or the default: the
  // panel's setting, sandforge.sync.maxRecordsPerObject.
  const maxRecordsPerObject = boundedFlag(
    get('--max-records-per-object'),
    '--max-records-per-object',
    { min: SYNC_READ_CAP_MIN, max: SYNC_READ_CAP_MAX },
    SYNC_READ_CAP_DEFAULT,
  );

  const source = get('--source');
  const target = get('--target');
  // The salt of the pseudonyms of a run that anonymizes, read as Frozen reads it.
  const saltFile = get(SALT_FILE_FLAG);
  const salted = {
    ...(saltFile !== undefined ? { saltFile } : {}),
    ...acceptUnreadClassificationOf(args),
  };

  if (has('--config-file')) {
    const configFile = get('--config-file');
    const store = get('--store');
    if (!configFile || !store || !source || !target) {
      process.stderr.write(
        '--config-file wants the file, --store <dir> where it is kept between runs, ' +
          '--source and --target. Run with --help.\n',
      );
      process.exit(2);
    }
    const given = CONFIG_FILE_SETTINGS.filter(has);
    if (given.length > 0) {
      process.stderr.write(
        `--config-file takes its objects, filters and files from the file: ${given.join(', ')} ` +
          'cannot be given with it.\n',
      );
      process.exit(2);
    }
    return {
      source,
      target,
      objects: [],
      operation: 'insert',
      where: {},
      batchSize: 200,
      dryRun: has('--dry-run'),
      files: false,
      maxRecordsPerObject,
      keepContactPoints: false,
      anonymizationMode: lineRunMode(has(ANONYMIZE_EVERYTHING_FLAG), env),
      ...salted,
      json: has('--json'),
      failOnPartial: has('--fail-on-partial'),
      muteAutomation: has('--mute-automation'),
      acceptEmails: has('--accept-emails'),
      ...stagingArgsOf(args),
      ...asked,
      configFile,
      store,
    };
  }
  // An export brings its own objects, read once the line is.
  const matches = collect(MATCH_FLAG);
  const sfdmu = sfdmuOfLine({ paths: collect(SFDMU_FLAG), match: matches, source, target, has });
  if (sfdmu && 'refusal' in sfdmu) {
    process.stderr.write(`${saidLine(sfdmu.refusal)}\n`);
    process.exit(2);
  }
  if (has('--store')) {
    process.stderr.write(
      '--store keeps a saved configuration between runs: give it with --config-file.\n',
    );
    process.exit(2);
  }

  const rawObjects = collect('--object');
  if (!source || !target || (rawObjects.length === 0 && !sfdmu)) {
    const short = (): string => shortHelp(HELP, 'sync');
    const json = args.includes('--json');
    process.stderr.write(missingWords('Missing --source, --target or --object.', short, json));
    process.exit(2);
  }

  const objects: ObjectSpec[] = rawObjects.map((raw) => {
    const [objectApiName, externalIdField] = raw.split(':');
    if (!API_NAME_RE.test(objectApiName)) {
      process.stderr.write(`Not an SObject API name: "${objectApiName}"\n`);
      process.exit(2);
    }
    // The panel's boundary: the command took User, a history or a file
    // object as it took any other.
    if (syncCannotCopy(objectApiName)) {
      process.stderr.write(`${saidLine(cannotCopyMessage(objectApiName, 'give --files'))}\n`);
      process.exit(2);
    }
    if (externalIdField !== undefined && !API_NAME_RE.test(externalIdField)) {
      process.stderr.write(`Not a field API name: "${externalIdField}"\n`);
      process.exit(2);
    }
    return { objectApiName, externalIdField };
  });

  const operationRaw = get('--operation', 'insert') ?? 'insert';
  if (operationRaw !== 'insert' && operationRaw !== 'upsert' && operationRaw !== 'update') {
    process.stderr.write(`--operation takes insert, upsert or update, not "${operationRaw}".\n`);
    process.exit(2);
  }
  // The fields an object is matched on in the target: see `matchKeysOfLine`.
  const matched = matchKeysOfLine(sfdmu ? [] : matches, objects, operationRaw);
  if ('refusal' in matched) {
    process.stderr.write(`${saidLine(matched.refusal)}\n`);
    process.exit(2);
  }
  for (const spec of objects) {
    const key = matched.keys.get(spec.objectApiName);
    if (key) spec.matchKey = key;
  }

  const where: Record<string, string> = {};
  for (const pair of collect('--where')) {
    const at = pair.indexOf('=');
    // The name has to be one, or a bare clause like "Name = 'A'" reads as a
    // filter on an object called "Name " and is quietly applied to nothing.
    const objectApiName = at > 0 ? pair.slice(0, at) : '';
    if (!API_NAME_RE.test(objectApiName)) {
      process.stderr.write(
        `--where wants "Object=clause", not "${valueShown('--where', pair)}".\n`,
      );
      process.exit(2);
    }
    where[objectApiName] = pair.slice(at + 1);
  }

  const batchRaw = get('--batch-size', '200') ?? '200';
  const batchSize = Number(batchRaw);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
    process.stderr.write('--batch-size takes a whole number between 1 and 10000.\n');
    process.exit(2);
  }

  // The two caps of a run that copies files, as the panel's configuration
  // sets them: the command copied 10 MB a file and 100 MB a run, whatever
  // the files.
  if (!has('--files') && (has('--max-file-mb') || has('--max-run-mb'))) {
    process.stderr.write('--max-file-mb and --max-run-mb go with --files.\n');
    process.exit(2);
  }
  if (!has('--files') && has(FILES_AS_IS_FLAG)) {
    process.stderr.write(`${FILES_AS_IS_FLAG} goes with --files.\n`);
    process.exit(2);
  }
  const maxFileMB = boundedFlag(get('--max-file-mb'), '--max-file-mb', {
    min: 1,
    max: FILE_COPY_CEILING_MB,
  });
  const maxRunMB = boundedFlag(get('--max-run-mb'), '--max-run-mb', {
    min: 1,
    max: SYNC_FILES_MAX_RUN_MB,
  });

  return {
    source,
    target,
    objects,
    operation: operationRaw,
    where,
    batchSize,
    dryRun: has('--dry-run'),
    files: has('--files'),
    ...(maxFileMB !== undefined ? { maxFileMB } : {}),
    ...(maxRunMB !== undefined ? { maxRunMB } : {}),
    ...(has(FILES_AS_IS_FLAG) ? { filesAsIs: true as const } : {}),
    maxRecordsPerObject,
    keepContactPoints: has('--keep-contact-points'),
    anonymizationMode: lineRunMode(has(ANONYMIZE_EVERYTHING_FLAG), env),
    ...salted,
    json: has('--json'),
    failOnPartial: has('--fail-on-partial'),
    muteAutomation: has('--mute-automation'),
    acceptEmails: has('--accept-emails'),
    ...stagingArgsOf(args),
    ...asked,
    ...(sfdmu ? { sfdmu } : {}),
  };
}

/** Turn the command line into the config the orchestrator executes. */
export function buildConfig(args: CliArgs): SyncConfig {
  const now = new Date().toISOString();
  const objects: SyncObjectConfig[] = args.objects.map((spec, index) => ({
    objectApiName: spec.objectApiName,
    externalIdField: spec.externalIdField,
    ...(spec.matchKey ? { matchKey: spec.matchKey } : {}),
    // An external Id is only useful as a match key, so naming one chooses the
    // operation with it rather than leaving the two to disagree; so do fields
    // to match on, an update kept.
    operation: spec.externalIdField
      ? 'upsert'
      : spec.matchKey
        ? args.operation === 'update'
          ? 'update'
          : 'upsert'
        : args.operation,
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: args.batchSize,
    where: args.where[spec.objectApiName],
    insertOrder: index,
  }));

  return {
    id: `cli-${Date.now()}`,
    name: 'sandforge-sync',
    description: 'Headless run',
    sourceOrgId: args.source,
    targetOrgId: args.target,
    direction: 'source_to_target',
    mode: 'full',
    objects,
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: now,
    updatedAt: now,
    // The panel's defaults for a configuration that copies files, unless the
    // line gives others.
    ...(args.files
      ? {
          files: {
            maxFileSizeMB: args.maxFileMB ?? 10,
            maxRunMB: args.maxRunMB ?? 100,
            ...(args.filesAsIs ? { acceptedAsIs: true } : {}),
          },
        }
      : {}),
    // Absent, the run neutralizes emails and phone numbers, as the panel's does.
    ...(args.keepContactPoints ? { keepContactPoints: true } : {}),
  };
}

/**
 * The configuration a `--config-file` holds, as a run takes it, or why it
 * cannot run: external input, checked as the panel checks a configuration it
 * saves or runs (`syncExecutePayloadSchema`) — a delta configuration that
 * inserts, a script, a strategy no run acts on are refused here as there. It
 * runs between the orgs of the command line, whatever orgs it names, and
 * needs an id, which its watermarks and copied files are kept under.
 */
export function readSavedConfig(
  text: string,
  orgs: { source: string; target: string },
): { config: SyncConfig } | { refusal: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { refusal: 'is not JSON: give a Sync configuration as the panel saves one.' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { refusal: 'is not a Sync configuration: it holds no object.' };
  }
  const unread = syncConfigKeyIssues(raw).map(({ message }) => message);
  if (unread.length > 0) {
    return { refusal: `is not a configuration a run takes: ${unread.join(' ')}` };
  }
  const parsed = syncExecutePayloadSchema.safeParse({
    config: { ...raw, sourceOrgId: orgs.source, targetOrgId: orgs.target },
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue.path.slice(1).join('.') || 'configuration';
    return { refusal: `is not a configuration a run takes (${where}: ${issue.message})` };
  }
  const checked = parsed.data.config;
  if (checked.id === undefined) {
    return {
      refusal:
        'names no id: a saved configuration keeps its watermarks and the files it copied ' +
        'under its id.',
    };
  }
  const now = new Date().toISOString();
  return {
    config: {
      ...checked,
      id: checked.id,
      createdAt: checked.createdAt ?? now,
      updatedAt: checked.updatedAt ?? now,
      // The panel's default for an object saved without one.
      objects: checked.objects.map((object) => ({ ...object, batchSize: object.batchSize ?? 200 })),
    } as SyncConfig,
  };
}

/**
 * The store a saved configuration is kept in between runs of the command:
 * the panel's own (`SyncConfigStore`), over a file in `dir`.
 */
export function savedConfigStore(dir: string): SyncConfigStore {
  mkdirSync(dir, { recursive: true });
  return new SyncConfigStore(fileConfigStore(join(dir, 'configStore.json')));
}

/**
 * What a run that copies files reads and writes beside its records, over the
 * two connections: the requests the panel's run sends. A configuration the
 * panel saved keeps which file it copied where, and so does one the command
 * runs from `--config-file`, in its store (`store`); otherwise the command
 * keeps it for the run alone, so a file is never copied twice within it, and
 * copied again by the next run. Exported so it can be tested.
 *
 * @param deletes - Whether Production Guard lets Sync delete in the target
 *   (`targetAllowsDeletes`): then the earlier copy of a legacy attachment the
 *   source changed is deleted once its new copy is written, as the panel's
 *   run deletes it. The command never replaced one, even on a sandbox.
 */
export function cliFileDeps(
  config: Pick<SyncConfig, 'sourceOrgId' | 'targetOrgId'>,
  sourceConn: Connection,
  targetConn: Connection,
  store?: SyncFileStore,
  deletes = false,
  bound: number = SYNC_READ_CAP_DEFAULT,
): SyncFileDeps {
  const pagesOf = (conn: Connection) => ({
    query: async (q: string) => conn.query<Record<string, unknown>>(q),
    queryMore: async (url: string) => conn.queryMore<Record<string, unknown>>(url),
  });
  const fileOrg = (conn: Connection): FileCopyOrg => ({
    pages: pagesOf(conn),
    transport: conn,
    // The links of a copied file, written as every record write is.
    create: async (objectApiName, records) =>
      conn.sobject(objectApiName).create(records, { headers: recordWriteHeaders() }),
    update: async (objectApiName, records) =>
      conn
        .sobject(objectApiName)
        .update(records as Array<Record<string, unknown> & { Id: string }>, {
          headers: recordWriteHeaders(),
        }),
  });
  const copied = new Map<string, SyncCopiedFile>();
  const look = lookOver(targetConn);
  return {
    copy: orgFileCopyDeps({
      [config.sourceOrgId]: fileOrg(sourceConn),
      [config.targetOrgId]: fileOrg(targetConn),
    }),
    // The ids the object's read returns, asked for alone, with its filter
    // and to its bound.
    sourceIds: async (objectConfig, changedSince) => {
      const object = objectConfig.objectApiName;
      if (!API_NAME_RE.test(object)) throw new Error(`Not an SObject API name: ${object}`);
      const clause = sourceReadWhere(objectConfig.where, changedSince);
      const { records } = await queryAllPages(
        pagesOf(sourceConn),
        `SELECT Id FROM ${object}${clause ? ` WHERE ${clause}` : ''}`,
        bound,
      );
      return records.flatMap((row) => (typeof row.Id === 'string' ? [row.Id] : []));
    },
    store: store ?? {
      load: () =>
        copied.size === 0
          ? { kind: 'none' }
          : { kind: 'stored', map: { version: 1, entries: [...copied.values()] } },
      record: (_configId, entry) => {
        copied.set(`${entry.sourceOrgId}|${entry.targetOrgId}|${entry.sourceId}`, entry);
      },
    },
    // In one call, as a record delete is, read as the panel reads it.
    ...(deletes
      ? {
          deleteFromTarget: async (objectApiName: string, ids: string[]) =>
            toSaveOutcomes(await look.destroy(objectApiName, ids), objectApiName).map(
              (outcome) => ({ id: outcome.id, success: outcome.success, errors: outcome.errors }),
            ),
        }
      : {}),
  };
}

/**
 * Whether a run of the command may delete in its target, as the panel's run
 * may (`targetAllowsDeletes`): judged by Production Guard on what the org says
 * it is, typed as the panel types an org it connects (`orgTypeOf`). A sandbox
 * and a Developer Edition org may; a production org may not.
 */
export function cliAllowsDeletes(org: TypedTarget): boolean {
  const orgType = orgTypeOf({ isSandbox: org.sandbox, edition: org.edition });
  return targetAllowsDeletes(new ProductionGuard(), org.id, { orgType });
}

/**
 * Read every row of an object, following the cursor.
 *
 * Its fields named from the describe, as the panel names them: `FIELDS(ALL)`,
 * which Salesforce answers only under a LIMIT of 200 at most, was asked first
 * with none and refused every time — a request per object. Too long for one
 * query, the fields are read in column groups (`readColumnsApart`): named in
 * one statement, an object of hundreds of fields was refused with a 414 or a
 * 431.
 * Read up to `bound` records (`--max-records-per-object`): the command read
 * 50 000 and stopped without a word, its run then said a success. Exported so
 * the read can be tested.
 *
 * @param bound - The most records of one object the read holds.
 * @param onCut - Told of an object the bound stopped the read of short, with
 *   the records read: what the run's summary says of it.
 */
export function buildQueryFn(
  conn: Connection,
  bound: number = SYNC_READ_CAP_DEFAULT,
  onCut?: (objectApiName: string, read: number) => void,
) {
  const fieldsRead = sourceFieldsOf(conn);
  return async (
    _orgId: string,
    objectConfig: SyncObjectConfig,
    read?: SourceRead,
  ): Promise<Record<string, unknown>[]> => {
    const object = objectConfig.objectApiName;
    if (!API_NAME_RE.test(object)) throw new Error(`Not an SObject API name: ${object}`);
    // The panel's WHERE: the filter checked as query text, and on a delta
    // read the bound before it.
    const clause = sourceReadWhere(objectConfig.where, read?.changedSince, read?.among);
    const where = clause ? ` WHERE ${clause}` : '';
    const pages = {
      query: articleSource(async (q: string) => conn.query<Record<string, unknown>>(q)),
      queryMore: async (url: string) => conn.queryMore<Record<string, unknown>>(url),
    };
    const fields = sourceFieldsToRead(objectConfig, await fieldsRead(object));
    let truncated = false;
    // Asked by name with no LIMIT, the rows come a page of 2 000 at most at
    // a time: every page is read, as the panel reads them.
    const records = await readColumnsApart(
      `SELECT ${fields.join(', ')} FROM ${object}${where}`,
      async (statement) => {
        const paged = await queryAllPages(pages, statement, bound);
        truncated ||= paged.truncated;
        return paged.records;
      },
    );
    if (truncated) {
      read?.onBoundReached?.(higherBoundReadsMore(bound, records.length));
      onCut?.(object, records.length);
    }
    return records;
  };
}

/** An object whose read the bound stopped short, as the summary says it. */
export interface ReadCut {
  objectApiName: string;
  /** The records read. */
  read: number;
  /** The bound the read stopped at (`--max-records-per-object`). */
  bound: number;
}

/**
 * What the command says of each object whose read of the source the bound
 * stopped short, a line each, on stderr: that the run copied part of it, and
 * how to read the rest or copy a sample of the source that fits the target,
 * as a command that runs where this one does. The command cut a read at
 * 50 000 without a word and said the run a success.
 */
export function readCutLines(
  cuts: readonly ReadCut[],
  orgs: { source: string; target: string },
): string[] {
  const sample =
    `${commandOf('clone')} --depth all --source ${orgs.source} --target ${orgs.target} ` +
    '--fit share --dry-run';
  return cuts.map(
    (cut) =>
      `${cut.objectApiName}: the read of the source stopped at ${cut.read} records ` +
      `(--max-records-per-object ${cut.bound}): this run copied part of the object. ` +
      readCutRemedy(cut.bound, { raise: '--max-records-per-object', sample }),
  );
}

/**
 * How a run ends once its reads are counted in: a success whose read of an
 * object a bound stopped short copied part of what it was asked, and is
 * partial — exit 3 under `--fail-on-partial`. A failure stays one.
 */
export function statusWithReadCuts(
  status: 'success' | 'partial' | 'failure',
  cuts: readonly ReadCut[],
): 'success' | 'partial' | 'failure' {
  return status === 'success' && cuts.length > 0 ? 'partial' : status;
}

/**
 * What the records each object's read returns are counted with before the
 * first write, as the panel counts them: `COUNT()` under the same filter,
 * and on a delta read the same bound; no further than the read goes.
 *
 * @param bound - The most records the read holds (`--max-records-per-object`).
 */
export function cliCountFn(conn: Connection, bound?: number) {
  return async (
    _orgId: string,
    objectConfig: SyncObjectConfig,
    read?: SourceRead,
  ): Promise<number> => {
    const object = objectConfig.objectApiName;
    if (!API_NAME_RE.test(object)) throw new Error(`Not an SObject API name: ${object}`);
    const clause = sourceReadWhere(objectConfig.where, read?.changedSince, read?.among);
    const { totalSize } = await articleSource(async (q: string) => conn.query(q))(
      `SELECT COUNT() FROM ${object}${clause ? ` WHERE ${clause}` : ''}`,
    );
    return bound === undefined ? totalSize : Math.min(totalSize, bound);
  };
}

/**
 * Of an account's or a contact's records under the filter, those of person
 * accounts, as the panel counts them: none in an org without them.
 */
export function cliPersonAccountsFn(conn: Connection) {
  return async (objectConfig: SyncObjectConfig, read?: SourceRead): Promise<number> => {
    const object = objectConfig.objectApiName;
    if (!API_NAME_RE.test(object)) return 0;
    const clause = sourceReadWhere(objectConfig.where, read?.changedSince, read?.among);
    try {
      return (
        await conn.query(
          `SELECT COUNT() FROM ${object} WHERE IsPersonAccount = true` +
            (clause ? ` AND (${clause})` : ''),
        )
      ).totalSize;
    } catch {
      return 0;
    }
  };
}

/** The ids an object's read returns, asked for alone under the same filter, as the panel asks them. */
export function cliSourceIdsFn(conn: Connection) {
  return async (objectConfig: SyncObjectConfig): Promise<string[]> => {
    const object = objectConfig.objectApiName;
    if (!API_NAME_RE.test(object)) throw new Error(`Not an SObject API name: ${object}`);
    const clause = sourceReadWhere(objectConfig.where, undefined);
    const { records } = await queryAllPages(
      {
        query: async (q: string) => conn.query<Record<string, unknown>>(q),
        queryMore: async (url: string) => conn.queryMore<Record<string, unknown>>(url),
      },
      `SELECT Id FROM ${object}${clause ? ` WHERE ${clause}` : ''}`,
    );
    return records.flatMap((row) => (typeof row.Id === 'string' ? [row.Id] : []));
  };
}

/**
 * A gate's answer as the command says it: a run stopped for the checkpoint it
 * takes first in the words of a command line, its flags where the panel names
 * its box; every other answer as it is. Exported so it can be tested.
 */
export function inTheCommandsWords(answer: SyncGateAnswer): SyncGateAnswer {
  if (answer.go || (answer.code !== CHECKPOINT_REFUSED && answer.code !== RUN_CANCELLED)) {
    return answer;
  }
  const { code, message, refusal } = answer;
  return {
    ...answer,
    message: checkpointStopWords({ code, message, ...(refusal ? { refusal } : {}) }),
  };
}

/** Why the target takes none of an object's records, as the command says it. */
const UNWRITABLE_WORDS: Readonly<
  Record<NonNullable<SyncWriteCheck['unwritable']>[number]['why'], string>
> = {
  notInTarget: 'it has no such object, or the user the run writes as cannot see it',
  notCreateable: 'the user the run writes as may not create its records',
  notUpdateable: 'the user the run writes as may not edit its records',
  unread: 'it did not describe the object',
  noFieldToSet: 'its describe names no field the user the run writes as may set',
  notAKey: 'its upsert matches on a field that is neither an External ID nor an idLookup field',
  notAMatchKey: 'it is matched on a field it cannot find a record by as the run writes it',
};

/**
 * What a sync's `--json` summary says of its API requests, a dry run's, a
 * refused run's and a run's alike: what its gate priced the run at against
 * what the target had left (`estimate`, `verdict`, `remaining`, `max`), once
 * the gate measured it; and `sent`, every request the command sent the
 * target, through each connection to it, counted as it sent them. The
 * summary said nothing of them, and the only way to hold the price to what
 * a run took was the org's `/limits`, which count every client of the org.
 * Exported so it can be tested.
 */
export function syncApiRequestsJson(
  priced: SyncWriteCheck['apiRequests'] | undefined,
  sent: number,
): Record<string, unknown> {
  return { ...(priced ?? {}), sent };
}

/**
 * What the command says of the records a run writes, before its first write
 * or in a simulation: how many per object, the records an earlier run copied
 * left as they are, the data storage they take, and the emails the target's
 * automation sends for them, against what the target has left; and the
 * source by the name the line was given it under (`source`).
 */
export function writeCheckLines(check: SyncWriteCheck, target: string, source?: string): string[] {
  const notWritten = check.notWritten ?? 0;
  // A simulation that would write none of what it counts says 0 as its
  // total, and what it counted as not written.
  const counted = check.total > 0 ? check.total : notWritten;
  const lines = [
    `write gate: ${counted - notWritten} record(s) to write to ${target}, about ` +
      `${formatMB(check.storage.estimateMB)} MB of data storage`,
  ];
  for (const object of check.objects) {
    lines.push(`  ${object.objectApiName.padEnd(42)}${String(object.rows).padStart(8)}`);
  }
  // Read as a user without View All Data, the count is of what that user sees.
  const readAs = readAsLine(check.readAs, source ?? 'the source');
  if (readAs !== undefined) lines.push(`  ${readAs}`);
  if (notWritten > 0) {
    lines.push(
      `  of the ${counted} a run counts from the source, ${notWritten} would not be written: ` +
        'held back or refused, as each object says; what follows is measured on all of them',
    );
  }
  if (check.alreadyCopied > 0) {
    lines.push(
      `  not counted: ${check.alreadyCopied} record(s) an earlier run of this configuration ` +
        'copied, still in the target, left as they are',
    );
  }
  lines.push(...alreadyLinkedNotCounted(check).map((line) => `  ${line}`));
  if ((check.overwrites ?? 0) > 0) {
    lines.push(
      `  of them, up to ${check.overwrites} written by an update or an upsert over records ` +
        `${target} holds: their values are kept first, and --remove puts them back`,
    );
  }
  if ((check.owedLookups ?? 0) > 0) {
    lines.push(
      `  of them, up to ${check.owedLookups} are lookups left by earlier runs: records they ` +
        'created without one, which the run updates to set it',
    );
  }
  // Told from the rows the run writes, the role the platform writes with an
  // opportunity is out of what the run writes: on a scratch org the gate
  // counted it, and the run linked it.
  if ((check.rolesLinked ?? 0) > 0) {
    lines.push(
      `  not counted: ${check.rolesLinked} OpportunityContactRole record(s) the platform ` +
        'writes itself with the opportunities the run creates, for their contact: the run ' +
        'links each and does not send it',
    );
  }
  // Counted from the source alone, where the rows could not tell them.
  if ((check.rolesByThePlatform ?? 0) > 0) {
    lines.push(
      `  of them, up to ${check.rolesByThePlatform} OpportunityContactRole record(s) the ` +
        'platform writes itself with the opportunities the run creates, for their contact: the ' +
        'run links each and does not send it',
    );
  }
  lines.push(
    ...directRelationsCheckLines(check),
    ...pricesLinkedCheckLines(check),
    ...emailsCheckLines(check),
  );
  const { storage } = check;
  if (storage.verdict === 'unread') {
    lines.push(
      `  the data storage ${target} has left could not be read (${storage.unread ?? ''}): ` +
        'whether the records fit is not known',
    );
  } else if (storage.remainingMB !== undefined && storage.maxMB !== undefined) {
    lines.push(
      `  data storage of ${target}: ${storage.remainingMB} MB left of ${storage.maxMB} MB` +
        storageCountedWords(storage, target) +
        (storage.verdict === 'exceeds'
          ? ': the records do not fit'
          : storage.verdict === 'near'
            ? ': the records take more than 80 % of it'
            : ''),
    );
  }
  for (const email of check.emails) {
    const per = email.objects.map((o) => `${o.perRecord} per ${o.objectApiName}`).join('; ');
    const sent =
      `  emails: these records make ${target} send about ` +
      `${emailsOfLimit(email.emails, email.limit)} (${per})` +
      (email.alertsCounted
        ? ', its email alerts among them, as a Developer Edition counts them'
        : '');
    lines.push(
      email.verdict === 'unread'
        ? `${sent}; what it has left today could not be read (${email.unread ?? ''})`
        : email.verdict === 'fits'
          ? `${sent}; it has ${email.remaining ?? '?'} of ${email.max ?? '?'} left today`
          : `${sent}, more than the ${email.remaining ?? '?'} of ${email.max ?? '?'} it has left today`,
    );
  }
  if (check.emailsUnread !== undefined) {
    lines.push(`  emails: not counted, ${check.emailsUnread} could not be read`);
  }
  // Whether the target delivers the emails of what still runs: read only
  // when something sends one.
  if (check.deliverability) lines.push(`  ${deliverabilityLineOf(check.deliverability.reading)}`);
  // The day's API requests the run takes of the target, against what it has left.
  const api = check.apiRequests;
  if (api) {
    lines.push(
      api.verdict === 'unread'
        ? `  API requests: about ${api.estimate}; what ${target} has left today could not be read (${api.unread ?? ''})`
        : `  API requests: about ${api.estimate}, of the ${api.remaining ?? '?'} ${target} has left ` +
            `of its ${api.max ?? '?'} a day${ruledRowsWords(api.parts)}` +
            (api.verdict === 'exceeds'
              ? ': more than it has left'
              : api.verdict === 'near'
                ? ': it would leave less than a tenth of them'
                : ''),
    );
    // What the count cannot know before the write: the rows a lock refuses, sent again.
    lines.push(`    ${LOCK_RESENDS_NOT_COUNTED_LINE}`);
    if (api.deletionsNotCounted) lines.push(`    ${DELETIONS_NOT_COUNTED_LINE}`);
  }
  // The objects the target takes none of, as the run writes them, and the
  // rows of the objects after them it holds back for their records.
  for (const object of check.unwritable ?? []) {
    lines.push(
      `  ${object.objectApiName}: ${object.rows} record(s) ${target} takes none of — ` +
        `${UNWRITABLE_WORDS[object.why]}${object.key !== undefined ? ` (${object.key})` : ''}`,
    );
  }
  const leftOut = new Set((check.unwritable ?? []).map(({ objectApiName }) => objectApiName));
  const named = ({ parent, field }: { parent: string; field: string }): string =>
    `${field} names ${parent} records ${leftOut.has(parent) ? 'left out' : 'held back'}`;
  for (const object of check.heldBack ?? []) {
    // Each object and lookup with its rows: named by the first alone, 13
    // prices were said held back by Pricebook2Id where 9 were by Product2Id.
    const parents = object.parents ?? [object];
    lines.push(
      `  ${object.objectApiName}: ${object.rows} record(s) held back, not written — ` +
        (parents.length === 1
          ? `their ${named(parents[0])}`
          : parents.map((one) => `${one.rows} whose ${named(one)}`).join('; ')),
    );
  }
  if (check.aboveRecords !== undefined) {
    lines.push(
      `  more than ${check.aboveRecords} records: the panel asks before it writes ` +
        '(sandforge.safety.confirmAboveRecords)',
    );
  }
  return lines;
}

/**
 * What the command says of the records a run created — a dry run, would
 * create — without a record type into a target whose object has one besides
 * Master, as a clone says it (`recordTypeGivenLines`): per object, how many,
 * why, and the type the target gives them; of a dry run, what the describe
 * of the user the run writes as says, and of a real run what the first of
 * them were read back holding. A record on Master in the source goes in with
 * the type the target gives that user, not always the default its describe
 * names. Exported so it can be tested.
 *
 * @param muteAssigns - Whether a real run's mute would assign permission
 *   sets, which may open record types a dry run's describe does not show.
 */
export function recordTypeGivenOfObjectsLines(
  objects: ReadonlyArray<{ recordTypeGiven?: RecordTypeGiven }>,
  dryRun: boolean,
  muteAssigns = false,
): string[] {
  const given = objects.flatMap((object) =>
    object.recordTypeGiven ? [object.recordTypeGiven] : [],
  );
  const lines = recordTypeGivenLines(given, dryRun);
  // A dry run assigns nothing, and what it says is what the user has now.
  if (lines.length > 0 && dryRun && muteAssigns) {
    lines.push(
      '  the permission sets a real run assigns to mute the automation may open other record ' +
        'types to the user it writes as: it reads them again once assigned, and its summary ' +
        'says what the target gave',
    );
  }
  return lines;
}

/**
 * The refusals a simulation names of itself, each with the code a real run
 * is refused with, in the order a real run meets them before its gate:
 * another run of its configuration going on, its files that do not fit in the
 * target, the refusal it stopped on — its files refused, what earlier runs
 * copied unread —, then its records not counted. A dry run said the one as
 * an error under `simulation`, ended on 0 with `wouldBeRefused` null, and the
 * real run was refused.
 */
export function simulationRefusals(
  simulation: Pick<
    SyncSimulationResult,
    'error' | 'errorCode' | 'files' | 'runningNow' | 'writeCheckUnread'
  >,
): RunRefusal[] {
  const shortfall = simulation.files?.shortfall;
  return [
    ...(simulation.runningNow ? [runGoingOnRefusal(simulation.runningNow)] : []),
    ...(shortfall !== undefined
      ? [{ code: FILE_STORAGE_EXCEEDED, message: fileStorageShortfallRefusal(shortfall) }]
      : []),
    ...(simulation.errorCode !== undefined && simulation.error !== undefined
      ? [{ code: simulation.errorCode, message: simulation.error }]
      : []),
    ...(simulation.writeCheckUnread !== undefined
      ? [countRefusal(simulation.writeCheckUnread)]
      : []),
  ];
}

/**
 * What a Sync's dry run ends on (`dryRunVerdict.ts`): per object the records
 * a real run would create, update and delete, those the target would refuse,
 * and its line, the dry run's without `--dry-run`. A read that failed with no
 * code to be refused under is one a real run would stop on too. Exported so
 * it can be tested.
 */
export function syncDryRunVerdict(
  argv: readonly string[],
  target: string,
  simulation: Pick<SyncSimulationResult, 'objects' | 'error' | 'errorCode'>,
  refusals: readonly RunRefusal[],
): DryRunVerdict {
  const unfinished = simulation.errorCode === undefined ? simulation.error : undefined;
  return {
    target,
    writes: {
      verb: 'write',
      objects: simulation.objects.map((o) => ({
        objectApiName: o.objectApiName,
        count: o.insert + o.update,
      })),
      deletes: simulation.objects.map((o) => ({ objectApiName: o.objectApiName, count: o.delete })),
      failed: simulation.objects.reduce((sum, { refused }) => sum + refused, 0),
    },
    refusals,
    ...(unfinished !== undefined ? { unfinished } : {}),
    realRun: { tool: 'sync', words: realRunWords(argv.slice(2)) },
  };
}

/**
 * What a simulation found, as the lines the command prints.
 *
 * @param muteAssigns - Whether a real run's mute would assign permission sets
 *   (`recordTypeGivenOfObjectsLines`).
 * @param checkpointRefused - Why a real run's checkpoint would be refused, in the command's words.
 * @param emailsRefused - Why a real run would be refused for the emails it makes the target send:
 *   the emails the target delivers, which no other flag than --accept-emails lifts.
 * @param source - The source, as the line names it.
 */
export function simulationLines(
  simulation: SyncSimulationResult,
  target = 'the target',
  muteAssigns = false,
  checkpointRefused?: string,
  emailsRefused?: string,
  source?: string,
  anonymizes = false,
): string[] {
  const lines = [`\nsimulation: ${simulation.objects.length} object(s), nothing written`];
  if (simulation.runningNow) lines.push(`  ${runGoingOnLine(simulation.runningNow)}`);
  // What refuses a real run before its gate, by the code it is refused with.
  for (const { code, message } of simulationRefusals(simulation)) {
    lines.push(`  a run would be refused before it writes (${code}): ${message}`);
  }
  // The order the run writes the objects in, and what moved.
  if (simulation.writeOrder) {
    lines.push(`  write order: ${simulation.writeOrder.objects.join(', ')}`);
    for (const moved of simulation.writeOrder.moved) {
      lines.push(`    ${moved.objectApiName} after ${moved.after}: ${movedWhy(moved)}`);
    }
    for (const cycle of simulation.writeOrder.cycles) {
      lines.push(
        `    ${cycle.join(', ')} name each other: in this order, the lookup at the one ` +
          'written later is left empty',
      );
    }
  }
  const unlike = [...matchedLines(simulation.matched), ...relatedLines(simulation.related)];
  lines.push(...unlike.map((line) => `  ${line}`));
  if (simulation.writeCheck) {
    for (const line of writeCheckLines(simulation.writeCheck, target, source))
      lines.push(`  ${line}`);
    // What the checkpoint a real run takes first would hold and cost.
    for (const line of simulation.checkpoint
      ? checkpointEstimateLines(simulation.checkpoint)
      : []) {
      lines.push(`  ${line}`);
    }
    // The code a real run is refused with, as its own line names it: the
    // first its gate refuses it for, an object the target takes none of
    // before the checkpoint, the storage and the requests. Named after them,
    // a run of the command said refused for its checkpoint was refused for
    // the object.
    if (simulation.writeCheck.verdict === 'refused') {
      const check = simulation.writeCheck;
      const [code, why]: [string, string] =
        (check.unwritable ?? []).length > 0
          ? [
              'SYNC_TARGET_UNWRITABLE',
              'the target takes none of the records of an object it writes',
            ]
          : checkpointRefused !== undefined
            ? [CHECKPOINT_REFUSED, checkpointRefused]
            : check.storage.verdict === 'exceeds'
              ? ['SYNC_STORAGE_EXCEEDED', 'the records do not fit']
              : check.apiRequests?.verdict === 'exceeds'
                ? [API_BUDGET_EXCEEDED, 'it takes more API requests than the target has left today']
                : [
                    CHECKPOINT_REFUSED,
                    check.checkpointUnread ?? 'the checkpoint asked first is refused',
                  ];
      lines.push(`    a run would be refused before it writes (${code}): ${why}`);
    } else if ((simulation.writeCheck.unwritable ?? []).length > 0) {
      lines.push(
        '    a run of the command would be refused before it writes (SYNC_TARGET_UNWRITABLE): ' +
          'the target takes none of the records of an object it writes; leave it out of the ' +
          'configuration',
      );
    }
    const over = simulation.writeCheck.emails.some((email) => email.verdict === 'exceeds');
    if (simulation.writeCheck.verdict !== 'refused' && over) {
      lines.push(
        '    a run of the command would be refused before it writes (SYNC_EMAILS_EXCEEDED): past ' +
          'a daily email limit',
      );
    } else if (simulation.writeCheck.verdict !== 'refused' && emailsRefused !== undefined) {
      lines.push(
        `    a run of the command would be refused before it writes (${EMAILS_NOT_ACCEPTED}): ` +
          emailsRefused,
      );
    }
  }
  for (const o of simulation.objects) {
    lines.push(
      `  ${o.objectApiName} (${o.operation}): ${o.read} read, would insert ${o.insert}, ` +
        `update ${o.update}, delete ${o.delete}, skip ${o.skipped}, refuse ${o.refused}` +
        (simulation.direction === 'bidirectional' ? `, ${o.conflicts} in conflict` : ''),
    );
    for (const line of earlierCopiesLines(o.alreadyCopied, anonymizes)) lines.push(`      ${line}`);
    lines.push(...alreadyLinkedLines(o).map((line) => `      ${line}`));
    if (o.matchKey) lines.push(`      ${matchKeyLine(o.matchKey)}`);
    for (const line of createOnlyKeptLines(o.createOnlyKept, true)) lines.push(`      ${line}`);
    for (const line of listPricesLeftOutLines(o.listPricesLeftOut)) lines.push(`      ${line}`);
    for (const line of pricesAtStandardLines(o.pricesAtStandard)) lines.push(`      ${line}`);
    if ((o.encryptedLeftOut ?? []).length > 0) {
      lines.push(`      ${encryptedLeftOutLine(o.encryptedLeftOut ?? [], o.encryptedUnread)}`);
    }
    for (const line of simulatedConflictLines(o, simulation.conflictStrategy)) {
      lines.push(`      ${line}`);
    }
    if (o.files) {
      lines.push(
        `      files: would copy ${o.files.copied}, add ${o.files.versions} version(s), ` +
          `${o.files.unchanged} unchanged, ${o.files.tooLarge + o.files.pastRunCap} skipped past the caps`,
      );
    }
    // How a delta object would be read, as the run says it: why it would be
    // read whole was in --json alone.
    if (o.delta) lines.push(`      ${deltaLine(o.delta, true)}`);
    for (const note of o.notes) lines.push(`      ${note}`);
    // What the counts above cannot say: a record one of these refuses is
    // counted as written.
    if (o.validationRules && o.validationRules.length > 0) {
      lines.push(
        `      ${o.validationRules.length} active validation rule(s) of the target, which a ` +
          'simulation cannot evaluate — a record one of them refuses is counted as written:',
      );
      for (const rule of o.validationRules) {
        lines.push(
          `        ${rule.name}${rule.field ? ` (${rule.field})` : ''}: ${rule.message || '(no message)'}`,
        );
        // A rule that may refuse the form the run writes an email or a phone
        // in, and what the run does then.
        if (rule.readsUnreachable && rule.readsUnreachable.length > 0) {
          lines.push(
            `          ${contactPointRuleWords(rule.readsUnreachable.map((field) => ({ field })))}`,
          );
        }
      }
    }
  }
  if (simulation.validationRulesUnread) {
    lines.push(
      `  the target's validation rules could not be listed (${simulation.validationRulesUnread}): ` +
        'any of them may refuse a record counted as written',
    );
  }
  for (const line of recordTypeGivenOfObjectsLines(simulation.objects, true, muteAssigns)) {
    lines.push(`  ${line}`);
  }
  if (simulation.cancelled) lines.push('  stopped by a cancel before its last object');
  // A refusal is said above, under its code.
  if (simulation.error && simulation.errorCode === undefined) {
    lines.push(`  stopped at ${simulation.failedObject ?? 'an object'}: ${simulation.error}`);
  }
  return lines;
}

/** Why records went without lookups they held, as a line says it after their count and fields. */
const LEFT_OUT_BECAUSE: Readonly<Record<SyncLookupsLeftOut['reason'], string>> = {
  notInTarget: ': the lookup held an id from the source org that the target does not have.',
  ownerRefusedEarlier:
    ', left out from the start: the target refused the same owner earlier in this run, an ' +
    'id from the source org that the target does not have.',
  parentRefused: ': the record it names, written after them, was refused in this run.',
  notSet: ': the target refused setting it once the record it names was written',
  notReached: ': the run was stopped before it was set, once the record it names was written.',
};

/**
 * What the command prints of an object's write that no refusal says: records
 * linked to one the target holds rather than written, those without lookups
 * they held, with why, or given them after an object written later, those
 * written again without the fields refused, those that keep the target's own
 * value of a field set only at creation, or sent again for a lock.
 */
export function objectWrittenLines(
  result: Pick<
    SyncObjectResult,
    | 'linkedToExisting'
    | 'linkedToCreated'
    | 'writtenByThePlatform'
    | 'directRelations'
    | 'lookupsLeftOut'
    | 'lookupsSetAfter'
    | 'lookupsFromEarlierRuns'
    | 'writtenWithoutFields'
    | 'createOnlyKept'
    | 'listPricesLeftOut'
    | 'pricesAtStandard'
    | 'sentAgainForALock'
    | 'encryptedLeftOut'
    | 'encryptedUnread'
    | 'matchKey'
    | 'conflictsSettled'
    | 'delta'
  > &
    Partial<Pick<SyncObjectResult, 'objectApiName' | 'linkedWithout'>>,
): string[] {
  const lines: string[] = conflictsSettledLines(result);
  if (result.matchKey) lines.push(matchKeyLine(result.matchKey));
  if ((result.encryptedLeftOut ?? []).length > 0) {
    lines.push(encryptedLeftOutLine(result.encryptedLeftOut ?? [], result.encryptedUnread));
  }
  lines.push(...linkedToExistingLines(result.linkedToExisting));
  const toCreated = result.linkedToCreated;
  if (toCreated) {
    lines.push(
      `${toCreated.records} record(s) linked to a record this run created, not written: the ` +
        `target refused them as copies of it${toCreated.refusal ? ` (${toCreated.refusal})` : ''}; ` +
        'what the run writes under them points at that record, which removing the run deletes.',
    );
  }
  lines.push(...linkedToThePlatformLines(result));
  for (const { records, fields, reason, refusal } of result.lookupsLeftOut ?? []) {
    const said = reason === 'notSet' ? `${refusal ? ` (${refusal})` : ''}.` : '';
    lines.push(
      `${records} record(s) written without ${fields.join(', ')}${LEFT_OUT_BECAUSE[reason]}${said}`,
    );
  }
  const setAfter = result.lookupsSetAfter;
  if (setAfter) {
    lines.push(
      `${setAfter.records} record(s) given ${setAfter.fields.join(', ')} by a second write once ` +
        `${setAfter.after.join(', ')} ${setAfter.after.length === 1 ? 'was' : 'were'} written: ` +
        'the objects name each other, and no order writes both first.',
    );
  }
  lines.push(...owedLookupsLines(result.lookupsFromEarlierRuns));
  const without = result.writtenWithoutFields;
  if (without) {
    lines.push(
      `${without.rows} record(s) written again without the fields the target refused them on:`,
      ...without.fields.map(
        ({ field, rows, refusedBy = 'validation-rule', reason, replacedWith }) =>
          `  ${rows} ${
            replacedWith === undefined
              ? `without ${field}`
              : `with ${field} set to "${replacedWith}", the first value of its list`
          }: ${WHAT_REFUSED_IT[refusedBy]}, ${reason}`,
      ),
    );
  }
  lines.push(...createOnlyKeptLines(result.createOnlyKept));
  lines.push(...listPricesLeftOutLines(result.listPricesLeftOut));
  lines.push(...pricesAtStandardLines(result.pricesAtStandard));
  lines.push(...lockAgainLines('record(s)', result.sentAgainForALock));
  return lines;
}

/**
 * What the command says of the encrypted fields the source's user reads
 * masked, or may, which the run left out: a run and a dry run alike.
 */
export function encryptedLeftOutLine(fields: readonly string[], unread?: string): string {
  return (
    `${fields.join(', ')}: encrypted, left out of every record written, never copied as masks: ` +
    encryptedViewWords(unread, 'the user the source is read as')
  );
}

/**
 * The lines the command prints of what the run did with the emails and phone
 * numbers it wrote: how many it neutralized, field by field, or that it kept
 * them as read. Nothing when it neutralized none.
 */
export function contactPointLines(report: ForgeContactPointsReport | undefined): string[] {
  if (!report) return [];
  if (!report.neutralized) {
    return [
      "emails and phone numbers: written as read (--keep-contact-points): the target's " +
        'automation may have emailed or texted the people the records name',
    ];
  }
  if (report.values === 0) {
    return [
      'emails and phone numbers: none to neutralize',
      ...refusedFormsLines(report).map((line) => `  ${line}`),
    ];
  }
  return [
    `emails and phone numbers: ${report.values} value(s) in ${report.fields.length} field(s) ` +
      "neutralized, addresses under .invalid and numbers fictional, so what the target's " +
      'automation sends to them reaches no one',
    ...report.fields.map(
      ({ objectApiName, field, values }) => `  ${objectApiName}.${field}  ${values}`,
    ),
    ...(report.numbersExhausted
      ? [
          `  ${report.numbersExhausted} phone number(s) left out, their field empty: the 10 000 ` +
            'fictional numbers were all given to other numbers of the run',
        ]
      : []),
    ...refusedFormsLines(report).map((line) => `  ${line}`),
  ];
}

/**
 * The lines the command prints of the rows an object's write sent in
 * another currency than it read them in: every one, however many refusals
 * the object had.
 */
export function objectCurrencyLines(currencies: readonly CurrencyReplaced[] | undefined): string[] {
  return (currencies ?? []).map((entry) => `${describeCurrencyReplaced(entry)}.`);
}

/**
 * The lines the command prints of the prices an object's write read in a
 * currency the target does not hold active, and how each went, after the
 * standard price book matched when the write left it out: none of them a
 * refusal, said after the refusals.
 */
export function objectPriceLines(
  prices: readonly PriceCurrencySettled[] | undefined,
  standardPricebookMatched = false,
): string[] {
  return [
    ...(standardPricebookMatched ? [STANDARD_PRICEBOOK_MATCHED_NOTE] : []),
    ...describeSettledPrices(prices ?? []).map((sentence) => `${sentence}.`),
  ];
}

/** What a run's mute leaves running on `objects`, of what it leaves on every object it read. */
function automationOf(
  view: ForgeTargetAutomation,
  objects: readonly string[],
): ForgeTargetAutomation {
  const wanted = new Set(objects);
  return {
    ...view,
    objectsRead: view.objectsRead.filter((name) => wanted.has(name)),
    objects: view.objects.filter((object) => wanted.has(object.objectApiName)),
  };
}

/** The org's own id, or undefined when it does not say. */
async function organizationIdOf(conn: Connection): Promise<string | undefined> {
  try {
    const answer = await conn.query<{ Id?: string }>('SELECT Id FROM Organization LIMIT 1');
    const id = answer.records[0]?.Id;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Run one sync from the given command line; exported so its parsing can be tested. */
export async function main(argv: string[] = process.argv): Promise<void> {
  if (argv.slice(2).includes('--remove')) return removeMain(argv);
  // Loaded once asked: the verification reads this file's summaries.
  if (argv.slice(2).includes('--verify')) {
    const { syncVerifyMain } = await import('./syncVerify.js');
    return syncVerifyMain(argv);
  }
  await heardUntilOver((hold) => syncMain(argv, hold));
}

/** One sync, `hold` given what lets its stop signals go once it is over. */
async function syncMain(argv: string[], hold: (release: () => void) => void): Promise<void> {
  const t0 = Date.now();
  const args = parseArgs(argv);
  const log = (line: string): void => {
    if (!args.json) process.stdout.write(`${saidLine(line)}\n`);
  };
  /** A line said whatever the mode: on stderr with --json, where stdout carries the summary alone. */
  const say = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${saidLine(line)}\n`);
  };

  // A saved configuration is read and checked before any org is contacted,
  // and kept in its store before it runs, as the panel's Save keeps it: its
  // watermarks and copied files are kept beside it, and only for a saved one.
  let config: SyncConfig;
  let saved: SyncConfigStore | undefined;
  let exported: SfdmuRun | undefined;
  if (args.configFile !== undefined && args.store !== undefined) {
    let text: string;
    try {
      text = readFileSync(args.configFile, 'utf8');
    } catch (err: unknown) {
      process.stderr.write(`--config-file ${args.configFile} cannot be read: ${saidThrown(err)}\n`);
      process.exit(2);
    }
    // A file that does not hold is a bad line, as a seed's template file is:
    // exit 2, before any org is reached, as the help says.
    const read = readSavedConfig(text, args);
    if ('refusal' in read) {
      process.stderr.write(`--config-file ${args.configFile} ${saidLine(read.refusal)}\n`);
      process.exit(2);
    }
    // A configuration the panel reads, and refuses to run: a transform rule
    // that names no field would change every field of every record.
    const fieldless = fieldlessTransformRules(read.config.objects);
    if (fieldless.length > 0) {
      process.stderr.write(
        `--config-file ${args.configFile}: ${saidLine(fieldlessTransformRefusal(fieldless))} ` +
          'Nothing was read or written.\n',
      );
      process.exit(1);
    }
    config = read.config;
    saved = savedConfigStore(args.store);
    saved.save(config);
  } else if (args.sfdmu) {
    // Read before any org is contacted too, what Sync does otherwise said first.
    const read = await readSfdmuExport(args.sfdmu, args);
    if ('refusal' in read) {
      process.stderr.write(`${saidLines(read.refusal)}\n`);
      process.exit(2);
    }
    exported = read;
    const { name, objects, matched } = read;
    config = { ...buildConfig(args), name, objects, ...(matched ? { matched } : {}) };
    for (const line of sfdmuNoteLines(read)) say(line);
  } else {
    config = buildConfig(args);
  }
  config = acceptingUnread(config, args);

  log(`sandforge sync  ${args.source} -> ${args.target}`);
  log(
    `objects: ${config.objects.map((o) => o.objectApiName).join(', ')}` +
      (saved ? `  (configuration ${config.id}, ${config.mode})` : ''),
  );
  // Before anything is read: whether the run anonymizes, and the salt its
  // pseudonyms are keyed by; a salt file that cannot be read refuses the line.
  const anonymizes = syncAnonymizes(config, args.anonymizationMode);
  const salt = anonymizes ? await readSyncSalt(process.env, args.saltFile) : {};
  if ('refused' in salt) {
    process.stderr.write(`${saidLine(salt.refused)}\n`);
    process.exit(2);
  }
  const anonymizeSaid = syncAnonymizeLine(
    args.anonymizationMode,
    config,
    argv.includes(ANONYMIZE_EVERYTHING_FLAG),
    salt.salt,
  );
  if (anonymizeSaid !== undefined) say(anonymizeSaid);
  const copiedAsHeld = copiedAsHeldLine(args, config.objects, anonymizes);
  if (copiedAsHeld !== undefined) say(copiedAsHeld);

  const [sourceSession, targetSession] = await loadOrgPair(args.source, args.target);
  refuseOneOrgTwice(sourceSession, targetSession, 'a sync copies records from one org to another');
  const sourceConn = makeConn(sourceSession);
  const targetConn = makeConn(targetSession);
  // Every request the command sends the target, from its first read to its
  // last write, through each connection it opens to it — the run's and the
  // checkpoint's —, for the summary to say beside what the gate priced, as
  // a seed's says it: the only other count, the org's `/limits`, is the
  // whole org's, read a minute or two late. The source's are its own.
  const requestCounts = [countRequests(targetConn)];
  const requestsSent = (): number => requestCounts.reduce((sum, sent) => sum + sent(), 0);

  // One describe of the target per object, kept for the run.
  const targetFieldsByObject = new Map<string, TargetWriteFields>();
  const controller = new AbortController();
  // What the target says it is, read once: the gate types it by it, a run
  // that copies files replaces an attachment by it, and the run's file names
  // its own id, which --remove takes the run back from and from no other. A
  // run that writes is refused first on a production org, or on one that
  // will not say what it is, as the clone is: the gate's policy for a command
  // line never read the type, and --remove refuses such an org, so a run
  // written there could not be taken back. A dry run only reads: it reads a
  // production org and lists the refusal, and is refused by an org that will
  // not say what it is, as a seed's dry run is.
  const refusing = { tool: 'sandforge sync', action: 'write', readOnly: '--dry-run' } as const;
  const dryRunSaid = { json: args.json, tool: 'sandforge-sync', elapsedMs: () => elapsedSince(t0) };
  const dryTarget = args.dryRun
    ? await typeDryRunTarget(targetConn, args.target, refusing, dryRunSaid)
    : undefined;
  const typed = dryTarget?.org ?? (await refuseProductionTarget(targetConn, args.target, refusing));
  if (dryTarget?.production) log(`  ${wouldBeRefusedLine(dryTarget.production)}`);
  // What a real run creates, for its summary to name and --remove to take
  // back, and in its file as it writes it, whatever becomes of the run.
  const runId = `sandforge-sync-${randomUUID()}`;
  const kept = memoryCreations(runId);
  const runs = args.dryRun ? undefined : nodeSyncRunCreations(journalDirOf());
  // The target by its own id, as the summary names it, and by the alias it
  // was given, which a saved configuration keeps its watermarks, copied files
  // and links under.
  const runFile = runs?.recorder({
    runId,
    configId: saved ? config.id : LINE_RUN,
    configName: saved || exported ? config.name : LINE_RUN,
    sourceOrgId: args.source,
    ...(sourceSession.orgId !== undefined ? { sourceOrganizationId: sourceSession.orgId } : {}),
    targetOrgId: typed?.id ?? args.target,
    targetAlias: args.target,
    ...(saved && args.store !== undefined ? { configStore: resolvePath(args.store) } : {}),
    ...(typed ? { targetOrganizationId: typed.id } : {}),
    // The key each object matched on, which the run writes as read: a run of
    // the line keeps no configuration that would say it to --verify.
    matchFields: syncMatchFieldsOf(config.objects),
    ...(config.keepContactPoints === true ? { keepContactPoints: true as const } : {}),
  });
  // The orgs of the line, as a saved configuration's store keeps what its runs wrote.
  let orgs = orgsOfLine(args, sourceSession, targetSession, typed);
  let leftAside: LeftAside[] = [];
  const { store, dryRun } = args;
  const pairs =
    saved && store !== undefined
      ? savedConfigIdMap(nodeSyncIdMap(store), (configId) => saved.isSaved(configId), {
          source: orgs.sourceOrganizationId,
          target: orgs.targetOrganizationId,
        })
      : undefined;
  if (saved && store !== undefined) {
    const known = { store, configs: saved, configId: config.id, orgs, dryRun, say };
    ({ orgs, leftAside } = await storeKnowsOrgs(known));
  }
  // Who the run writes as, for the sweep of its removal: its file takes it
  // whenever the target says, and only an object settled by date waits for it,
  // not the end of the process, as `main` returns. Its summary says it too, once
  // the target has said it by then: the file kept it and the summary did
  // not, and a removal from the summary read nothing of the duplicate record
  // sets it deletes with the records.
  let runUserSaid: string | undefined;
  const runUser = keepRunUser(
    runFile && {
      runUser: (userId) => {
        runUserSaid = userId;
        runFile.runUser?.(userId);
      },
    },
    () => targetConn.identity(),
    'sandforge sync',
  );
  keepOrgClock(runFile, () => targetConn, 'sandforge sync');
  // Where what the run creates is kept as it writes it, however the run
  // ends: said once, as its gate lets it write and before its first write,
  // on stderr with --json. A run refused at its gate begins no file, and
  // names none for --remove to fail to read.
  let runFileSaid = false;
  const sayRunFile = (): void => {
    const filePath = runs?.pathOf(runId);
    if (runFileSaid || filePath === undefined) return;
    runFileSaid = true;
    say(`run file: ${filePath} (--remove ${typedWord(filePath)} undoes what the run writes)`);
  };
  const both = bothRecorders(kept, runFile);
  // Said too as the first call or creation is kept, whatever wrote it.
  const recorder: SyncCreationRecorder = runFile
    ? {
        ...both,
        note: (objectApiName, ids, at) => {
          sayRunFile();
          both.note(objectApiName, ids, at);
        },
        sending: (objectApiName, rows, call) => {
          sayRunFile();
          return both.sending?.(objectApiName, rows, call);
        },
      }
    : both;
  // The checkpoint the run takes of what it writes before its first write:
  // scoped at the write gate once its records are counted, taken once the
  // gate lets them through and before the mute's lease, kept or deleted as
  // the run ends. A dry run says what it would hold and cost, and takes
  // nothing. It reads the target through a connection of its own: the run's
  // calls stay the run's.
  const checkpoints = args.checkpointFirst
    ? commandCheckpoints({
        module: 'sync',
        operationId: runId,
        request: args.checkpointFirst,
        session: targetSession,
        org: checkpointOrgOf(targetSession, typed),
        connect: (org) => {
          const own = makeConn(org);
          requestCounts.push(countRequests(own));
          return own;
        },
        journalDir: journalDirOf(),
        say,
        own: { runId },
      })
    : undefined;
  // The source's describe of an object: its encrypted fields, and its formulas.
  const sourceFields = (name: string) => sourceConn.sobject(name).describe();
  const keyPrefixes = keyPrefixesOnce(() => targetConn.describeGlobal());
  const describeTargetFields = async (name: string): Promise<TargetWriteFields> => {
    const cached = targetFieldsByObject.get(name);
    if (cached) return cached;
    // Fields and record types from the one describe, as the panel reads them.
    const answer = targetWriteFieldsOf(await targetConn.sobject(name).describe(), keyPrefixes);
    targetFieldsByObject.set(name, answer);
    return answer;
  };
  // The personal fields a run that does not anonymize copies, named before it writes.
  const copiedFields = anonymizes
    ? undefined
    : await copiedAsHeldBetween(config, sourceConn, describeTargetFields);
  for (const line of syncCopiedAsHeldLines(copiedFields, args.source, config)) say(line);
  const anonymizationJson = (report?: SyncSimulationResult['anonymization']) =>
    syncAnonymizationJson(args.anonymizationMode, anonymizes, report, copiedFields);

  // What it writes over, read from the target first and kept in the backup
  // store DataOps' command lines keep their snapshots in, its owner's alone:
  // what --remove gives back. A run that only inserts keeps none.
  const writesOver =
    config.objects.some(
      (object) => object.operation === 'update' || object.operation === 'upsert',
    ) ||
    // And an insert that sets the lookups an earlier run of it left owed.
    (await owesLookups(
      pairs,
      config,
      async () => (await describeTargetFields('Account')).personAccounts === true,
    ));
  const backupDir = defaultBackupStoreOf();
  let overwrites: ReturnType<typeof storeOverwriteBackup> | undefined;
  if (!args.dryRun && writesOver) {
    const refused = openBackupStore(backupDir);
    if (refused !== undefined) {
      process.stderr.write(
        `${saidLine(refused)} What the run would write over could not be kept, so nothing was written.\n`,
      );
      process.exit(1);
    }
    overwrites = storeOverwriteBackup({
      runId,
      orgId: args.target,
      ...(typed ? { organizationId: typed.id } : {}),
      files: new BackupRecordStore(nodeBackupFiles(backupDir)),
      meta: fileConfigStore(join(backupDir, 'snapshots.json')),
    });
  }
  const targetPages = articleReads({
    query: async (q: string) => targetConn.query<Record<string, unknown>>(q),
    queryMore: async (url: string) => targetConn.queryMore<Record<string, unknown>>(url),
  });
  // Through `queryAll`, for the tasks the org archived.
  const everyRow = {
    query: async (q: string) => targetConn.query<Record<string, unknown>>(q, { scanAll: true }),
    queryMore: async (url: string) => targetConn.queryMore<Record<string, unknown>>(url),
  };
  /** Every row a statement over the target returns: the archived too, with `scanAll`. */
  const targetRows = async (
    soql: string,
    options?: { scanAll?: boolean },
  ): Promise<Array<Record<string, unknown>>> => {
    const pages = options?.scanAll ? everyRow : targetPages;
    return (await queryAllPages<Record<string, unknown>>(pages, soql)).records;
  };
  const keeper = overwrites
    ? syncOverwriteKeeper({
        query: targetRows,
        backup: overwrites,
        recorder,
        describe: (objectApiName) => describeTargetFields(objectApiName),
        // An encrypted field the run's user reads masked is not kept.
        viewsEncrypted: viewsEncryptedDataOnce(targetRows),
      })
    : undefined;
  // Past its threshold, the writer sends an object as a Bulk API job: a
  // dry run tells by it which records of an upsert go in one call.
  const bulkExecutor = new BulkApiExecutor();
  // The lines the writer awaits, each refusal noted: what says its file stopped the run.
  // Of a run that anonymizes, the real values it writes over noted: see `syncWrittenOver`.
  const writtenOver = syncWrittenOver(targetConn, config, args.anonymizationMode, log);
  const recorded = syncWriterCalls(recorder, keeper);
  const writerCalls = watchingCalls(writtenOver?.watching(recorded) ?? recorded);
  // What it deletes stays when someone changed it since the run began to read.
  const look = lookOver(targetConn);
  const sending = new BulkDataWriter({
    connection: targetConn,
    bulkExecutor,
    bulkManager: new BulkApiManager(),
    retryConfig: {},
    signal: controller.signal,
    onProgress: (processed, total, label) => log(`  ${label}: ${processed}/${total}`),
    log,
    // Each call as it goes and as it answers, a Bulk API job with its id once the org opened it,
    // as the panel's run keeps them (`syncWriterCalls`), and what each call writes over kept first.
    calls: writerCalls,
    splitOnLimits: true,
    look,
    ...(writtenOver ? { outOfFeed: writtenOver.outOfFeed } : {}),
  });
  // What it dates anew of the records of other runs, kept for their removals.
  const dates = datesIn(typed?.id ?? args.target, runId);
  const dated = { orgId: config.targetOrgId, dates, org: removalOrg(targetConn, 'sandforge sync') };
  const writer = dates.writing(dated.org, sending, { bringsBack: true });

  /**
   * Whether the run sent a write to the target: the checkpoint it took first
   * is kept once it did, whatever became of the run after, and deleted when
   * it never did.
   */
  let wrote = false;

  // A dry run is the panel's simulation: the same reads, mappings and
  // transforms, then the target asked which records it holds. It never
  // reaches the writer, which refuses to write if anything ever tried.
  // Answering every record "written" instead told nothing a run would not.
  // Each object's batch size, as the engine hands it: the line's for every
  // object of a line, each object's own for a saved configuration.
  const write = async (
    kind: 'insert' | 'update' | 'upsert' | 'delete',
    objectName: string,
    records: Record<string, unknown>[] | string[],
    batchSize: number,
    calls?: Parameters<InsertFn>[3],
    externalIdField?: string,
    options?: UpdateOptions,
  ): Promise<OperationOutcome[]> => {
    if (args.dryRun) throw new Error(`A dry run writes nothing: ${kind} ${objectName} refused.`);
    sayRunFile();
    if (records.length > 0) wrote = true;
    if (kind === 'delete') return writer.delete(objectName, records as string[], batchSize);
    if (kind === 'upsert') {
      const rows = records as Record<string, unknown>[];
      return writer.upsert(objectName, externalIdField ?? 'Id', rows, batchSize, calls);
    }
    if (kind === 'update') {
      return writer.update(objectName, records as Record<string, unknown>[], batchSize, options);
    }
    return writer.insert(objectName, records as Record<string, unknown>[], batchSize, calls);
  };

  const startedAt = new Date().toISOString();

  /** The checkpoint as the gate asked it, and what it would hold and cost. */
  let checkpointAsk: CommandCheckpointAsk | undefined;
  let checkpointPlanned: RunCheckpointEstimate | undefined;
  /** The checkpoint the run took before its first write, once taken. */
  let checkpointTaken: RunCheckpointTaken | undefined;
  /** What became of it once the run ended: kept, or deleted for a run that wrote nothing. */
  let checkpointInfo: RunCheckpointInfo | undefined;

  // What the target runs on the objects the run writes, said once, as its
  // gate first reads it, before anything is written — on a dry run too, as a
  // clone and a seed say it. A dry run into a sandbox whose Apex trigger on
  // the records it inserted touched every parent account said nothing of it.
  let automationRead: ForgeTargetAutomation | undefined;
  let automationSaid = false;
  const sayAutomation = (lines: readonly string[]): void => {
    if (automationSaid) return;
    automationSaid = true;
    log('');
    for (const line of lines) log(line);
  };
  const readTargetAutomation = async (
    objects: readonly string[],
  ): Promise<ForgeTargetAutomation> => {
    try {
      const read = await targetAutomationReader(targetConn).read(args.target, objects);
      automationRead ??= read;
      sayAutomation(
        automationLines(read, args.target, {
          mayMute: relayTakes('--mute-automation'),
          // Sync's writes send Sforce-Auto-Assign: FALSE, and it takes no flag that applies them.
          mayApplyAssignmentRules: false,
        }),
      );
      return read;
    } catch (err: unknown) {
      sayAutomation([
        `target automation: what ${args.target} runs on the objects the run writes could not ` +
          `be read (${err instanceof Error ? err.message : String(err)})`,
      ]);
      throw err;
    }
  };
  // Held, before its first write, to what the target has left of its data
  // storage and of its daily emails, as a clone is: refused past either, with
  // nothing written. Sync wrote until the target refused its records one by
  // one; a dry run says what the run would meet. What it has left is read for
  // the target by its own id, as a seed's and a clone's gates read it: less
  // what runs from this machine wrote to it that it has not counted yet, what
  // it says noted for the gates after it (`storageWritten`).
  const storageOrgId = typed?.id ?? targetSession.orgId;
  const measures: SyncWriteMeasures = {
    readStorage: () => readDataStorage(limitsOfOrg(targetConn, storageOrgId)),
    readApiBudget: () => readApiBudget(targetConn),
    readAutomation: readTargetAutomation,
    readLimits: () => readEmailLimits(targetConn),
    // As the user the run writes as, once something that still runs may send
    // an email: one line of anonymous Apex that sends nothing, never in a
    // production org, which a dry run reads.
    readDeliverability: async () =>
      isProductionTarget(typed) ? NO_APEX_IN_PRODUCTION : readEmailDeliverability(targetConn),
    // The emails go out on --accept-emails alone: nothing else on the line
    // stands for it. The records keep their addresses under
    // --keep-contact-points, or a configuration's keepContactPoints.
    emails: {
      target: args.target,
      accepted: args.acceptEmails,
      keepsAddresses: config.keepContactPoints === true,
      mayMute: !args.muteAutomation,
    },
    confirmAboveRecords: DEFAULT_CONFIRM_ABOVE_RECORDS,
    // What the command sent the target by the time its gate prices the run,
    // as counted: what typed, described and counted it, the automation, the
    // checkpoint's scope and the limits it read, who the run writes as —
    // which a dry run, keeping no file, does not read, and says it would.
    sentBefore: () => requestsSent() + (args.dryRun ? IDENTITY_REQUESTS : 0),
    datesRead: (objects) =>
      dates.readsAtMost(objects) + syncLeftReads(config, args.anonymizationMode, objects),
    // Who the source is read as, once: its request is the source's, no part of these.
    readAs: readAsOnce(sourceConn),
    // And the read of what the target's automation did, as a run ends.
    ...observePartOf(true),
    comparesTarget: config.direction === 'bidirectional',
    targetFields: async (objectApiName) =>
      comparedFieldsOf(await describeTargetFields(objectApiName)),
    ...(checkpoints
      ? {
          checkpointFirst: {
            scope: async (written, running) => {
              checkpointAsk = { written, running };
              checkpointPlanned = await checkpoints.scope(checkpointAsk);
              return checkpointPlanned;
            },
            take: async (planned) => {
              if (!checkpointAsk) throw new Error('its scope was not read');
              const outcome = await checkpoints.take(checkpointAsk, planned, {
                signal: controller.signal,
              });
              if (outcome.taken) {
                checkpointTaken = outcome.checkpoint;
                recorder.checkpoint?.(outcome.checkpoint);
                for (const line of checkpointTakenLines(
                  outcome.checkpoint,
                  args.target,
                  args.muteAutomation,
                )) {
                  say(line);
                }
              }
              return outcome;
            },
          },
        }
      : {}),
  };
  const orgTier = typed
    ? guardTierOf({
        orgType: orgTypeOf({ isSandbox: typed.sandbox, edition: typed.edition }),
        metadata: { edition: typed.edition },
      })
    : ('production' as const);
  /** What the gate measured of the run, for its summary. */
  let gateCheck: SyncWriteCheck | undefined;
  /** Why a simulation's gate could not read what a real run's checkpoint would hold. */
  let checkpointFailed: string | undefined;
  /** Why a real run would be refused for its emails, as a simulation's gate found it. */
  let emailsRefused: RunRefusal | undefined;
  /**
   * Why a real run's gate would refuse it, in that gate's words, for what
   * nothing else a dry run says names — past the target's data storage, its
   * API requests or emails left today: the lines said it, `wouldBeRefused`
   * did not, and a pipeline that read it went on to a run refused.
   */
  let gateRefused: RunRefusal[] = [];
  /**
   * What refused a real run at its gate beside the reason it is refused with,
   * each under its own code, in the order the gate meets them: given under
   * `alsoRefused`, each on its line, as a clone and Autopilot give them.
   * Refused for its mute, the run is refused for each reason of its gate
   * beside it. The first code alone, a CI job that answered it was refused
   * again for the next.
   */
  let alsoRefusedAtGate: RunRefusal[] = [];
  /**
   * Production Guard's question of a sandbox marked Staging, on the last of
   * the gate: a configuration that carries the source's deletions deletes
   * there, as the panel asks of it, however few it finds.
   */
  const stagingOf = (check: SyncWriteCheck | undefined, refused: boolean) =>
    runStagingStop(
      {
        act: 'sync',
        target: args.target,
        organizationId: storageOrgId ?? '',
        deletes: 0,
        others: check?.total ?? 0,
        uncounted: guardedOperationOf(config) === 'delete',
        ...(args.acceptStaging ? { acceptStaging: true } : {}),
      },
      { json: args.json, dryRun: args.dryRun, refused, stopped: controller.signal },
    );
  /** A reason of the gate, in the command's words: the checkpoint's, its flag. */
  const commandWords = (stop: SyncGateStop): RunRefusal => {
    const said = inTheCommandsWords({ go: false, ...stop });
    return said.go ? stop : { code: said.code, message: said.message };
  };
  const gateOver = (
    readAutomation: SyncWriteMeasures['readAutomation'],
    mutePlan?: SyncWriteMeasures['mutePlan'],
  ): SyncWriteGate => ({
    measure: async (counted) => {
      const measured = await measureSyncWrite(counted, {
        ...measures,
        readAutomation,
        ...(mutePlan ? { mutePlan } : {}),
      });
      checkpointFailed = measured.checkpointFailed;
      emailsRefused = measured.runEmails?.gate.stop;
      // Asked as a real run's hold asks it, every reason it would be refused for.
      const stops = syncGateStops(measured, { policy: 'refuse', org: args.target });
      gateRefused = stops
        .filter((stop) => !SAID_APART.has(stop.code))
        .map(({ code, message }) => ({ code, message }));
      // Measured for a real run its mute refused: every reason of its gate
      // refuses it too.
      if (!args.dryRun) {
        const staged = await stagingOf(measured.check, true);
        alsoRefusedAtGate = [...stops.map(commandWords), ...(staged ? [staged] : [])];
      }
      return measured.check;
    },
    hold: async (counted) => {
      const measured = await measureSyncWrite(counted, {
        ...measures,
        readAutomation,
        ...(mutePlan ? { mutePlan } : {}),
      });
      gateCheck = measured.check;
      if (measured.check.apiRequests) writer.limitSmallerCallsBy(measured.check.apiRequests);
      log('');
      for (const line of writeCheckLines(measured.check, args.target, args.source)) log(line);
      for (const line of measured.checkpoint ? checkpointEstimateLines(measured.checkpoint) : []) {
        say(line);
      }
      const answer = await gateSyncWrite(measured, {
        policy: 'refuse',
        org: args.target,
        orgTier,
      });
      const [first, ...others] = syncGateStops(measured, { policy: 'refuse', org: args.target });
      alsoRefusedAtGate = !answer.go && first?.code === answer.code ? others.map(commandWords) : [];
      const staged = await stagingOf(measured.check, !answer.go);
      if (staged && answer.go) return { check: measured.check, answer: { go: false, ...staged } };
      if (staged) alsoRefusedAtGate.push(staged);
      // Taken once the gate let the run through, the flags the answer a
      // question would have had, and before the mute's lease: refused, it
      // refuses the run with nothing assigned and nothing written.
      return {
        check: measured.check,
        answer: inTheCommandsWords(
          await takeSyncCheckpoint(measured, answer, measures.checkpointFirst),
        ),
        rowBytes: rowBytesOf(measured.plan),
      };
    },
  });
  // Asked to mute, the run's gate plans the mute from what the target runs on
  // the objects it writes, measures what still runs, and takes the lease
  // once it lets the run write and took the checkpoint asked first. The run
  // gives it back once its last write is through, before it reads back the
  // record types the target gave; it is given back again as the run ends, and
  // answers the same.
  const muting =
    args.muteAutomation && !args.dryRun
      ? mutingSyncWriteGate(
          gateOver,
          measures.readAutomation,
          async (read) => {
            const planned = await muteForRun(async () => muteOrgOf(targetConn), read, {
              writes: syncRunWrites,
            });
            for (const line of muteLines(planned.muted, args.target)) log(`  ${line}`);
            return planned;
          },
          `sandforge sync ${runId}`,
          { target: args.target },
        )
      : undefined;
  // What a run with --mute-automation would assign, silence, leave running
  // and lift beside, read as the run's gate reads it, once, nothing assigned:
  // a dry run measures what still runs, as a real run's gate does, so that
  // the checkpoint it says holds what a real run's would, and what the mute
  // keeps quiet creates nothing there.
  let dryRunMute: Promise<{ planned?: RunMute; refused?: RunRefusal }> | undefined;
  /** That mute once planned: what its gate prices the lease of a real run at. */
  let dryRunPlanned: RunMute | undefined;
  const planDryRunMute = (): Promise<{ planned?: RunMute; refused?: RunRefusal }> =>
    (dryRunMute ??= (async () => {
      const objects = config.objects.map((object) => object.objectApiName);
      const read = await measures
        .readAutomation(objects)
        .catch((err: unknown) => ({ unread: err instanceof Error ? err.message : String(err) }));
      try {
        const planned = await muteForRun(async () => muteOrgOf(targetConn), read, {
          writes: syncRunWrites,
        });
        for (const line of muteLines(planned.muted, args.target)) log(line);
        dryRunPlanned = planned;
        return { planned };
      } catch (err: unknown) {
        if (!isMuteRefusedError(err)) throw err;
        log(wouldBeRefusedLine(err.refusal));
        return { refused: err.refusal };
      }
    })());
  const liftedByMute = async () => (await planDryRunMute()).planned?.lends;
  const readingTheDryRunMute: SyncWriteMeasures['readAutomation'] = async (objects) => {
    const view = (await planDryRunMute()).planned?.automation;
    return view && objects.every((name) => view.objectsRead.includes(name))
      ? automationOf(view, objects)
      : measures.readAutomation(objects);
  };
  const heldGate: SyncWriteGate =
    muting?.gate ??
    (args.dryRun && args.muteAutomation
      ? gateOver(readingTheDryRunMute, () => dryRunPlanned?.plan)
      : gateOver(measures.readAutomation));
  // The run's file named as its gate lets it write, never before. Let
  // through, what it is about to write is noted for a gate of the same target
  // to take off until its end is noted: a seed or a clone started while a
  // sync wrote read room the sync was taking.
  const writeGate: SyncWriteGate = {
    measure: (counted) => heldGate.measure(counted),
    hold: async (counted) => {
      const held = await heldGate.hold(counted);
      if (held.answer.go) {
        sayRunFile();
        if (!args.dryRun && storageOrgId !== undefined) {
          noteRunBegun(
            { action: 'sync_execute', orgId: storageOrgId, operationId: runId },
            {
              mb: held.check.storage.estimateMB,
              ...(held.rowBytes ? { rowBytes: held.rowBytes } : {}),
            },
          );
        }
      }
      return held;
    },
  };
  /** Whether what the run wrote was noted for the storage gates of its target. */
  let writtenNoted = false;
  /**
   * Note, once, as the run ends however it ends, what it created less what it
   * deleted, under its id: the next storage gate of the target takes it off
   * until Salesforce has counted it, and no longer as still writing. A sync
   * from the command line noted nothing, even at its end.
   */
  const noteWritten = (): void => {
    if (writtenNoted || storageOrgId === undefined) return;
    writtenNoted = true;
    noteRunWritten({
      action: 'sync_execute',
      orgId: storageOrgId,
      operationId: runId,
      objects: [
        ...kept.created().map(({ objectApiName, ids }) => ({
          ...emptyCounts(objectApiName),
          created: ids.length,
        })),
        ...kept.deletions().map(({ objectApiName, ids }) => ({
          ...emptyCounts(objectApiName),
          deleted: ids.length,
        })),
      ],
    });
  };
  /** What the run muted of the target's automation, once it ended. */
  let mutedAutomation: MutedAutomation | undefined;

  // A configuration that copies files replaces a changed attachment where
  // Production Guard lets Sync delete in the target, as the panel's run does:
  // judged on what the org says it is, nowhere when it will not say. A dry run
  // finds the files as the run would, deleting none.
  let fileDeps: SyncFileDeps | undefined;
  if (config.files !== undefined) {
    const deletes = typed ? cliAllowsDeletes(typed) : false;
    fileDeps = cliFileDeps(
      config,
      sourceConn,
      targetConn,
      saved?.fileStore(orgs),
      deletes,
      args.maxRecordsPerObject,
    );
    fileDeps.copy = datedWrites(fileDeps.copy, () => dated);
    if (args.dryRun && fileDeps.deleteFromTarget) {
      fileDeps = {
        ...fileDeps,
        deleteFromTarget: async (objectApiName) => {
          throw new Error(`A dry run writes nothing: delete ${objectApiName} refused.`);
        },
      };
    }
  }

  /** The objects of the source whose read `--max-records-per-object` stopped short. */
  const readCuts = new Map<string, ReadCut>();
  const noteReadCut = (objectApiName: string, read: number): void => {
    readCuts.set(objectApiName, { objectApiName, read, bound: args.maxRecordsPerObject });
  };
  /** Said on stderr, a line each, whatever the output: a pipeline's log keeps stderr. */
  const sayReadCuts = (): void => {
    const lines = readCutLines([...readCuts.values()], args);
    if (lines.length > 0) process.stderr.write(`${lines.map(saidLine).join('\n')}\n`);
  };
  const readCutJson = (): { readCut?: ReadCut[] } =>
    readCuts.size > 0 ? { readCut: [...readCuts.values()] } : {};

  const orchestrator = new SyncOrchestrator({
    ...(args.dryRun ? {} : { creations: recorder, runUser }),
    // What it deletes of the relations of contacts goes for good: kept for its removal to make again.
    ...keepingRelations(overwrites, recorder),
    look,
    // The personal data of the rows anonymized in the mode everything, or as
    // the configuration says: keyed by the salt read above, or one of the
    // run's own, the source's classification read for the objects it writes.
    anonymization: syncAnonymizationOf(
      args.anonymizationMode,
      commandLineSaltKeeper(process.env, args.saltFile),
      toolingReadOf(sourceConn),
      syncNamesOf(sourceConn),
    ),
    // The run's cancel, which a Ctrl-C aborts, as the panel's Cancel aborts
    // its run's: it stops before its next object, its writer before its next call.
    signal: controller.signal,
    // The runs kept before it, a dry run's too: those of a saved configuration
    // that stopped part way, and the copies any of them made that it links to.
    earlierRuns: cliEarlierRuns(
      runs,
      typed,
      args.target,
      saved && args.store !== undefined ? resolvePath(args.store) : undefined,
      orgs,
    ),
    onKeysToLeave: (keys) => keysToLeaveLines(keys).forEach((line) => say(`anonymize: ${line}`)),
    ...(fileDeps ? { files: fileDeps } : {}),
    // A saved configuration's watermarks, kept in its store, and what a delta
    // run asks both orgs beside its reads: the panel's. And which record of
    // the target each record its runs wrote became, which a later run points
    // its lookups by.
    ...(saved && args.store !== undefined
      ? {
          idMap: pairs,
          // One run of it at a time: two jobs sharing the store created the same records twice.
          runLock: syncRunLockIn({
            storagePath: args.store,
            ranFrom: 'commandLine',
            target: typed?.id ?? args.target,
            isSaved: (configId) => saved.isSaved(configId),
            log: (line) => process.stderr.write(`${saidLine(line)}\n`),
          }),
        }
      : {}),
    ...(saved
      ? {
          deltaStore: saved.deltaStore(orgs),
          ownWrites: saved.ownWritesStore(orgs),
          deltaReads: orgDeltaReads(
            {
              query: async (q, options) => sourceConn.query<Record<string, unknown>>(q, options),
              queryMore: async (url) => sourceConn.queryMore<Record<string, unknown>>(url),
              serverTime: async () => (await sourceConn.soap.getServerTimestamp()).timestamp,
            },
            {
              query: async (q) => targetConn.query<Record<string, unknown>>(q),
              queryMore: async (url) => targetConn.queryMore<Record<string, unknown>>(url),
            },
            controller.signal,
          ),
        }
      : {}),
    dataSync: new DataSync({
      insert: (object, records, size, calls) => write('insert', object, records, size, calls),
      update: (objectName, records, batchSize, options) =>
        write('update', objectName, records, batchSize, undefined, undefined, options),
      upsert: (objectName, externalIdField, records, batchSize, calls) =>
        write('upsert', objectName, records, batchSize, calls, externalIdField),
      delete: (objectName, recordIds, batchSize) =>
        write('delete', objectName, recordIds, batchSize),
      describeTargetFields,
      refusalReads: refusalReadsOf(targetConn),
      runningUser: async () => (await targetConn.identity()).user_id,
      limitNotes: (objectName, operations) => writer.limitNotes(objectName, operations),
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    // Each to the bound of the line, the objects of the source it cut short
    // kept for the summary.
    querySource: buildQueryFn(sourceConn, args.maxRecordsPerObject, noteReadCut),
    sourceBound: { records: args.maxRecordsPerObject, onCut: noteReadCut },
    queryTarget: targetByKey({
      pages: {
        query: async (q) => targetConn.query<Record<string, unknown>>(q),
        queryMore: async (url) => targetConn.queryMore<Record<string, unknown>>(url),
      },
      describe: describeTargetFields,
      signal: controller.signal,
    }),
    // An encrypted field the source's user reads masked is left out of every
    // record, as the panel leaves it out.
    maskedSourceFields: maskedEncryptedFields(
      viewsEncryptedDataOnce(rowsReadFrom(sourceConn)),
      sourceFields,
    ),
    sourceFields,
    findInTarget: targetLookup({
      query: async (q) => targetConn.query<Record<string, unknown>>(q),
      queryMore: async (url) => targetConn.queryMore<Record<string, unknown>>(url),
    }),
    bulkThreshold: bulkExecutor.getThreshold(),
    // The parents its objects' lookups name written first.
    describeTargetFields,
    // The same, asked of the org again once the mute's lease assigned a
    // permission set, which may have opened record types to the user.
    describeTargetFieldsAgain: async (objectApiName) =>
      targetWriteFieldsOf(await targetConn.sobject(objectApiName).describe(), keyPrefixes),
    // The lease the gate took, given back once the last write is through.
    leaseOfTheGate: () => muting?.lease(),
    // What reads back the record types the target gave the records the run
    // created without one, once its writes are through.
    queryTargetRows: targetRows,
    // The tasks the target writes for the run's emails are the run's: it keeps no value of them.
    ...(keeper ? { madeForTheRun: madeForTheRunBy(keeper) } : {}),
    // The currency a dry run counts the platform's own relations in is this user's.
    runningUser: async () => (await targetConn.identity()).user_id,
    // What it writes, counted before the first write and held to the gate,
    // and what an earlier run of a saved configuration copied, left as it is.
    countSource: cliCountFn(sourceConn, args.maxRecordsPerObject),
    countPersonAccounts: cliPersonAccountsFn(sourceConn),
    readSourceIds: cliSourceIdsFn(sourceConn),
    querySourceRows: rowsReadFrom(sourceConn),
    readSourceRows: sourceRowsOver(
      {
        query: async (q) => sourceConn.query<Record<string, unknown>>(q),
        queryMore: async (url) => sourceConn.queryMore<Record<string, unknown>>(url),
      },
      args.maxRecordsPerObject,
    ),
    writeGate,
    // What a simulation cannot evaluate, listed beside what it predicts: the
    // target's validation rules, as the panel reads them, but those its user is
    // exempt from or its mute lifts. Each has its formula, which tells a rule
    // that refuses only a change, and the fields that reads, which tell one on
    // an email or a phone the run writes unreachable.
    readValidationRules: rulesMetOver(targetConn, args.muteAutomation ? liftedByMute : undefined),
    // Both orgs' currencies, as the panel reads them: a row in one the target
    // does not hold active goes in its corporate currency, its amounts
    // converted at the source's rates.
    currencies: () =>
      readRunCurrencies(
        async (soql) => (await sourceConn.query<Record<string, unknown>>(soql)).records,
        async (soql) => (await targetConn.query<Record<string, unknown>>(soql)).records,
        {
          source: async (soql) =>
            (await sourceConn.tooling.query<Record<string, unknown>>(soql)).records,
          target: async (soql) =>
            (await targetConn.tooling.query<Record<string, unknown>>(soql)).records,
        },
      ),
    // Both orgs' standard price books, as the panel reads them: the source's
    // matched to the target's, and the prices written as the platform takes
    // them.
    standardPricebooks: () =>
      readStandardPricebooks(
        async (soql) => (await sourceConn.query<Record<string, unknown>>(soql)).records,
        async (soql) => (await targetConn.query<Record<string, unknown>>(soql)).records,
      ),
    // Both orgs' record types, as the panel reads them: a record's type is
    // mapped to the target's of the same object and API name.
    recordTypes: () =>
      readSyncRecordTypes(
        {
          query: async (q) => sourceConn.query<Record<string, unknown>>(q),
          queryMore: async (url) => sourceConn.queryMore<Record<string, unknown>>(url),
        },
        {
          query: async (q) => targetConn.query<Record<string, unknown>>(q),
          queryMore: async (url) => targetConn.queryMore<Record<string, unknown>>(url),
        },
      ),
  });

  if (args.dryRun) {
    log('\nsimulating… (DRY-RUN: nothing is written)');
    const simulated = await orchestrator.simulate(config);
    const simulation: SyncSimulationResult = {
      ...simulated,
      ...(checkpointPlanned ? { checkpoint: checkpointPlanned } : {}),
    };
    // What a run with --mute-automation would assign, silence, leave running
    // and lift beside, said in the summary as in the lines.
    const { planned, refused: muteRefused } = args.muteAutomation ? await planDryRunMute() : {};
    // Why a real run's checkpoint would be refused, in the command's words.
    const checkpointRefused =
      checkpointFailed ??
      (checkpointPlanned?.refusal ? checkpointRefusedWords(checkpointPlanned.refusal) : undefined);
    const unwritable = simulation.writeCheck?.unwritable ?? [];
    const stagingRefused = await stagingOf(simulation.writeCheck, true);
    // Each with the code a real run is refused with: the words alone, a
    // pipeline could not tell one refusal from another. In the order a real
    // run meets them, its mute then its gate's: the first is the one it is
    // refused with.
    const wouldBeRefused = [
      dryTarget?.production,
      ...simulationRefusals(simulation),
      muteRefused,
      unwritable.length > 0
        ? {
            code: 'SYNC_TARGET_UNWRITABLE',
            message: unwritableRefusal(unwritable, args.target, simulation.writeCheck?.heldBack),
          }
        : undefined,
      checkpointRefused !== undefined
        ? { code: CHECKPOINT_REFUSED, message: checkpointRefused }
        : undefined,
      ...gateRefused,
      emailsRefused,
      stagingRefused,
    ].filter((reason): reason is RunRefusal => reason !== undefined);
    const elapsed = elapsedSince(t0);
    // What it ends on, last on stderr under --json: what a real run would
    // write, and its line or what would refuse it. A stopped one says none.
    const verdict =
      simulation.cancelled === true
        ? undefined
        : syncDryRunVerdict(argv, args.target, simulation, wouldBeRefused);
    // An object the bound cut short, which a real run would copy in part.
    sayReadCuts();
    // Read as the run reads, to the same bound, the dry run copies part of
    // what the run would: under --fail-on-partial it ends on 3 as the run
    // does. It ended on 0, and a pipeline that gated its run on the dry run
    // went on to copy part of the object. Refused before its first write, or
    // stopped on an error a read met, the run ends on 1, and so does this.
    const partial = statusWithReadCuts('success', [...readCuts.values()]);
    const stopped = simulation.error !== undefined && simulation.cancelled !== true;
    endWith(
      dryRunExit(wouldBeRefused, stopped ? FAILED_EXIT : runExitCode(partial, args.failOnPartial)),
    );
    if (args.json) {
      // Each on its line on stderr too, as a seed's dry run says them.
      for (const refusal of wouldBeRefused) say(wouldBeRefusedLine(refusal));
      for (const line of syncForGoodLines(simulation.objects)) say(line);
      for (const line of keysAsReadLines(simulation.anonymization ?? {})) say(`anonymize: ${line}`);
      process.stdout.write(
        `${JSON.stringify({ tool: 'sandforge-sync', source: args.source, target: args.target, dryRun: true, ...sfdmuJson(exported), ...anonymizationJson(simulation.anonymization), simulation, ...(leftAside.length > 0 ? { leftAside } : {}), ...(automationRead ? { targetAutomation: automationRead } : {}), ...readCutJson(), ...dryRunMuteOf(planned), ...(checkpointPlanned ? { checkpoint: checkpointPlanned } : {}), apiRequests: syncApiRequestsJson(simulation.writeCheck?.apiRequests, requestsSent()), ...wouldBeRefusedJson(wouldBeRefused), elapsedMs: elapsed }, null, 2)}\n`,
      );
      if (verdict) sayDryRunVerdict(verdict, say);
      return;
    }
    const muteAssigns = (planned?.plan?.assign.length ?? 0) > 0;
    for (const line of simulationLines(
      simulation,
      args.target,
      muteAssigns,
      checkpointRefused,
      emailsRefused?.message,
      args.source,
      anonymizes,
    )) {
      log(line);
    }
    // The fields it would anonymize, by object, and the salt: names and counts.
    for (const line of simulation.anonymization
      ? syncAnonymizationLines(simulation.anonymization)
      : []) {
      log(line);
    }
    const owed = textsOwedSaid(simulation.objects);
    if (owed !== undefined) log(`  ${owed}`);
    if (stagingRefused) log(`  ${wouldBeRefusedLine(stagingRefused)}`);
    log(`\ndone in ${elapsed}ms`);
    if (verdict) sayDryRunVerdict(verdict, say);
    return;
  }

  log('\nexecuting… (REAL)');
  // Named on stderr as the gate lets the run write (`sayRunFile`).
  const runFilePath = runs?.pathOf(runId);
  // Ctrl-C stops the run before its next call, as Cancel does in the panel:
  // what it wrote is kept, its file ended. Again, it ends the command at once,
  // and the file, without its end, reads as a run stopped part way. A SIGTERM
  // — a CI job cancelled or timed out — or a SIGHUP stops it the same way.
  let interrupted: StopSignal | undefined;
  /** Whether its last write is through: a stop has nothing left to keep from it. */
  let over = false;
  const interrupt = (signal: StopSignal): void => {
    interrupted = signal;
    const stops = 'the run stops before its next call, and its file keeps what it created';
    sayInterrupted(over ? workOverWords('the run') : stops, signal);
    if (!over) controller.abort();
  };
  hold(onStopSignal(interrupt));
  /**
   * Keep the checkpoint the run took first once it sent a write, whatever
   * became of it after; delete it when it sent none. Once, as the run ends.
   */
  const settleCheckpoint = async (): Promise<void> => {
    if (!checkpoints || !checkpointTaken || checkpointInfo) return;
    checkpointInfo = await settleCommandCheckpoint(
      checkpoints,
      checkpointTaken,
      wrote,
      args.target,
      say,
    );
  };
  let result: Awaited<ReturnType<typeof orchestrator.execute>>;
  /** How the run ended, as its file's last line says it: a failure unless it returned. */
  let ending: { status: 'success' | 'partial' | 'failure'; cancelled?: boolean } = {
    status: 'failure',
  };
  /** A line its file refused, which stopped the run before the call it named. */
  let fileStop: RunFileStop<typeof result> | undefined;
  try {
    result = await orchestrator.execute(config).finally(async () => {
      mutedAutomation = await muting?.release();
    });
    if (writtenOver) result = await writtenOver.said(result);
    over = true;
    if (mutedAutomation) result = { ...result, mutedAutomation };
    fileStop = runFileStopOf(result, {
      unkept: await runFile?.flush(),
      interrupted: interrupted !== undefined,
      callRefused: writerCalls.callRefused(),
      ...syncWrites(result, kept),
    });
    if (fileStop?.sentNothing) throw new SyncRunRefused(fileStop.message, result, fileStop.code);
    if (fileStop) result = { ...fileStop.result, error: fileStop.message };
    // Partial when the bound cut a read, in its file as in its summary and
    // its exit code: the file ended on success for a run that copied part.
    ending = {
      status: statusWithReadCuts(result.status, [...readCuts.values()]),
      ...(result.cancelled ? { cancelled: true } : {}),
    };
    await settleCheckpoint();
  } catch (thrown: unknown) {
    const err = asCountRefusal(thrown);
    // Refused before its first write: nothing was written.
    overwrites?.close();
    // Its checkpoint kept once it wrote, deleted when it wrote nothing: its
    // lease refused after the take among them.
    await settleCheckpoint();
    if (!(err instanceof SyncRunRefused)) {
      await runFile?.end(ending);
      noteWritten();
      if (runFilePath !== undefined && existsSync(runFilePath)) {
        process.stderr.write(
          `the run stopped on an error; what it created is kept in ${runFilePath}, and ` +
            `--remove ${typedWord(runFilePath)} deletes it, and gives back what it wrote over\n`,
        );
      }
      throw err;
    }
    noteWritten();
    // Stopped while it took the checkpoint first, it ends as a stopped run ends.
    const stopped = err.code === RUN_CANCELLED;
    const [refused, ...also] = stopped
      ? [err]
      : lostSessionFirst<RunRefusal>([err, ...alsoRefusedAtGate]);
    if (args.json) {
      // Each reason on its line on stderr too, as a refused Seed run says
      // them: a log that keeps stderr alone shows why nothing was written.
      if (!stopped) process.stderr.write(`${[refused, ...also].map(refusedLine).join('\n')}\n`);
      process.stdout.write(
        `${JSON.stringify(
          {
            tool: 'sandforge-sync',
            source: args.source,
            target: args.target,
            dryRun: false,
            ...sfdmuJson(exported),
            ...anonymizationJson(),
            refused: { code: refused.code, message: refused.message },
            ...(also.length > 0 ? { alsoRefused: also } : {}),
            ...(gateCheck ? { writeCheck: gateCheck } : {}),
            ...(checkpointInfo ? { checkpoint: checkpointInfo } : {}),
            apiRequests: syncApiRequestsJson(gateCheck?.apiRequests, requestsSent()),
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      log('');
      for (const line of stopped ? [err.message] : [refused, ...also].map(refusedLine)) log(line);
    }
    process.exit(stopped ? stopExitCode(interrupted ?? 'SIGINT') : 1);
  }
  await runFile?.end(ending);
  noteWritten();
  overwrites?.close();
  const unkept = await runFile?.flush();
  if (fileStop) process.stderr.write(`${refusedLine(fileStop)}\n`);
  if (unkept !== undefined) {
    process.stderr.write(
      `what the run created could not all be written to ${runFilePath ?? 'its file'} ` +
        `(${saidLine(unkept)}): --remove deletes it, given the --json summary\n`,
    );
  }
  const elapsedMs = elapsedSince(t0);
  const created = kept.created();
  const lastWrittenAt = kept.lastWrittenAt();
  const firstWrittenAt = kept.firstWrittenAt();
  const lastWriteAt = kept.lastWriteAt();
  const pauses = kept.pauses();
  const overwritten = kept.overwritten();
  const deleted = kept.deletions();
  const lost = kept.broughtBackNoMore();
  const relationsKept = kept.keptRelations();
  // The org's own id, so --remove takes the run back from it and no other,
  // whatever alias names it then.
  const targetOrgId =
    created.length > 0 || overwritten.length > 0 || deleted.length > 0
      ? (typed?.id ?? (await organizationIdOf(targetConn)))
      : undefined;
  const keptInFile = runFilePath !== undefined && existsSync(runFilePath) ? runFilePath : undefined;
  // The objects it copied in part, the bound having cut their read: said,
  // and the run partial.
  sayReadCuts();
  const ended = statusWithReadCuts(result.status, [...readCuts.values()]);
  // A stop that came as its last write went in kept nothing from a run that lost no record.
  const cutShort = result.cancelled === true || ended !== 'success';
  const cut = controller.signal.aborted && cutShort ? interrupted : undefined;
  const exit = cut ? stopExitCode(cut) : runExitCode(ended, args.failOnPartial);
  /** Say, last, what a run that went to its end left out, and why; whether it said anything. */
  const sayWhatIsMissing = (): boolean =>
    cut === undefined &&
    sayPartialRun({ status: ended, exit, leftOut: leftOutOfTheSync(result.objectResults) });
  // What the target's automation did because of a run that created or wrote
  // over a record, read once its last write is through, its mute given back
  // and its checkpoint settled: said after its summary, kept in its entry and
  // its --json (`orgReactionCli.ts`).
  const orgReaction =
    targetOrgId !== undefined && [...created, ...overwritten].some(({ ids }) => ids.length > 0)
      ? await syncOrgReaction({
          conn: targetConn,
          target: args.target,
          organizationId: targetOrgId,
          run: {
            runId: kept.runId,
            startedAt,
            created,
            overwritten,
            ...(firstWrittenAt ? { firstWrittenAt } : {}),
            ...(lastWriteAt ? { lastWriteAt } : {}),
            ...(lastWrittenAt ? { lastWrittenAt } : {}),
          },
          automation: automationRead,
          runUserId: runUserSaid,
          ...(mutedAutomation ? { muted: mutedAutomation } : {}),
          sent: requestsSent,
          gate: gateCheck?.apiRequests,
          interrupted: interrupted !== undefined,
        })
      : undefined;
  if (!args.dryRun && typed) {
    auditSyncRun(
      kept.runId,
      typed.id,
      { ...result, status: ended },
      targetSession,
      orgReaction && auditOrgReactionOf(orgReaction),
    );
  }

  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          tool: 'sandforge-sync',
          source: args.source,
          target: args.target,
          ...(targetOrgId ? { targetOrgId } : {}),
          // The saved configuration that ran: --remove tells its store.
          ...(saved ? { configId: config.id } : {}),
          ...(leftAside.length > 0 ? { leftAside } : {}),
          dryRun: args.dryRun,
          ...sfdmuJson(exported),
          ...anonymizationJson(result.anonymization),
          startedAt,
          finishedAt: new Date().toISOString(),
          // How it ended, partial when the bound cut a read, as its status
          // line and its exit code say: "success" under --json hid the cut
          // from a pipeline that read the summary.
          result: {
            ...result,
            status: ended,
            ...(runUserSaid !== undefined ? { runUserId: runUserSaid } : {}),
          },
          // What the target's automation did after the run, as it ended.
          ...orgReactionJson(orgReaction),
          // Each object whose read the bound stopped short: copied in part.
          ...readCutJson(),
          // The checkpoint it took of what it writes before its first write
          // (--checkpoint-first): kept, or deleted once it wrote nothing.
          ...(checkpointInfo ? { checkpoint: checkpointInfo } : {}),
          // Its requests: what its gate priced, and what it sent.
          apiRequests: syncApiRequestsJson(gateCheck?.apiRequests, requestsSent()),
          created: {
            runId: kept.runId,
            ...(lastWrittenAt ? { lastWrittenAt } : {}),
            // When it first and last wrote, by this machine's clock: where
            // the sweep of its removal starts and stops looking.
            ...(firstWrittenAt ? { firstWrittenAt } : {}),
            ...(lastWriteAt ? { lastWriteAt } : {}),
            // When it was not writing since its last creation: --remove keeps
            // what was changed then, and takes back what it wrote again.
            ...(pauses ? { pauses } : {}),
            // Its file, which --remove takes it back from too.
            ...(keptInFile ? { runFile: keptInFile } : {}),
            // The key each object matched on, written as read: --verify
            // counts no address of it as one the run should have hidden.
            matchFields: syncMatchFieldsOf(config.objects),
            objects: created,
            // What it wrote over, by id, and the backup its values went to.
            ...(overwritten.length > 0 ? { overwritten } : {}),
            // Of all of them, those someone changed as it wrote: --remove keeps them.
            ...kept.theirs(),
            // What it deleted as the source had, by id: what --remove brings
            // back from the recycle bin, and which of those it no longer can.
            ...(deleted.length > 0 ? { deleted } : {}),
            ...(lost.length > 0 ? { notComingBack: lost } : {}),
            // Of relations of contacts among them, those it can make again.
            ...(relationsKept ? { relationsKept } : {}),
          },
          elapsedMs,
        },
        null,
        2,
      )}\n`,
    );
    for (const line of orgReactionSaid(orgReaction, 'sync', keptInFile, args.target)) say(line);
    if (interrupted && !cut) say(stopCutNothingLine('the run'));
    // A run stopped, or relayed, ends on no such lines: its refusals are said all the same.
    if (!sayWhatIsMissing()) for (const line of refusedLinesOf(result.objectResults)) say(line);
    endWith(exit);
    return;
  }

  const objects = (result as { objectResults?: unknown[] }).objectResults ?? [];
  // Partial when the bound cut a read, as the exit code takes it.
  log(`\nstatus:  ${ended}`);
  for (const line of mutedAutomation ? muteLines(mutedAutomation, args.target) : []) log(line);
  for (const entry of objects as Array<Record<string, unknown>>) {
    log(`  ${objectCountsLine(entry as Partial<SyncObjectResult> & { objectApiName: string })}`);
    // Not inserted a second time: an earlier run of the configuration copied them.
    const copiedBefore = entry.alreadyCopied as number | undefined;
    for (const line of earlierCopiesLines(copiedBefore, anonymizes)) log(`      ${line}`);
    // Nor those an earlier run linked rather than copied.
    for (const line of alreadyLinkedLines(entry as Partial<SyncObjectResult>)) {
      log(`      ${line}`);
    }
    // `errors` is a list of strings on SyncObjectResult, not of objects: the
    // first refusals, and every line on what the run held back or wrote
    // without a field, which a refusal per record would push out of sight.
    for (const line of objectErrorLines((entry.errors as string[] | undefined) ?? [])) {
      log(`      ${line}`);
    }
    // The records linked to one the target holds, and those written without
    // a lookup: none of them a refusal, said after the refusals.
    for (const line of objectWrittenLines(entry as Partial<SyncObjectResult>)) {
      log(`      ${line}`);
    }
    // The rows written in another currency, and what became of their amounts.
    for (const line of objectCurrencyLines(
      entry.currenciesReplaced as CurrencyReplaced[] | undefined,
    )) {
      log(`      ${line}`);
    }
    // The standard price book matched, and the prices read in a currency the
    // target lacks and how each went.
    for (const line of objectPriceLines(
      entry.pricesSettled as PriceCurrencySettled[] | undefined,
      entry.standardPricebookMatched === true,
    )) {
      log(`      ${line}`);
    }
    const files = entry.files as
      | { copied?: number; versions?: number; failed?: number }
      | undefined;
    if (files) {
      log(
        `      files: ${files.copied ?? 0} copied, ${files.versions ?? 0} version(s) added, ` +
          `${files.failed ?? 0} failed`,
      );
    }
    const delta = entry.delta as SyncDeltaOutcome | undefined;
    if (delta) log(`      ${deltaLine(delta)}`);
  }
  // The record types the target gave the records the run created without
  // one, as the first of them were read back once its writes were through.
  for (const line of recordTypeGivenOfObjectsLines(
    objects as ReadonlyArray<{ recordTypeGiven?: RecordTypeGiven }>,
    false,
  )) {
    log(`  ${line}`);
  }
  // Said once for the run, as Forge's command line says it.
  for (const line of contactPointLines(
    (result as { contactPoints?: ForgeContactPointsReport }).contactPoints,
  )) {
    log(`  ${line}`);
  }
  for (const line of [...matchedLines(result.matched), ...relatedLines(result.related)]) {
    log(`  ${line}`);
  }
  // And what it anonymized, by object, with the salt: names and counts.
  for (const line of result.anonymization ? syncAnonymizationLines(result.anonymization) : []) {
    log(`  ${line}`);
  }
  for (const line of historyLeftLines(result.anonymization?.historyLeft, args.target)) {
    log(`  ${line}`);
  }
  const owed = textsOwedSaid(objects as Parameters<typeof textsOwedSaid>[0]);
  if (owed !== undefined) log(`  ${owed}`);
  const count = created.reduce((sum, object) => sum + object.ids.length, 0);
  const wroteOver = overwritten.reduce((sum, object) => sum + object.ids.length, 0);
  const backups = join(backupDir, 'backups');
  for (const line of syncEndLines({
    target: args.target,
    created: count,
    over: wroteOver,
    backups,
    keptInFile,
  }))
    log(line);
  for (const line of orgReactionSaid(orgReaction, 'sync', keptInFile, args.target)) log(line);
  log(`\ndone in ${elapsedMs}ms`);
  if (interrupted && !cut) say(stopCutNothingLine('the run'));
  sayWhatIsMissing();
  // A run whose every record the target refused exited 0, as one that wrote
  // them all; and one that read part of an object, as one that read it whole.
  endWith(exit);
}

// ─── --remove ────────────────────────────────────────────────────────────────

/** What `--remove` was given; `--sweep-late` and `--sweep-untied` among it, with `--sweep`. */
export interface RemoveArgs extends SweepClassArgs, AcceptedArgs {
  /**
   * The summary a run printed with `--json`, saved to a file; or the run's
   * file, or its id, which the command keeps in its directory.
   */
  summaryPath: string;
  /** sf CLI alias of the org the run wrote to. */
  target: string;
  /** Remove also the records changed since the run. */
  includeChanged: boolean;
  /** Remove although the target runs automation as the removal writes, or could not say what. */
  acceptAutomation: boolean;
  /** Mute the target's automation for the removal, through its own bypass (`--mute-automation`). */
  muteAutomation: boolean;
  /** Print the removal as JSON on stdout, every other line on stderr. */
  json: boolean;
  /** The store of the saved configuration the run was of, which the removal tells. */
  store?: string;
  /** Sweep first what the target's automation created during the run. */
  sweep: boolean;
  /** List what a sweep would delete, and delete nothing. */
  sweepList: boolean;
  /** Remove the rest when the user may not delete some of the run's objects; else stop. */
  leaveUndeletable: boolean;
  /** Say what the removal would do, and do nothing. Absent unless given. */
  preview?: true;
}

/** The flags a removal reads. */
const REMOVE_FLAGS: ReadonlySet<string> = new Set([
  '--remove',
  '--target',
  '--preview',
  '--include-changed',
  '--accept-automation',
  '--mute-automation',
  '--store',
  '--sweep',
  '--sweep-list',
  ...SWEEP_CLASS_FLAGS,
  '--leave-undeletable',
  ...ACCEPT_FLAGS,
  ACCEPT_STAGING,
  '--json',
]);
const REMOVE_VALUE_FLAGS = new Set(['--remove', '--target', '--store', ...ACCEPT_FLAGS]);

/** Read the command line of a removal, or explain why it cannot be read. */
export function parseRemoveArgs(argv: string[]): RemoveArgs {
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (REMOVE_VALUE_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (arg === '--dry-run') {
      // A removal that ignored it would give back and delete for real.
      process.stderr.write(
        '--remove does not take --dry-run: a removal that did not read it would write for ' +
          'real. --preview says what the removal would do, and writes nothing. Run with --help.\n',
      );
      process.exit(2);
    }
    if (!REMOVE_FLAGS.has(arg)) {
      process.stderr.write(
        `--remove takes --target, --preview, --include-changed, --accept-automation, ` +
          `--mute-automation, --store, --sweep, --sweep-late, --sweep-untied, --sweep-list, ` +
          `--leave-undeletable, ${ACCEPT_STAGING}, ` +
          `${ACCEPT_FLAGS.join(', ')} and --json, not "${arg}". Run with --help.\n`,
      );
      process.exit(2);
    }
  }
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 && at + 1 < args.length ? args[at + 1] : undefined;
  };
  refuseTwoValues(args, REMOVE_VALUE_FLAGS);
  const summaryPath = get('--remove');
  const target = get('--target');
  const store = get('--store');
  if (args.includes('--store') && (!store || REMOVE_FLAGS.has(store))) {
    process.stderr.write('--store wants the directory the configuration of the run is kept in.\n');
    process.exit(2);
  }
  if (!summaryPath || !target || REMOVE_FLAGS.has(summaryPath) || REMOVE_FLAGS.has(target)) {
    process.stderr.write(
      '--remove takes the file a run printed its --json summary to, or the run file it named ' +
        'as it began, or its run id, and --target the org the run wrote to. Run with --help.\n',
    );
    process.exit(2);
  }
  if (args.includes('--sweep') && args.includes('--sweep-list')) {
    process.stderr.write(
      '--sweep deletes and --sweep-list only lists: give one of them. Run with --help.\n',
    );
    process.exit(2);
  }
  if (args.includes('--preview') && args.includes('--sweep-list')) {
    process.stderr.write(
      '--preview writes nothing, and --sweep-list lists what a sweep would delete: give ' +
        '--preview without it, or with --sweep. Run with --help.\n',
    );
    process.exit(2);
  }
  const classes = sweepClassArgsOf(args);
  if ('refusal' in classes) {
    process.stderr.write(`${classes.refusal} Run with --help.\n`);
    process.exit(2);
  }
  return {
    summaryPath,
    target,
    ...(args.includes('--preview') ? { preview: true as const } : {}),
    includeChanged: args.includes('--include-changed'),
    acceptAutomation: args.includes('--accept-automation'),
    muteAutomation: args.includes('--mute-automation'),
    json: args.includes('--json'),
    ...(store !== undefined ? { store } : {}),
    sweep: args.includes('--sweep'),
    sweepList: args.includes('--sweep-list'),
    ...classes,
    leaveUndeletable: args.includes('--leave-undeletable'),
    ...acceptedArgsOf(args),
  };
}

/** A Salesforce id, as every id a summary names is: they end up in deletes. */
const ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** Records of the target a summary names per object, those its run deleted. */
const deletedIdsSchema = z.array(
  z.object({
    objectApiName: z.string().regex(API_NAME_RE),
    ids: z.array(z.string().regex(ID)),
  }),
);

/** The summary a run printed with `--json`, as `--remove` reads it: external input. */
const runSummarySchema = z
  .object({
    tool: z.literal('sandforge-sync'),
    source: z.string().min(1),
    target: z.string().min(1),
    targetOrgId: z.string().regex(ID).optional(),
    configId: z.string().min(1).max(200).optional(),
    dryRun: z.boolean().optional(),
    startedAt: z.string().min(1).max(40).optional(),
    finishedAt: z.string().min(1).max(40).optional(),
    result: z.object({ status: z.enum(['success', 'partial', 'failure']) }).loose(),
    created: z
      .object({
        runId: z.string().min(1).max(200),
        lastWrittenAt: z.string().min(1).max(40).optional(),
        firstWrittenAt: z.string().min(1).max(40).optional(),
        lastWriteAt: z.string().min(1).max(40).optional(),
        pauses: z.array(z.object({ from: z.string().max(40), to: z.string().max(40) })).optional(),
        // The run's file: where the user the run wrote as is read from when
        // the summary does not say it.
        runFile: z.string().min(1).max(4096).optional(),
        // The key each object matched on: what --verify does not count. Every
        // field of a key of fields (--match), one name for an External ID.
        matchFields: z
          .record(
            z.string().regex(API_NAME_RE),
            z.union([z.string().regex(API_NAME_RE), z.array(z.string().regex(API_NAME_RE)).min(1)]),
          )
          .optional()
          .catch(undefined),
        objects: z.array(
          z.object({
            objectApiName: z.string().regex(API_NAME_RE),
            ids: z.array(z.string().regex(ID)),
          }),
        ),
        overwritten: z
          .array(
            z.object({
              objectApiName: z.string().regex(API_NAME_RE),
              backup: backupIdSchema,
              ids: z.array(z.string().regex(ID)),
            }),
          )
          .optional(),
        changedAsItWrote: z.array(z.string().regex(ID)).optional(),
        deleted: deletedIdsSchema.optional(),
        notComingBack: deletedIdsSchema.optional(),
        relationsKept: z
          .object({ backup: backupIdSchema, ids: z.array(z.string().regex(ID)) })
          .optional(),
      })
      .optional(),
  })
  .loose();

/** A run summary, as `--remove` reads it. */
export type RunSummary = z.infer<typeof runSummarySchema>;

/** The summary in `text`, or why `--remove` cannot take a run back from it. */
export function readRunSummary(text: string): { summary: RunSummary } | { refusal: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { refusal: 'is not JSON: save the output of a run printed with --json.' };
  }
  const refused = refusalOfSummary(raw, 'sandforge-sync');
  if (refused) return { refusal: refusedSummaryWords(refused) };
  const parsed = runSummarySchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      refusal:
        `is not the summary of a sandforge sync run (${issue.path.join('.') || 'summary'}: ` +
        `${issue.message}).`,
    };
  }
  if (parsed.data.dryRun === true) {
    return {
      refusal:
        'is the summary of a dry run, which wrote nothing: there is nothing to delete or give back.',
    };
  }
  if (!parsed.data.created) {
    return {
      refusal:
        'names nothing the run created: it was printed before runs named what they created, so ' +
        'its records cannot be told from the ones it updated.',
    };
  }
  return { summary: parsed.data };
}

/** The run a summary names, as the removal reads it. */
export function runOfSummary(summary: RunSummary, removal?: SyncRunRemovalState): SyncRunKept {
  const created = summary.created;
  const finishedAt = summary.finishedAt ?? created?.lastWrittenAt ?? new Date().toISOString();
  return asMadeAgain({
    runId: created?.runId ?? 'sandforge-sync',
    configId: summary.configId ?? 'sandforge-sync',
    configName: summary.configId ?? 'sandforge-sync',
    sourceOrgId: summary.source,
    targetOrgId: summary.target,
    ...idsBesideNames({ target: summary.targetOrgId }),
    startedAt: summary.startedAt ?? finishedAt,
    end: { at: finishedAt, status: summary.result.status },
    ...(created?.lastWrittenAt ? { lastWrittenAt: created.lastWrittenAt } : {}),
    ...(created?.firstWrittenAt ? { firstWrittenAt: created.firstWrittenAt } : {}),
    ...(created?.lastWriteAt ? { lastWriteAt: created.lastWriteAt } : {}),
    ...(created?.pauses ? { pauses: created.pauses } : {}),
    ...(created?.matchFields ? { matchFields: created.matchFields } : {}),
    created: (created?.objects ?? []).filter((object) => object.ids.length > 0),
    ...((created?.overwritten ?? []).some((object) => object.ids.length > 0)
      ? { overwritten: (created?.overwritten ?? []).filter((object) => object.ids.length > 0) }
      : {}),
    ...(created?.changedAsItWrote ? { changedAsItWrote: created.changedAsItWrote } : {}),
    ...((created?.deleted ?? []).some((object) => object.ids.length > 0)
      ? { deleted: (created?.deleted ?? []).filter((object) => object.ids.length > 0) }
      : {}),
    ...(created?.notComingBack ? { notComingBack: created.notComingBack } : {}),
    ...(created?.relationsKept ? { relationsKept: created.relationsKept } : {}),
    ...(removal ? { removal } : {}),
  });
}

/** The exit code of a removal that left records of the run in the org. */
const RECORDS_LEFT_EXIT = 3;

/** The run a summary names, as `subjectOfSummary` reads it: a Sync run's, by its `created.runId`. */
function syncSummaryOfRun(text: string): { summary: SummaryOfRun } | { refusal: string } {
  const read = readRunSummary(text);
  if ('refusal' in read) return read;
  const { summary } = read;
  return {
    summary: {
      target: summary.target,
      ...(summary.targetOrgId !== undefined ? { targetOrgId: summary.targetOrgId } : {}),
      runId: summary.created?.runId,
      ...(summary.created?.runFile !== undefined ? { runFile: summary.created.runFile } : {}),
      ...(summary.configId !== undefined ? { configId: summary.configId } : {}),
      result: summary.result,
      run: (earlier) => runOfSummary(summary, earlier),
    },
  };
}

/**
 * What a sweep of a Sync run's removal is told: the records the run created
 * read back for its window, as the panel's sweep reads them, and what the
 * target's flows create on their objects and on those whose records it wrote
 * over. A run that created nothing is dated by its writes, and its user read
 * from the records it wrote over, before their values are put back. Read for
 * a sweep, its listing, and a preview asked with one.
 */
async function syncRemovalSweepInput(
  conn: ReturnType<typeof makeConn>,
  target: string,
  organizationId: string,
  run: SyncRunKept,
  subject: Pick<RemovalSubject, 'earlier' | 'muted' | 'runUserId' | 'runFile'>,
  clock: OrgClock,
  signal?: AbortSignal,
): Promise<SweepInput> {
  const { earlier } = subject;
  let automation: ForgeTargetAutomation | { error: string };
  try {
    automation = await targetAutomationReader(conn).read(target, [
      ...new Set(
        [...run.created, ...(run.overwritten ?? [])]
          .map((object) => object.objectApiName)
          .filter((name) => !SYNC_FILE_OBJECTS.includes(name)),
      ),
    ]);
  } catch (err: unknown) {
    automation = { error: err instanceof Error ? err.message : String(err) };
  }
  const swept = removalOrg(conn, 'sandforge sync --sweep');
  const removal = datesIn(organizationId, run.runId).reading(swept);
  // What tells the records tied to the run from the rest of what its user
  // created in its window: the other runs of this machine that wrote to
  // the org meanwhile, its mute, when its first removal began, what its
  // earlier sweeps found made for it. The records it wrote over are added by
  // the input itself, as `madeOver`.
  const ties = commandSweepTies({
    otherRuns: await otherRunsOf({
      organizationId,
      alias: target,
      span: syncRunSpanOf(run),
      own: {
        runId: run.runId,
        ...(subject.runFile !== undefined ? { runFile: subject.runFile } : {}),
        ids: run.created.flatMap((object) => object.ids),
      },
      calls: callSpansOf(run),
    }),
    ...(subject.muted ? { muted: subject.muted } : {}),
    ...(earlier?.removalSpans ? { removalSpans: earlier.removalSpans } : {}),
    ...(earlier?.madeEarlier ? { made: earlier.madeEarlier } : {}),
    ...(earlier?.lateEarlier ? { late: earlier.lateEarlier } : {}),
    ...(earlier?.countedEarlier ? { counted: earlier.countedEarlier } : {}),
  });
  // From the run's first write to its own last, as the panel's sweep looks:
  // an update before its first creation or after its last is the run's
  // too, and so is the call it stopped during.
  return sweepInputOfRun(run, clock, removal, async (serverTime) =>
    seedSweepInput(
      removal,
      run.created,
      automation,
      signal,
      runWrites(run, serverTime),
      run.overwritten ?? [],
      { ...(subject.runUserId ? { runUserId: subject.runUserId } : {}), ties },
    ),
  );
}

/**
 * Remove from its target what a run created, from the summary the run printed
 * with `--json`, or from its file — the file's path, or the run's id — which
 * a run killed, stopped or ended by an error leaves too: the removal the
 * panel runs (`removeSyncRun`). The summary, or the file, and what earlier
 * removals of it kept beside it are read and checked before any org is
 * contacted; then the target is typed, and refused unless it is a sandbox or
 * a Developer Edition org, and the org the run wrote to. A Bulk API job the
 * file names that no line of it answers is read back from the target first,
 * by its id, and its records are removed with the rest.
 */
export async function removeMain(argv: string[] = process.argv): Promise<void> {
  const t0 = Date.now();
  const args = parseRemoveArgs(argv);
  // In --json mode stdout carries the outcome alone, for a parser to read.
  const say = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${saidLine(line)}\n`);
  };

  const runFile = runFileOf(args.summaryPath);
  const subject =
    runFile !== undefined
      ? await subjectOfRunFile({
          file: runFile,
          args,
          command: 'sandforge sync',
          ofCommand: () => true,
          // Nor was an Autopilot run, whose file this removal takes too, of a saved one.
          configIdOf: (run) =>
            [LINE_RUN, AUTOPILOT_RUN].includes(run.configId) ? undefined : run.configId,
        })
      : await subjectOfSummary({ args, read: syncSummaryOfRun, say });
  const { earlier } = subject;

  // The store of the configuration the run was of, which the removal tells
  // what it took: checked before any org is contacted.
  let configs: SyncConfigStore | undefined;
  if (args.store !== undefined) {
    if (subject.configId === undefined) {
      process.stderr.write(
        `--store tells the configuration a run was of what its removal deleted, and ` +
          `${args.summaryPath} names none: the run was not of a saved configuration ` +
          '(--config-file).\n',
      );
      process.exit(2);
    }
    configs = existsSync(join(args.store, 'configStore.json'))
      ? savedConfigStore(args.store)
      : undefined;
    if (!configs?.isSaved(subject.configId)) {
      process.stderr.write(`${saidLine(notInStoreLine(subject, subject.configId, args.store))}\n`);
      process.exit(2);
    }
  }
  let run = subject.run;
  refuseUnnamed(args, run, subject.runs !== undefined, ownJobsOpen(run));
  /** The Bulk API jobs no line of the run's file answered, as read back. */
  let jobs: Awaited<ReturnType<typeof readJobs>>['jobs'] = [];
  // A run with no end whose process is alive is still being written — by a
  // window of the extension, or another command line — and not one that
  // stopped: its open Bulk API job would be aborted mid-upload, and what it
  // goes on to create would never be offered for removal.
  if (writtenElsewhere(run)) {
    refuseTheRemoval({
      code: RUN_WRITING,
      message:
        `The run is still writing, in process ${run.writer?.pid ?? '?'}: run the removal once ` +
        'it has ended. Nothing was deleted.',
    });
  }
  /** The removal, as what it does to the maskings left stopped on the target is read. */
  const toCome = (back: Pick<RemovalToCome, 'givesBack' | 'backups'>) => ({
    ...back,
    run,
    includeChanged: args.includeChanged,
    runUserId: subject.runUserId,
  });
  // What it would give back, bring back and delete, read and said; nothing written.
  if (args.preview) {
    const { kept, backups, bringBack, refused, folder } = backupsOfRun(run, subject.runFile);
    const again = await writtenAgainLines({ ...subject, run }, args);
    return previewRemoval(
      {
        tool: 'sandforge-sync',
        name: 'sandforge sync',
        productionRefusal: (target, org) => removalRefusal(target, org),
        sweepInput: (conn, orgId, clock, lookedFor) =>
          syncRemovalSweepInput(conn, args.target, orgId, lookedFor, subject, clock),
        back: {
          giveBack: kept.kept,
          notKept: kept.notKept,
          ...(kept.keptUntil !== undefined ? { keptUntil: kept.keptUntil } : {}),
          bringBack,
          ...(folder !== undefined ? { valuesFrom: folder } : {}),
          ...(refused !== undefined ? { unread: refused } : {}),
        },
        maskings: (organizationId, target) =>
          maskingsAheadOfRemoval(maskingsOfStore({ alias: args.target, organizationId }, say), {
            ...toCome({ givesBack: kept.kept, backups }),
            org: target,
          }),
        changedWords: (objects) => [
          ...maskingsUntoldLines(subject, kept.kept, args.target),
          ...again,
          ...notToldApartLines(subject, { objects }, args, argv.slice(2)),
        ],
      },
      args,
      subject,
      run,
      say,
      t0,
    );
  }

  /** The REST call the run stopped during, until a sweep looks through its window. */
  let call: InFlightCall | undefined = restCallUnderWay(run);
  /** The org's clock, as the sweep reads it: what the call's date is set in its window by. */
  const clock = orgClock();
  /** Where the values it gives back are read, or why they are not, as its result says it. */
  let valuesFrom: ReturnType<typeof valuesFromJson> = {};
  /** What the sweep found, said before its first delete: what it took, and what it listed and kept. */
  let sweepListing: ForgeSweepListing | undefined;
  /** Every request the removal sent the target, as the org counts them: none until it is reached. */
  let requestsSent: () => number = () => 0;
  const output = (
    status: ForgeUndoStatus,
    objects: ForgeUndoObjectResult[],
    planned: number,
    told: ConfigurationTold = {},
    sweep?: ForgeSweepResult,
    restored?: SyncRestoreObjectResult[],
    undeleted?: SyncUndeleteObjectResult[],
    mutedAutomation?: MutedAutomation,
    userNames?: Record<string, string>,
  ) => {
    const waited = unreadJobsAmong([...(undeleted ?? []), ...(restored ?? [])]);
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            tool: 'sandforge-sync',
            action: 'remove',
            summary: args.summaryPath,
            target: args.target,
            includeChanged: args.includeChanged,
            ...inFlightCallJson(call),
            ...jobsJson(jobs, waited),
            apiRequests: { sent: requestsSent() },
            result: {
              status,
              planned,
              objects,
              ...told,
              ...(sweep ? { sweep } : {}),
              ...(sweepListing ? { sweepListing } : {}),
              ...(restored ? { restored } : {}),
              ...valuesFrom,
              ...(undeleted ? { undeleted } : {}),
              ...(userNames ? { userNames } : {}),
              ...(mutedAutomation ? { mutedAutomation } : {}),
            },
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        )}\n`,
      );
      for (const line of [...automationHeldLines(objects, args), ...unreadJobsLines(waited)]) {
        say(line);
      }
      return;
    }
    // The sweep ran first, before the run's records went, and what the run
    // wrote over was given back before either.
    for (const line of sweep ? sweepLines(sweep, userNames) : []) say(line);
    for (const line of removalSummaryLines(status, objects, userNames)) say(line);
    for (const line of automationHeldLines(objects, args)) say(line);
    for (const line of undeleted ? undeletedLines(undeleted) : []) say(line);
    for (const line of restored ? restoredLines(restored, userNames, valuesFrom.valuesFrom) : []) {
      say(line);
    }
    for (const line of unreadJobsLines(waited)) say(line);
    for (const line of configurationToldLines(subject.configId, told)) say(line);
    say(`\ndone in ${elapsedSince(t0)}ms`);
  };

  /** Whether the run's file names a Bulk API job that no line of it answers. */
  const jobsUnanswered = subject.runs !== undefined && (run.jobs ?? []).length > 0;
  // A sweep, or its listing, still has the run's window to look in; a job
  // no line answers, the records it created.
  if (
    syncRemovalPlan(run).length === 0 &&
    syncRestorePlan(run).length === 0 &&
    syncUndeletePlan(run).length === 0 &&
    !jobsUnanswered &&
    !run.upsertsNamed?.length &&
    !args.sweep &&
    !(args.sweepList || args.acceptUnreadCalls)
  ) {
    const removedAt = earlier?.undo?.removedAt ?? earlier?.restoredAt ?? earlier?.undeletedAt;
    const words = sweepOptionWords('--sweep-list');
    const accepted = acceptedJobsIn(subject.runs, run.runId);
    for (const line of nothingToRemoveLines(removedAt, call, args.target, words, 0, accepted)) {
      say(line);
    }
    const left = statusLeavingRunOpen('success', call, 0);
    output(left, [], 0);
    if (left !== 'success') process.exit(RECORDS_LEFT_EXIT);
    return;
  }

  const session = await loadOrg(args.target);
  const conn = makeConn(session);
  requestsSent = countRequests(conn);
  const org = await readOrgRecord(args.target, () => typeTarget(conn));
  // A listing deletes nothing; a removal and a sweep delete, and are refused
  // before either reads anything outside a sandbox or a Developer Edition.
  const production = removalRefusal(args.target, org);
  const refusal = args.sweepList ? undefined : production;
  // There, the word alone, which writes nothing in the org, goes on.
  const wordAlone = refusal !== undefined && settlesAtAWordAlone(args, run);
  if (refusal && !wordAlone) refuseTheRemoval({ code: 'PRODUCTION_TARGET', message: refusal });
  if (
    subject.targetOrgId !== undefined &&
    subject.targetOrgId.slice(0, 15) !== org.id.slice(0, 15)
  ) {
    refuseTheRemoval(otherOrgRefusal(args.target, subject, 'delete'));
  }
  // The Bulk API jobs the run's file names that no line of it answers: a
  // run killed, or ended by an error, while one ran. The job ran on to its
  // end in the target; read back by its id, what it created goes into the
  // run's file, and is removed with the rest.
  if (jobsUnanswered && subject.runs) {
    const command = 'sandforge sync --remove';
    const reader = { command, byWrites: true as const, noDelete: production !== undefined };
    ({ jobs, run } = await readJobs(subject.runs, run, conn, args, say, refuseTheRemoval, reader));
  }
  // Those of its upserts that wrote over a record gone since stay named.
  if (run.upsertsNamed?.length) {
    const marks = subject.runs ?? subject.callStore;
    const inOrg = removalOrg(conn, 'sandforge sync --remove');
    run = await withUpsertsLookedFor({ run, org: inOrg, ...(marks ? { store: marks } : {}), say });
    call = restCallUnderWay(run);
  }
  const dates = datesIn(org.id, run.runId);
  const sweepInput = (signal?: AbortSignal) =>
    syncRemovalSweepInput(conn, args.target, org.id, run, subject, clock, signal);
  /** What a sweep would delete, read; nothing is deleted, the run's own records included. */
  const listed = async () => ({
    clock,
    listing: await listSweep(
      dates.reading(sweepOrgOf(conn, 'sandforge sync --sweep-list')),
      await sweepInput(),
      earlier?.removalSpans ?? [],
      { includeChanged: args.includeChanged, ...sweepClassOptions(args) },
    ),
  });
  let createdLeft: boolean | undefined;
  ({ run, call, createdLeft } = await acceptCalls(
    subject,
    run,
    call,
    conn,
    args,
    say,
    refuseTheRemoval,
    undefined,
    wordAlone,
    listed,
  ));
  if (wordAlone) {
    const end = wordAloneEnd(args.target, run, args, createdLeft);
    for (const line of end.lines) say(line);
    if (args.json) output(end.status, [], 0);
    if (end.status !== 'success') process.exit(RECORDS_LEFT_EXIT);
    return;
  }
  // A call the run had under way when it stopped that no job id names: a
  // REST call, whose records the org gave no id of before the run stopped.
  if (call && !call.settled) say(inFlightCallLine(call, args.target));
  const plan = syncRemovalPlan(run);

  await settleOwnJobs(run, args.acceptUnreadJobs, conn);

  if (args.sweepList) {
    const { listing } = await listed();
    // Read before a sweep, with what --sweep-late and --sweep-untied would
    // take: on stderr with --json, stdout carrying the listing alone.
    for (const line of sweepListingLines(listing, args.target, args, true)) say(line);
    call = await callAfterSweep({
      store: subject.runs ?? subject.callStore,
      run,
      call,
      listing,
      clock,
      by: 'sweep-list',
      noDelete: production !== undefined,
      say,
    });
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            tool: 'sandforge-sync',
            action: 'sweep-list',
            summary: args.summaryPath,
            target: args.target,
            ...inFlightCallJson(call),
            ...jobsJson(jobs),
            listing,
            apiRequests: { sent: requestsSent() },
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      say(`\ndone in ${elapsedSince(t0)}ms`);
    }
    // A list a sweep would be refused for, or would leave some of, ends as
    // that sweep does, as the clone's: ending 0, it read as a list of what
    // would go.
    const stays = sweepListStaysLine(listing);
    if (stays) say(stays);
    if (sweepListLeaves(listing)) process.exit(RECORDS_LEFT_EXIT);
    return;
  }

  // What the run wrote over, given back before anything is deleted, from
  // the backup store it was kept in.
  const back = syncRestorePlan(run);
  const found = backupsOfRun(run, subject.runFile);
  const { kept, bringBack, backups, folder, refused: backupsRefused } = found;
  if (backupsRefused !== undefined) say(backupsRefused);
  valuesFrom = valuesFromJson(found);
  say(`sandforge sync --remove  ${args.summaryPath}  from ${args.target}`);
  for (const { objectApiName, ids } of kept.kept) {
    say(`  ${objectApiName}: ${ids.length} to give back their values from before the run`);
  }
  for (const line of valuesFromLines(kept, folder)) say(line);
  if (kept.keptUntil !== undefined && kept.kept.length > 0) {
    say(`  values from before kept until ${kept.keptUntil}, at the default retention`);
  }
  for (const line of bringBackLines(
    bringBackCounts(bringBack),
    (n) => `${n} the run deleted, as the source had, to bring back from the recycle bin`,
  )) {
    say(line);
  }
  for (const { objectApiName, ids } of plan) say(`  ${objectApiName}: ${ids.length} to delete`);
  if (plan.length === 0 && back.length === 0 && bringBack.length === 0) {
    say('nothing left of the run to delete or give back');
  }
  const rule = { givesBack: kept.kept.length > 0, deletes: plan.length > 0, sameUser: true };
  for (const line of rule.givesBack || rule.deletes
    ? changedRuleLines(args.includeChanged, rule)
    : []) {
    say(line);
  }
  for (const line of await writtenAgainLines({ ...subject, run }, args)) say(line);
  // The maskings `sandforge dataops` left stopped there, told of what it puts
  // back: what it does to them is said before its first write, with the count.
  const maskings = maskingsOfStore({ alias: args.target, organizationId: org.id }, say);
  const maskingsAhead = await maskingsAheadOfRemoval(maskings, {
    ...toCome({ givesBack: kept.kept, backups }),
    org: dates.reading(removalOrg(conn, 'sandforge sync --remove')),
  });
  for (const line of maskingsAheadLines(maskingsAhead, args.target)) say(line);
  for (const line of maskingsUntoldLines(subject, kept.kept, args.target)) say(line);
  if (args.sweep) {
    say(
      "before them, a sweep deletes what the target's automation made for the run, as the " +
        `run's user, tied to its records — run ${sweepOptionWords('--sweep-list')} to see what`,
    );
  }
  // Ctrl-C stops the removal before its next call to the org, as Cancel does
  // in the panel; a SIGTERM or a SIGHUP does too.
  const stop = new AbortController();
  const releaseStop = onStopSignal(() => stop.abort());
  let state: SyncRunRemovalState = earlier ?? {};
  // The sweep comes before the run's records go, as the panel's does: a task
  // the target's automation opened on one of them would otherwise stay. The
  // removal makes its first part once it has read the run's records, what
  // hangs from them goes with them, and what one of them points at by a
  // lookup the org restricts the delete by goes once they are gone
  // (`sweepParts`).
  const parts = args.sweep
    ? sweepParts(
        dates.watching(sweepOrgOf(conn, 'sandforge sync --sweep', stop.signal)),
        await sweepInput(stop.signal),
        {
          includeChanged: args.includeChanged,
          // What its earlier removals changed while they ran is no change since the run.
          removalSpans: state.removalSpans ?? [],
          ...sweepClassOptions(args),
          // What it found, said before the first delete: --sweep asked for it.
          approve: async (listing) => {
            sweepListing = listing;
            say('');
            for (const line of sweepListingLines(listing, args.target, args)) say(line);
            return undefined;
          },
        },
      )
    : undefined;
  // The sweep reads what it takes and says it here, before the lease and
  // before the removal writes: the lease is held for the writes alone, and
  // what an undelete or a value given back makes the target do is not read
  // as the run's. It deletes at its turn.
  await parts?.ask();
  const unsaid = sweepUnsaid(parts, sweepListing);
  if (unsaid) {
    sweepListing = unsaid;
    say('');
    for (const line of sweepListingLines(unsaid, args.target, args)) say(line);
  }
  // What the target runs as the removal takes the run back, said before it
  // writes and asked about as the clone's removal asks, step by step as it
  // writes: the triggers that run after an undelete as it brings back what
  // the run deleted, what fires as it gives back what the run wrote over and
  // as it sets an activated order back to Draft, then before and after each
  // delete, what the sweep deletes among them: read before it, a Flow on an
  // asset the run never wrote refused the sweep's delete after the removal had
  // said that nothing fired. The panel listed it before the org's name was
  // typed; the command read it for the sweep alone, and said nothing of it. A
  // stop while the sweep read asks nothing: the removal stops at its next call.
  const names = (objects: ReadonlyArray<{ objectApiName: string }>): string[] => [
    ...new Set(objects.map(({ objectApiName }) => objectApiName)),
  ];
  const removalTarget = dates.watching(removalOrg(conn, 'sandforge sync --remove'));
  // Read before the first delete, as in Seed's removal: their items go with the records.
  const duplicateSets = await duplicateSetsOfRemoval(removalTarget, run.created, {
    toDelete: true,
  });
  const steps: ForgeRemovalSteps = removalStepsWithSweep(
    {
      ...bringBackSteps(bringBack),
      giveBack: names(kept.kept),
      setToDraft: setBackToDraftOf(names(plan)),
      // With the duplicate record sets it takes with the records of a run
      // that kept the user it wrote as, and those its deletes leave empty,
      // whoever the run wrote as.
      delete: objectsRemovedWithSets(names(plan), duplicateSets, {
        userKept: subject.runUserId !== undefined,
      }),
    },
    parts?.takes ?? [],
  );
  const written = [...new Set(Object.values(steps).flat())];
  /**
   * End the removal refused before its first write, as a refused run ends:
   * its line names its code, and with --json stdout carries it. Refused for a
   * production org, what fires as it writes, its mute, objects its user may
   * not delete, another org than the run's or a run still writing, it said a
   * sentence on stderr and left stdout empty.
   */
  function refuseTheRemoval(refused: RunRefusal): never {
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      const head = { tool: 'sandforge-sync', summary: args.summaryPath, target: args.target };
      const action = args.preview ? { action: 'remove-preview' as const } : {};
      const answer = refusedRemovalSummary(
        { ...head, ...action, elapsedMs: elapsedSince(t0) },
        refused,
      );
      process.stdout.write(withSettledJobs(answer, jobs));
    }
    return process.exit(1);
  }
  /** {@link refuseTheRemoval}, once Ctrl-C is heard for the removal. */
  const endRefused = (refused: RunRefusal): never => {
    releaseStop();
    return refuseTheRemoval(refused);
  };
  /** The removal's mute, asked with --mute-automation, held while it writes. */
  let removalMute: RunMute | undefined;
  if (written.length > 0 && !stop.signal.aborted) {
    const read = await targetAutomationReader(conn).read(args.target, written, {
      undeletes: true,
    });
    say('');
    for (const line of removalStepsAutomationLines(read, args.target, steps)) say(line);
    // Asked to mute, the removal plans it from what it read, and asks only
    // for what still runs; refused, it writes nothing.
    if (args.muteAutomation) {
      try {
        removalMute = await muteForRun(async () => muteOrgOf(conn), read, {
          writes: removalStepsWrites(steps),
        });
        for (const line of muteLines(removalMute.muted, args.target)) say(`  ${line}`);
      } catch (err: unknown) {
        if (!isMuteRefusedError(err)) throw err;
        endRefused(err.refusal);
      }
    }
    const automation = removalMute?.automation ?? read;
    const automationStop = removalStepsAutomationRefusal(automation, args.target, {
      steps,
      // The sets that keep it quiet, which --mute-automation assigns under a
      // lease: never a command assigning them by hand, with the user's name.
      assign: bypassesToAssign(automation, removalStepsBypassesOf(automation, steps)),
      // Relayed by a command that does not mute, the mute is not offered.
      mayMute: removalMute === undefined && relayTakes('--mute-automation'),
    });
    if (automationStop && !args.acceptAutomation) {
      endRefused({ code: 'AUTOMATION_NOT_ACCEPTED', message: automationStop });
    }
    const staging = await removalStop(args, org, steps, [...bringBack, ...kept.kept], stop);
    if (staging) endRefused(staging);
  }
  let outcome: Awaited<ReturnType<typeof removeSyncRun>>;
  // The lease, taken right before the first write, once every question is
  // answered: the removal asks what to do of the records its user may not
  // delete once it has read them, and a lease taken before it kept the sets
  // assigned while the question stayed open, for nothing once it was answered
  // no. A stop before then assigns nothing.
  let held: HeldMute | undefined;
  let mutedAutomation: MutedAutomation | undefined = removalMute?.muted;
  const takeTheLease = async (): Promise<void> => {
    if (!removalMute?.prepared || stop.signal.aborted) return;
    held = await removalMute.prepared
      .acquire(`sandforge sync --remove ${run.runId}`)
      .catch((err: unknown) => {
        if (!isMuteRefusedError(err)) throw err;
        return endRefused(err.refusal);
      });
    mutedAutomation = held.outcome;
  };
  /** The page's pairs beside the run's file: those of the records it takes are forgotten there. */
  const copies = copiesBeside(subject.runFile);
  /** What became of the sets its deletes left empty, taken under the lease. */
  let emptied: Awaited<ReturnType<typeof duplicateSets.take>> = {};
  /** Why it stopped for objects its user may not delete, once it did. */
  let undeletableRefused: RunRefusal | undefined;
  try {
    const around = await earlierRunsBeside(subject);
    outcome = await removeSyncRun({
      run,
      org: removalTarget,
      includeChanged: args.includeChanged,
      ...sweepPartsOptions(parts),
      ...(subject.runUserId ? { runUserId: subject.runUserId } : {}),
      onUndeletable: undeletableAnswer(args.leaveUndeletable, args.target, (refused) => {
        undeletableRefused = refused;
      }),
      beforeFirstWrite: async () => {
        await takeTheLease();
        if (stop.signal.aborted) return;
        // What it gives back may be masked: kept for the target's checkpoints.
        const what = `sandforge sync --remove ${run.runId}`;
        await keepDataChange({ registered: org.id }, heldBeforeTheRun(run), say, what);
      },
      signal: stop.signal,
      // The configuration's store, told what the removal took: its
      // watermarks and copied files, and which records its runs wrote.
      ...(configs && args.store !== undefined
        ? { configs, links: nodeSyncIdMap(args.store) }
        : copies
          ? { links: copies }
          : {}),
      ...(backups ? { backups } : {}),
      // What it deleted, as the source had deleted them, comes back from the recycle bin.
      undelete: (ids) => conn.soap.undelete(ids),
      create: createCallOver(conn),
      ...(maskings ? { maskings } : {}),
      // The earlier runs of the target kept beside the run's file: what this
      // removal gives back of the records they wrote too is theirs again.
      ...(around.earlierRuns ? { earlierRuns: around.earlierRuns } : {}),
      store: {
        // Kept beside the summary, or beside the run's file, whatever the
        // removal ended on; an earlier run's, beside its own file.
        updateRemoval: (runId, change) =>
          runId !== run.runId && around.runs
            ? around.runs.updateRemoval(runId, change)
            : subject.updateRemoval((kept) => {
                state = change(kept);
                return state;
              }),
      },
    });
    // The sets its deletes left empty go while the lease is held, as Seed's
    // removal takes them. Stopped, or before its first delete, it makes no
    // call to the org it can do without.
    if (outcome.result.status !== 'cancelled' && !outcome.stoppedForUndeletable) {
      emptied = await duplicateSets.take(outcome.duplicateSets);
    }
  } finally {
    releaseStop();
    // What the sweep found made for the run, kept whatever the removal ended
    // on: once a record of the run is deleted, the org may clear the lookup
    // that told the tie, and the next sweep would list it as tied to nothing.
    // What it found made late, kept the same way, is late still for the next.
    const made = parts?.made ?? new Set<string>();
    const late = parts?.late ?? new Set<string>();
    // What it said gone is kept no more.
    const gone = parts?.gone ?? new Set<string>();
    if (made.size > 0 || late.size > 0 || gone.size > 0) {
      await subject
        .updateRemoval((earlierState) =>
          withSweepFinds(earlierState, made, late, gone, parts?.counted),
        )
        .catch((err: unknown) => {
          process.stderr.write(
            `What the sweep found made for the run could not be kept (${saidThrown(err)}): ` +
              'a later --sweep may list it as tied to nothing.\n',
          );
        });
    }
    if (held) {
      mutedAutomation = await held.release();
      for (const line of muteLines(mutedAutomation, args.target)) say(line);
    }
    for (const line of maskingsSaid(maskings, undefined, true)) say(line);
  }
  if (mutedAutomation) outcome = { ...outcome, result: { ...outcome.result, mutedAutomation } };
  // Stopped before its first delete, for objects the user may not delete:
  // nothing was removed.
  if (outcome.stoppedForUndeletable) {
    if (undeletableRefused) refuseTheRemoval(undeletableRefused);
    process.exit(1);
  }
  const untold = notToldApartLines(subject, outcome.result, args, argv.slice(2));
  for (const note of [...outcome.notes, ...untold, ...(emptied.note ? [emptied.note] : [])]) {
    process.stderr.write(`${saidLine(note)}\n`);
  }
  const took = outcome.result.objects.some((o) => o.deleted + o.alreadyGone > 0);
  if (subject.configId !== undefined && !configs && took) {
    const untoldStore = configurationUntoldLine(
      subject,
      subject.configId,
      ownOptionWords('--store'),
    );
    if (untoldStore !== undefined) process.stderr.write(`${saidLine(untoldStore)}\n`);
  }
  const { readWhole, filesForgotten } = outcome.result;
  const sweep = parts?.result();
  if (parts) {
    call = await callAfterSweep({
      store: subject.runs ?? subject.callStore,
      run,
      call,
      listing: sweepListing ?? parts.listing,
      sweep,
      clock,
      by: 'sweep',
      say,
    });
  }
  // A set the org refused to delete leaves the removal partial, as a record
  // of the run it refused does, and is named with the org's answer; so does
  // a call or a job the run is still open on.
  const base = removalStatusWithSweep(statusWithSetsTaken(outcome.result.status, emptied), sweep);
  // A summary names no job: those of the run's file, once read back.
  const status = statusLeavingRunOpen(base, call, subject.runs ? (run.jobs ?? []).length : 0);
  // What it deleted, and what it brought back from the recycle bin, against
  // what the run wrote, for the next storage gate of the org, as a seed's
  // removal and the panel's note it: run for real, the gates took off the
  // 0.37 MB a sync wrote for ten minutes after its records were gone.
  noteRunWritten({
    action: 'cleanup_delete',
    orgId: org.id,
    objects: withRestoreAudit(
      removalAuditObjects(outcome.result.objects),
      outcome.result.restored ?? [],
      outcome.result.undeleted ?? [],
    ),
  });
  auditRemovalRun(
    'sync',
    run.runId,
    org.id,
    status,
    withRestoreAudit(
      removalAuditObjects(outcome.result.objects),
      outcome.result.restored ?? [],
      outcome.result.undeleted ?? [],
    ),
    session,
  );
  if (args.json) for (const line of setsRefusedLines(emptied, args.target)) say(line);
  const objects = emptied.object
    ? [...outcome.result.objects, emptied.object]
    : outcome.result.objects;
  // Its total is the sum of its lines, as the clone's removal counts it: the
  // run's records alone, it left out the duplicate record sets it took.
  output(
    status,
    objects,
    objects.reduce((sum, o) => sum + o.planned, 0),
    {
      ...(readWhole ? { readWhole } : {}),
      ...(filesForgotten !== undefined ? { filesForgotten } : {}),
      ...(outcome.linksForgotten !== undefined ? { linksForgotten: outcome.linksForgotten } : {}),
      ...(maskings?.touched ? { maskingsTold: maskingsSaid(maskings, undefined, true) } : {}),
    },
    sweep,
    outcome.result.restored,
    outcome.result.undeleted,
    mutedAutomation,
    (await automationNames(removalTarget, sweep?.objects ?? [], outcome.result.userNames))
      .userNames,
  );
  const cut = removalStoppedLine('sync', { ...outcome.result, status, objects }, argv.slice(2));
  if (cut !== undefined) process.stderr.write(`${saidLine(cut)}\n`);
  if (status !== 'success') process.exit(RECORDS_LEFT_EXIT);
}

// `tsx` runs this file directly; the import check keeps it silent under test.
if (process.argv[1]?.includes('sandforge-sync')) {
  holdOutputWhole();
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err: unknown) => {
      process.stderr.write(`${saidThrown(err)}\n`);
      process.exit(1);
    });
}

export { jsforce };
